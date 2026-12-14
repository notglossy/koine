/**
 * MCP server management (per user) — ADR 9.
 *
 * Adding a server is where the two policies meet: the allowlist is checked
 * before anything is contacted, and the SSRF guard is checked on the actual
 * connection. A blocked attempt is audited and surfaced with its reason.
 */
import type { FastifyInstance } from 'fastify';
import { mcpServerSchema, type McpServerSummary } from '@koine/shared';
import { sql, type McpServerRow, type UserRow } from '../db.js';
import { audit } from '../lib/audit.js';
import { decryptForDek, encryptForDek, unwrapUserDek } from '../lib/crypto.js';
import { HttpError, requireUser } from '../lib/http.js';
import { assertAllowedByPolicy, fetchTools } from '../lib/mcp-client.js';
import { getPolicy } from '../lib/settings.js';
import { BlockedUrlError } from '../lib/ssrf.js';

export function serverAuthHeader(server: McpServerRow, user: UserRow): string | null {
  if (!server.auth_header_enc) return null;
  return decryptForDek(unwrapUserDek(user.dek_wrapped), server.auth_header_enc);
}

function toSummary(server: McpServerRow): McpServerSummary {
  return {
    id: server.id,
    name: server.name,
    url: server.url,
    tools: (server.tools ?? []).map((t) => ({ name: t.name, description: t.description })),
    createdAt: server.created_at.toISOString(),
  };
}

export async function mcpRoutes(app: FastifyInstance): Promise<void> {
  app.get('/mcp/servers', async (req) => {
    const user = await requireUser(req);
    const servers = await sql<McpServerRow[]>`
      SELECT * FROM mcp_servers WHERE user_id = ${user.id} ORDER BY created_at ASC
    `;
    return { servers: servers.map(toSummary) };
  });

  app.post('/mcp/servers', async (req) => {
    const user = await requireUser(req);
    const input = mcpServerSchema.parse(req.body);
    const policy = await getPolicy();

    // Policy check first: no outbound request happens for a disallowed domain.
    try {
      assertAllowedByPolicy(input.url, policy);
    } catch (err) {
      if (err instanceof BlockedUrlError) {
        await audit(user.id, 'mcp.add.blocked', {
          url: input.url,
          name: input.name,
          reason: err.reason,
          policy: policy.mode,
        });
        throw new HttpError(403, `blocked by policy: ${err.reason}`, 'mcp_blocked');
      }
      throw err;
    }

    let tools;
    try {
      tools = await fetchTools(input.url, input.authHeader ?? null, policy);
    } catch (err) {
      if (err instanceof BlockedUrlError) {
        await audit(user.id, 'mcp.add.blocked', {
          url: input.url,
          name: input.name,
          reason: err.reason,
          policy: policy.mode,
        });
        throw new HttpError(403, `blocked: ${err.reason}`, 'mcp_blocked');
      }
      throw new HttpError(400, `could not reach MCP server: ${(err as Error).message}`, 'mcp_unreachable');
    }

    const dek = unwrapUserDek(user.dek_wrapped);
    const authHeaderEnc = input.authHeader ? encryptForDek(dek, input.authHeader) : null;

    const rows = await sql<McpServerRow[]>`
      INSERT INTO mcp_servers(user_id, name, url, auth_header_enc, tools)
      VALUES (${user.id}, ${input.name}, ${input.url}, ${authHeaderEnc}, ${sql.json(tools as never)})
      RETURNING *
    `;
    const server = rows[0]!;
    await audit(user.id, 'mcp.add', { serverId: server.id, url: server.url, tools: tools.length });
    return { server: toSummary(server) };
  });

  app.delete('/mcp/servers/:id', async (req) => {
    const user = await requireUser(req);
    const { id } = req.params as { id: string };
    const rows = await sql<Array<{ id: string }>>`
      DELETE FROM mcp_servers WHERE id = ${id} AND user_id = ${user.id} RETURNING id
    `;
    if (rows.length === 0) throw new HttpError(404, 'server not found');
    await audit(user.id, 'mcp.delete', { serverId: id });
    return { ok: true };
  });
}
