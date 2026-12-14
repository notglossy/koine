/**
 * Admin routes: MCP policy, audit log, model provider.
 */
import type { FastifyInstance } from 'fastify';
import { policySchema, providerSchema } from '@koine/shared';
import { sql, setSetting, type UserRow } from '../db.js';
import { audit } from '../lib/audit.js';
import { decryptForDek, encryptForDek, unwrapUserDek } from '../lib/crypto.js';
import { HttpError, requireAdmin } from '../lib/http.js';
import { decideProviderKeyAction, type ExistingProviderKey } from '../lib/provider-key.js';
import { getPolicy, resolveProvider } from '../lib/settings.js';

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/policy', async (req) => {
    await requireAdmin(req);
    const policy = await getPolicy();
    const [{ count } = { count: '0' }] =
      await sql<{ count: string }[]>`SELECT count(*)::text AS count FROM users`;
    return {
      policy,
      userCount: Number(count),
      suggestAllowlist: policy.mode === 'open' && Number(count) >= 2,
    };
  });

  app.put('/admin/policy', async (req) => {
    const admin = await requireAdmin(req);
    const input = policySchema.parse(req.body);
    await setSetting('mcp_mode', input.mode);
    await setSetting('mcp_domains', input.domains);
    await setSetting('allow_internal', input.allowInternal);
    await audit(admin.id, 'policy.update', input);
    return { policy: await getPolicy() };
  });

  app.get('/admin/audit', async (req) => {
    await requireAdmin(req);
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 50) || 50, 200);
    const rows = await sql<
      Array<{ id: string; action: string; detail: unknown; created_at: Date; email: string | null }>
    >`
      SELECT a.id, a.action, a.detail, a.created_at, u.email
      FROM audit_log a
      LEFT JOIN users u ON u.id = a.actor_id
      ORDER BY a.created_at DESC
      LIMIT ${limit}
    `;
    return {
      entries: rows.map((r) => ({
        id: r.id,
        action: r.action,
        detail: r.detail,
        at: r.created_at.toISOString(),
        actor: r.email,
      })),
    };
  });

  app.get('/admin/provider', async (req) => {
    await requireAdmin(req);
    const provider = await resolveProvider();
    return {
      provider: {
        baseUrl: provider.baseUrl,
        model: provider.model,
        hasKey: Boolean(provider.apiKey),
      },
    };
  });

  app.put('/admin/provider', async (req) => {
    const admin: UserRow = await requireAdmin(req);
    const input = providerSchema.parse(req.body);

    if (input.apiKey && input.clearApiKey) {
      throw new HttpError(400, 'apiKey and clearApiKey cannot both be set');
    }

    // Existing key (if any) and whether it is still decryptable, so an update
    // that omits apiKey preserves it instead of silently deleting it.
    const existingRows = await sql<
      Array<{ api_key_enc: string | null; created_by: string | null; dek_wrapped: string | null }>
    >`
      SELECT p.api_key_enc, p.created_by, u.dek_wrapped
      FROM providers p
      LEFT JOIN users u ON u.id = p.created_by
      ORDER BY p.created_at DESC
      LIMIT 1
    `;
    const existingRow = existingRows[0] ?? null;
    let decryptable = false;
    if (existingRow?.api_key_enc && existingRow.dek_wrapped) {
      try {
        decryptForDek(unwrapUserDek(existingRow.dek_wrapped), existingRow.api_key_enc);
        decryptable = true;
      } catch {
        decryptable = false;
      }
    }
    const existing: ExistingProviderKey | null = existingRow
      ? {
          apiKeyEnc: existingRow.api_key_enc,
          createdBy: existingRow.created_by,
          decryptable,
        }
      : null;

    const action = decideProviderKeyAction(existing, input);
    const dek = unwrapUserDek(admin.dek_wrapped);
    let keyEnc: string | null = null;
    let createdBy: string | null = admin.id;

    if (action.kind === 'set') {
      keyEnc = encryptForDek(dek, input.apiKey!);
    } else if (action.kind === 'clear' || action.kind === 'none') {
      keyEnc = null;
      createdBy = admin.id;
    } else {
      // preserve: keep the existing ciphertext and the user who owns its DEK
      keyEnc = action.apiKeyEnc;
      createdBy = action.createdBy;
    }

    // Single-provider instance for v0 (ADR 13).
    await sql`DELETE FROM providers`;
    await sql`
      INSERT INTO providers(base_url, api_key_enc, model, created_by)
      VALUES (${input.baseUrl}, ${keyEnc}, ${input.model}, ${createdBy})
    `;
    await audit(admin.id, 'provider.update', {
      baseUrl: input.baseUrl,
      model: input.model,
      keyAction: action.kind,
    });
    return { ok: true };
  });
}
