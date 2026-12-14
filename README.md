# Koine

**Self-hosted AI chat where you bring your own MCP servers, run tools in per-user sandboxes, share artifacts, and chat with other people, not just models.**

Status: **early scaffold (v0)**. The vertical slice runs end to end; most of the
product is still ahead. See [ROADMAP.md](ROADMAP.md) for exactly what exists and
what does not.

---

## What works today

| Capability | State |
| --- | --- |
| Email + password auth, first user is admin, second user is a member | ✅ |
| Per-user MCP servers over Streamable HTTP, with encrypted per-user credentials | ✅ |
| Admin MCP policy: **open** (default) / **allowlist**, switchable at any time | ✅ |
| Call-time policy re-check (switching to allowlist blocks existing servers immediately) | ✅ |
| SSRF guard on every MCP connection: private/loopback/link-local/metadata blocked, DNS pinned | ✅ |
| Chat with any OpenAI-compatible model provider, streaming, tool calling | ✅ |
| Per-execution sandbox on gVisor: no network, read-only root, CPU/memory/time limits | ✅ |
| Publish an artifact, view it from a separate origin under a CSP sandbox | ✅ |
| Audit log for MCP adds, blocked attempts, policy changes, sandbox runs, publishes | ✅ |
| Human-to-human channels and DMs | ❌ not built yet (ROADMAP) |
| stdio MCP servers inside the sandbox | ❌ not built yet (ROADMAP) |

## Quick start

Requirements: Docker + Compose v2, and a host that can run **[gVisor](https://gvisor.dev)** for the
sandbox (see below).

```bash
git clone https://github.com/notglossy/koine && cd koine

# 1. Generate the master key that encrypts per-user credentials
cp .env.example .env
sed -i "s|^KOINE_MASTER_KEY=.*|KOINE_MASTER_KEY=$(openssl rand -base64 32)|" .env

# 2. Build and run
docker compose up -d --build
```

Open <http://localhost:3000> and register — **the first account becomes the admin**.
Register a second account to see the "consider an allowlist" prompt.

### Trying it without any API key

The stack ships a demo provider on `:4100` and a demo MCP server on `:4200`, so
you can exercise the whole loop offline:

1. Sign in, open **Tools**.
2. The demo MCP server is prefilled (`http://demo:4200/mcp`, `Bearer demo-token`).
   If the add is blocked with *"https required for external hosts"*, that is the
   SSRF guard working — the demo server is on a private Docker network. Open
   **Admin → MCP policy**, tick *Allow internal addresses*, save, and add it again.
3. Back in **Chat**, send: `add 2 and 3`. You should see a `tool_call`, a
   `tool_result` of `5`, and an answer.

### Using a real model

**Admin → Model provider**: any OpenAI-compatible base URL, e.g.

* OpenRouter — `https://openrouter.ai/api/v1`, model `anthropic/claude-sonnet-4.5`
* OpenAI — `https://api.openai.com/v1`
* Ollama — `http://host.docker.internal:11434/v1`

The key is encrypted with the creating admin's data-encryption key and is never
returned to the browser.

### Installing gVisor (sandbox)

The sandbox runner asks Docker for a container with `--runtime=runsc`. Install it
on the **host** (once):

```bash
cd /tmp
curl -fsSL -o gvisor.tar.bz2 https://github.com/gvisor/gvisor/releases/download/release-20261207.4/gvisor-x86_64.tar.bz2
tar -xjf gvisor.tar.bz2
install -m 0755 runsc /usr/local/bin/runsc
mkdir -p /usr/local/bin/gvisor-bin && cp -a gvisor-bin/. /usr/local/bin/gvisor-bin/

# register the runtime with Docker
python3 - <<'PY'
import json, os
p = '/etc/docker/daemon.json'
d = json.load(open(p)) if os.path.exists(p) and os.path.getsize(p) else {}
d.setdefault('runtimes', {})['runsc'] = {'path': '/usr/local/bin/runsc'}
json.dump(d, open(p, 'w'), indent=2)
PY
systemctl restart docker
```

If you cannot install gVisor, set `SANDBOX_RUNTIME=runc` in `.env` — it works, but
the sandbox then shares the host kernel, which is a materially weaker isolation
boundary. gVisor is the recommendation for anything multi-user.

## How it is put together

```
apps/server         Fastify + Postgres. Auth, chat, MCP policy, artifacts, SSE streaming.
apps/web            React SPA, served by the server in production, Vite in dev.
apps/artifact-svc   Serves artifacts from a separate origin with a CSP sandbox header.
apps/sandbox-runner The only component with access to the Docker socket; runs sandboxes.
apps/demo           Scripted OpenAI-compatible provider + MCP server for offline demos.
packages/shared     Types and Zod schemas shared by server and web.
```

Decisions and their rationale: **[docs/architecture.md](docs/architecture.md)** (14 short ADRs).

## Security model in one paragraph

MCP servers and generated code are treated as hostile. Every outbound MCP request
is resolved, validated against private/link-local/metadata ranges, and pinned to
the validated IP to close the DNS-rebinding race; redirects are not followed.
Sandboxes run on gVisor with no network, no host mounts, no Docker socket, a
read-only root filesystem and hard CPU/memory/time limits. Artifacts are served
from a different origin with `Content-Security-Policy: sandbox` and rendered
without `allow-same-origin`, so a malicious artifact cannot touch the app's
cookies or storage. Credentials are encrypted per user with a DEK wrapped by a
master key that lives outside the database.

What this does **not** protect against: prompt injection. A model that can read
another user's messages and call a tool with network access is the classic
"lethal trifecta". Keep that in mind before you connect a server that can send
data anywhere.

## Development

```bash
pnpm install
docker compose up -d postgres        # database only
pnpm --filter @koine/shared build    # shared types
pnpm dev                             # API on :3000, web on :5173
```

`pnpm typecheck` and `pnpm test` at the root cover every package. The unit tests
focus on the security-critical pieces (SSRF classification, allowlist matching,
credential encryption) — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Known deviations from the design docs

Called out so they do not surprise anyone:

* Artifacts are stored on a shared Docker volume, not in S3/MinIO (see ROADMAP).
* The schema is bootstrapped from idempotent SQL rather than versioned Drizzle
  migrations.
* The admin's API key is encrypted with the creating admin's DEK; rotating admins
  means re-entering the key.
* The bundled demo provider exists so the slice runs keyless. It is a fixture,
  not a model.

## License

MIT — see [LICENSE](LICENSE).
