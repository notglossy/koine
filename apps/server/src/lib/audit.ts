/**
 * Append-only audit log (ADR 9).
 *
 * Everything that changes the security posture — adding an MCP server,
 * a blocked MCP attempt, a policy change, a sandbox execution, an artifact
 * publish — lands here. Admins read it through /api/admin/audit.
 */
import { sql } from '../db.js';

export type AuditAction =
  | 'user.register'
  | 'auth.login'
  | 'mcp.add'
  | 'mcp.add.blocked'
  | 'mcp.delete'
  | 'mcp.call.blocked'
  | 'policy.update'
  | 'provider.update'
  | 'sandbox.run'
  | 'artifact.publish';

export async function audit(
  actorId: string | null,
  action: AuditAction,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await sql`
    INSERT INTO audit_log(actor_id, action, detail)
    VALUES (${actorId}, ${action}, ${sql.json(detail as never)})
  `;
}
