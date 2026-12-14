/**
 * Artifact service — renders published artifacts.
 *
 * Runs on its own port/host so artifact documents are a different origin
 * from the app (ADR 11). Two independent belts:
 *
 *   1. CSP `sandbox` response header — forces an opaque origin.
 *   2. The client embeds it in an iframe WITHOUT allow-same-origin.
 *
 * No cookies, no credentials, no access to the app's storage.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT ?? 8081);
const ARTIFACT_DIR = process.env.ARTIFACT_DIR ?? '/data/artifacts';

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CSP = [
  'sandbox allow-scripts allow-forms allow-popups allow-modals',
  "default-src 'none'",
  "img-src data: blob: https:",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

function send(res: http.ServerResponse, status: number, body: string, type = 'text/plain'): void {
  res.writeHead(status, {
    'content-type': `${type}; charset=utf-8`,
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://artifacts.invalid');

    if (url.pathname === '/health') {
      send(res, 200, 'ok');
      return;
    }

    const match = /^\/a\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) {
      send(res, 404, 'not found');
      return;
    }

    const id = match[1]!;
    if (!ID_PATTERN.test(id)) {
      send(res, 400, 'invalid artifact id');
      return;
    }

    try {
      const html = await fs.readFile(path.join(ARTIFACT_DIR, `${id}.html`), 'utf8');
      send(res, 200, html, 'text/html');
    } catch {
      send(res, 404, 'artifact not found');
    }
  })();
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`artifact service listening on :${PORT}`);
});
