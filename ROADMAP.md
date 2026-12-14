# Roadmap

This is a scaffold, not a product. Everything below is either a stub, a TODO in
the code, or a deliberate omission. Ordered roughly by how much it unlocks.

## Next (the slice's missing half)

- [ ] **User-to-user channels and DMs.** The headline feature that is not built
      yet. Needs: `channels`, `channel_members`, `agents`, message fan-out over
      SSE, presence, per-channel agent participants that act only with their
      owner's credentials.
- [ ] **Agents as first-class participants.** An agent = model + prompt + tool
      subset + MCP subset. Post under its own name with "acting as <owner>".
- [ ] **stdio MCP servers.** Run inside a persistent per-user *tool sandbox*
      (separate from the ephemeral run sandbox), package installs limited to
      registries, short-lived tokens injected at launch instead of long-lived
      credentials. Feature-flagged until the sandbox lifecycle is solid.
- [ ] **Sandbox egress allowlist.** A per-sandbox netns + default-drop + an egress
      proxy (Smokescreen) enforcing Host/SNI allowlists. Until then sandboxes have
      no network at all, which is safe but limits what generated code can do.

## Security and correctness

- [ ] MCP **OAuth 2.1** (resource indicators, RFC 9728 discovery) with a
      bearer-token fallback for installs without a public HTTPS URL (CIMD needs
      one).
- [ ] Re-check provider URLs with the SSRF guard once providers become
      user-configurable (today they are admin-only and use plain fetch).
- [ ] Rate limits and quotas per user (chat turns, sandbox seconds, MCP calls).
- [ ] Per-user artifact ACLs, expiring links, and an explicit "publish to
      instance vs public link" switch.
- [ ] Artifact `postMessage` bridge with strict schema + origin checks (no
      credentials) so artifacts can request actions like "download" safely.
- [ ] Persist tool calls on assistant messages (`messages.tool_calls` exists but
      is unused) so the transcript shows what ran.
- [ ] Rotate/rewrap provider keys independently of the admin who entered them.
- [ ] Migration system (drizzle-kit or node-pg-migrate) replacing boot-time DDL.

## Product

- [ ] Chat history search; message editing/regeneration; branch switching.
- [ ] File attachments and document parsing.
- [ ] Knowledge bases + pgvector semantic search (the `pgvector` image is not in
      compose yet).
- [ ] MinIO/S3 artifact storage behind the existing storage interface, so the
      app and artifact service can run on different hosts.
- [ ] Mobile-friendly layout pass; keyboard shortcuts.
- [ ] Admin catalog of vetted MCP servers (one-click add; catalog-only in
      allowlist mode).
- [ ] Per-group policy overrides (open vs allowlist per group).

## Testing and ops

- [ ] Integration tests: MCP client against the demo server, policy blocking,
      keep the SSRF tests as the reference for everything else.
- [ ] End-to-end test (Playwright) covering register → add MCP → chat → sandbox →
      publish → second-user view.
- [ ] Health/readiness endpoints per service, structured logs with request ids.
- [ ] Backups and restore docs for the `pgdata` and `artifacts` volumes.
- [ ] Helm/compose profiles for a multi-host deployment (app + artifact service +
      runner on separate machines).

## Known rough edges

- The model may answer *around* a failed tool call instead of reporting it. A
  system-prompt tweak plus surfacing `tool_result.ok === false` more loudly would
  help.
- `web` is bundled into the server image; splitting it behind nginx is a small
  change when caching matters.
- The app image is built from the full workspace install; `pnpm deploy` keeps the
  runtime copy small but build time is still the full monorepo.
- On hosts with only one subdomain and no wildcard DNS, artifacts are served
  from a path on the app's domain. The CSP `sandbox` header still forces an
  opaque origin, but a distinct registrable domain is the stronger boundary and
  is preferred when the deployment can provide one.
