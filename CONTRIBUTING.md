# Contributing

## Getting set up

```bash
pnpm install
docker compose up -d postgres
pnpm --filter @koine/shared build
pnpm dev            # API :3000, web :5173 (proxies /api)
```

For the full stack use `docker compose up -d --build`. The sandbox needs gVisor
installed on the host — see the README.

## Before you open a PR

```bash
pnpm typecheck
pnpm test
```

CI runs the same two commands on every push.

## Code conventions

- TypeScript strict everywhere. No `any` in new code; if you must, isolate it and
  explain why.
- ESM imports with `.js` extensions (NodeNext resolution).
- Server: files under 200 lines where practical, a short header comment on every
  module explaining *why* it exists, and JSDoc on exported functions.
- Validation: Zod schemas live in `packages/shared` so the server and web agree.
- Errors use the `HttpError` helper; the global handler turns them into
  `{ error: { message, code } }`.
- Never log or return secrets. `auth_header_enc` and `api_key_enc` are plaintext
  leaks waiting to happen.

## Security-sensitive areas

Changes to any of these need a test and a second pair of eyes:

| Area | File | What must not regress |
| --- | --- | --- |
| IP classification | `apps/server/src/lib/ssrf.ts` | metadata/link-local always blocked; IPv4-mapped and NAT64 unwrapped |
| Outbound MCP fetch | `apps/server/src/lib/guarded-fetch.ts` | connect to the validated IP; no redirect following |
| Sandbox isolation | `apps/sandbox-runner/src/index.ts` | no network, no mounts, no socket, limits enforced |
| Artifact origin | `apps/artifact-svc/src/index.ts` | CSP `sandbox` header on every response |
| Credential storage | `apps/server/src/lib/crypto.ts` | per-user DEK, AEAD, fail closed on tamper |

When in doubt, prefer the choice that fails closed and write down the tradeoff in
`docs/architecture.md`.

## Commits

Sign off your commits (`git commit -s`) — the project uses the DCO rather than a
CLA. Keep the subject line imperative and under 72 characters; put the *why* in
the body.
