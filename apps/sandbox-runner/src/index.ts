/**
 * Sandbox runner.
 *
 * The ONLY component that talks to the Docker API (ADR 6). The app asks for
 * an execution over an internal HTTP call with a shared token.
 *
 * Isolation model for v0:
 *   - one container per execution, destroyed afterwards
 *   - gVisor (runsc) runtime, selected by SANDBOX_RUNTIME
 *   - no network at all (--network=none): deny-by-default egress
 *   - read-only root, tmpfs /tmp and /work, non-root user
 *   - no host mounts, no docker socket inside the sandbox
 *   - one CPU, 512 MiB, 64 pids, 30 s wall clock, 1 MiB output cap
 *
 * See docs/architecture.md (ADR 5-8). The egress proxy for allowlisted
 * destinations is a ROADMAP item; until then, sandboxed code has no network.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID, timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 8090);

// No fallback: a known default token would let anyone who can reach this
// port (it is not published, but defence in depth) drive the Docker socket.
const RAW_TOKEN = process.env.SANDBOX_RUNNER_TOKEN;
if (!RAW_TOKEN || RAW_TOKEN.length < 16) {
  console.error('SANDBOX_RUNNER_TOKEN is required (at least 16 characters)');
  process.exit(1);
}
const TOKEN: string = RAW_TOKEN;
const RUNTIME = process.env.SANDBOX_RUNTIME ?? 'runsc';
const IMAGE = process.env.SANDBOX_IMAGE ?? 'koine-sandbox:latest';

const WALL_CLOCK_MS = Number(process.env.SANDBOX_TIMEOUT_MS ?? 30_000);
const MEMORY = process.env.SANDBOX_MEMORY ?? '512m';
const CPUS = process.env.SANDBOX_CPUS ?? '1';
const OUTPUT_CAP = 1_000_000; // 1 MiB per stream

// Admission control: a single VPS has room for a handful of 512 MiB sandboxes.
// Reject (do not queue) rather than letting one user starve the host.
const MAX_CONCURRENT = Number(process.env.SANDBOX_MAX_CONCURRENT ?? 4);
const MAX_PER_USER = Number(process.env.SANDBOX_MAX_PER_USER ?? 2);
const MAX_CODE_BYTES = 64_000;

let activeCount = 0;
const activeByUser = new Map<string, number>();

function timingSafeTokenOk(provided: string | string[] | undefined): boolean {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface RunRequest {
  code: string;
  userId: string;
}

function runDocker(code: string): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  runtime: string;
}> {
  const name = `koine-sbx-${randomUUID().slice(0, 8)}`;
  const started = Date.now();

  const args = [
    'run',
    '--rm',
    '-i',
    '--name',
    name,
    `--runtime=${RUNTIME}`,
    '--network=none',
    `--memory=${MEMORY}`,
    `--memory-swap=${MEMORY}`,
    `--cpus=${CPUS}`,
    '--pids-limit=64',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,size=64m',
    '--tmpfs',
    '/work:rw,noexec,nosuid,nodev,size=64m',
    '--user',
    '65534:65534',
    '--workdir',
    '/work',
    IMAGE,
    'sh',
    '-c',
    'cat > /work/main.py && python3 /work/main.py',
  ];

  return new Promise((resolve) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: stdout.slice(0, OUTPUT_CAP),
        stderr: stderr.slice(0, OUTPUT_CAP),
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        runtime: RUNTIME,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      // The API can kill the container even if the CLI is wedged.
      spawn('docker', ['kill', name], { stdio: 'ignore' });
      setTimeout(() => {
        child.kill('SIGKILL');
        finish(null);
      }, 2000);
    }, WALL_CLOCK_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < OUTPUT_CAP) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < OUTPUT_CAP) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      stderr += `runner error: ${err.message}`;
      finish(null);
    });
    child.on('close', (code) => finish(code));

    child.stdin.end(code);
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/run') {
    res.writeHead(404).end('not found');
    return;
  }
  if (!timingSafeTokenOk(req.headers['x-runner-token'])) {
    res.writeHead(401).end('unauthorized');
    return;
  }

  const chunks: Buffer[] = [];
  let received = 0;
  let oversized = false;
  req.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received > MAX_CODE_BYTES + 8_192) {
      oversized = true;
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', async () => {
    if (oversized) {
      if (!res.headersSent) res.writeHead(413).end('code too large');
      return;
    }
    let parsed: RunRequest;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunRequest;
    } catch {
      res.writeHead(400).end('invalid json');
      return;
    }
    if (typeof parsed.code !== 'string' || parsed.code.length === 0) {
      res.writeHead(400).end('code is required');
      return;
    }
    if (Buffer.byteLength(parsed.code, 'utf8') > MAX_CODE_BYTES) {
      res.writeHead(413).end('code too large');
      return;
    }

    const userId = typeof parsed.userId === 'string' && parsed.userId.length > 0 ? parsed.userId : 'unknown';
    const userActive = activeByUser.get(userId) ?? 0;
    if (activeCount >= MAX_CONCURRENT || userActive >= MAX_PER_USER) {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'sandbox capacity reached; try again shortly' }));
      return;
    }

    activeCount += 1;
    activeByUser.set(userId, userActive + 1);
    try {
      const result = await runDocker(parsed.code);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
    } finally {
      activeCount -= 1;
      const remaining = (activeByUser.get(userId) ?? 1) - 1;
      if (remaining <= 0) activeByUser.delete(userId);
      else activeByUser.set(userId, remaining);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`sandbox runner listening on :${PORT} (runtime=${RUNTIME}, image=${IMAGE})`);
});
