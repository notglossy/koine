/**
 * Policy and provider resolution shared by routes.
 */
import type { ProviderConfig } from './provider.js';
import { getSetting, sql } from '../db.js';
import { DEMO_PROVIDER, env } from '../env.js';
import { decryptForDek, unwrapUserDek } from './crypto.js';
import type { McpPolicy } from './mcp-client.js';

export async function getPolicy(): Promise<McpPolicy> {
  const [mode, domains, allowInternal] = await Promise.all([
    getSetting<'open' | 'allowlist'>('mcp_mode', 'open'),
    getSetting<string[]>('mcp_domains', []),
    getSetting<boolean>('allow_internal', false),
  ]);
  return { mode, domains, allowInternal };
}

/**
 * Provider resolution order (ADR 13): admin-configured row in the database,
 * then environment defaults, then the bundled demo provider so that a fresh
 * `docker compose up` can chat without any external key.
 */
export async function resolveProvider(): Promise<ProviderConfig> {
  const rows = await sql<
    Array<{ base_url: string; api_key_enc: string | null; model: string; dek_wrapped: string | null }>
  >`
    SELECT p.base_url, p.api_key_enc, p.model, u.dek_wrapped
    FROM providers p
    LEFT JOIN users u ON u.id = p.created_by
    ORDER BY p.created_at DESC
    LIMIT 1
  `;

  const row = rows[0];
  if (row) {
    let apiKey: string | null = null;
    if (row.api_key_enc && row.dek_wrapped) {
      apiKey = decryptForDek(unwrapUserDek(row.dek_wrapped), row.api_key_enc);
    }
    return { baseUrl: row.base_url, apiKey, model: row.model };
  }

  if (env.PROVIDER_BASE_URL && env.PROVIDER_MODEL) {
    return {
      baseUrl: env.PROVIDER_BASE_URL,
      apiKey: env.PROVIDER_API_KEY ?? null,
      model: env.PROVIDER_MODEL,
    };
  }

  return { baseUrl: DEMO_PROVIDER.baseUrl, apiKey: null, model: DEMO_PROVIDER.model };
}
