# Architecture

Short ADRs for the decisions that shape the code. Each records the decision, the
alternatives considered, and the reason. Numbers are referenced from comments in
the source.

## ADR 1 — Stack

**Decision.** pnpm monorepo, TypeScript throughout. React 19 + Vite + Tailwind-free
plain CSS for the web app; Node 22+/Fastify 5 for the API; Postgres 16 with plain
SQL over `postgres.js`; Zod schemas shared between server and web.

**Alternatives.** SvelteKit (Open WebUI's choice), Next.js, a Go backend, an ORM
(Drizzle/Prisma).

**Why.** One language, shared types, and a stack thousands of contributors
already know. SQL is used directly because the security-critical queries are
easier to review as SQL than as generated code.

## ADR 2 — Realtime

**Decision.** SSE for server→client, plain `POST` for client→server. No WebSocket.

**Why.** Works behind every reverse proxy and CDN, reconnects with
`Last-Event-ID`, and presence can be derived from open streams. Model tokens and
channel messages use the same path.

**Tradeoff.** Typing indicators become POSTs. If sub-100 ms bidirectional traffic
becomes a requirement, add WebSockets then.

## ADR 3 — Auth

**Decision.** Email + password with argon2id; server-side sessions in Postgres;
httpOnly, SameSite=Strict cookie; Origin check on state-changing requests. Roles
`admin`/`member`; the first registered user is admin.

**Why.** No JWT in localStorage (XSS → account takeover), and sessions can be
revoked — which matters when a sandbox or artifact is suspected compromised.

## ADR 4 — MCP client placement

**Decision.** Remote MCP (Streamable HTTP) is spoken server-side. stdio MCP
servers run only inside a sandbox.

**Why.** A stdio server executes with the client's privileges; on the host that is
read access to every user's credentials and the server's network position. In a
sandbox it inherits the sandbox's limits instead. This is not optional.

## ADR 5 — Two sandbox classes

**Decision.** A *tool sandbox* (per user, persistent, hosts stdio MCP servers) and
a *run sandbox* (ephemeral, created per execution). v0 implements only the run
sandbox; the tool sandbox is a ROADMAP item.

**Why.** Conflating them forces either reinstalling MCP servers on every message
or leaving long-lived credentials inside a box that also runs untrusted code.

## ADR 6 — Isolation

**Decision.** gVisor (`runsc`) as the sandbox runtime; hardened Docker as a
documented fallback. No host mounts, no Docker socket, read-only root, writable
tmpfs only, all capabilities dropped, `no-new-privileges`, non-root user,
per-sandbox network namespace.

**Why.** Removes the shared-kernel escape surface without requiring `/dev/kvm`.
Cost: roughly 2× syscall overhead — irrelevant for code execution, unacceptable
for serving the app, which is why the app itself runs on runc.

## ADR 7 — Limits and lifecycle

**Decision.** Run sandbox: 1 CPU, 512 MiB, 30 s wall clock (configurable), 1 MiB
output cap, 64 pids, destroyed after each execution. The runner enforces the
clock and kills the container; the guest is never trusted to stop itself.

**Why.** On a 4 GB VPS, two concurrent sandboxes plus the app is the ceiling.

## ADR 8 — Egress

**Decision.** Default deny. Sandboxes get no network at all in v0. The intended
design is one egress proxy (Smokescreen) with **separate policy sets** for
sandbox traffic and MCP traffic.

**Why.** A user adding an MCP server and a user running generated code are
different risks; sharing one allowlist would turn an approved MCP domain into a
code-execution escape hatch.

## ADR 9 — MCP governance

**Decision.** Two modes, `open` (default) and `allowlist`, switchable at any time
and enforced on **every call**, not just on add. Domain patterns: exact hostnames
and `*.example.com` (subdomains, not the apex); a bare `*` is rejected. No redirect
following. SSRF guard blocks loopback/RFC1918/CGNAT/link-local/ULA/metadata in
both modes, with an admin opt-in to allow internal addresses (metadata endpoints
stay blocked). Blocked attempts are audited with a reason. An admin prompt offers
to switch to allowlist once a second user exists.

**Why.** "Open" is a product promise, but open must still mean "not
`localhost:6379`, not `169.254.169.254`".

## ADR 10 — Credentials

**Decision.** Per-user DEK (AES-256-GCM), wrapped by a master key held outside the
database. Provider keys use the same envelope. Secrets are decrypted only in the
server process.

**Why.** A database dump yields no usable secrets, and deleting a user
crypto-shreds their stored credentials.

## ADR 11 — Artifacts

**Decision.** Immutable files served from a **separate origin**, with a CSP
`sandbox` header and rendering in an iframe without `allow-same-origin`. No blob
URLs. Unguessable IDs for sharing.

**Why.** Untrusted HTML on the app origin is an account-takeover primitive. This
is the single most important constraint in the product.

## ADR 12 — Data model

`users`, `sessions`, `providers`, `chats`, `messages`, `mcp_servers`, `artifacts`,
`audit_log`, `settings`. Channels, agents and sharing tables arrive with the
channel feature (ROADMAP).

## ADR 13 — Model layer

**Decision.** Any OpenAI-compatible endpoint; admin-configured in v0; streaming
with tool calling. Per-user providers are a ROADMAP item and must then go through
the SSRF guard.

## ADR 14 — License

**MIT**, as chosen. The tradeoff is recorded honestly: a hosted competitor may run
the code closed. No CLA; DCO sign-off.
