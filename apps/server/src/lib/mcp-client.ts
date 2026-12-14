/**
 * Minimal MCP client over Streamable HTTP.
 *
 * Deliberately hand-rolled: it is small, it goes through our SSRF-guarded
 * fetch on every request, and it targets the current spec revision
 * (2026-07-28), which removed protocol-level sessions — so there is no
 * session id to juggle between calls.
 *
 * Scope for v0: initialize, tools/list, tools/call. See ROADMAP.md for the
 * official SDK migration and for stdio transport (which belongs inside the
 * sandbox, never on the host — ADR 4).
 */
import { BRAND } from '@koine/shared';
import { guardedFetch, isRefusedRedirect } from './guarded-fetch.js';
import { anyDomainMatches, BlockedUrlError } from './ssrf.js';

export const MCP_PROTOCOL_VERSION = '2026-07-28';

export interface McpPolicy {
  mode: 'open' | 'allowlist';
  domains: string[];
  allowInternal: boolean;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

interface RpcOptions {
  authHeader?: string | null;
  policy: McpPolicy;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

export class McpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpError';
  }
}

function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^\[|\]$/g, '');
}

/**
 * Allowlist enforcement (ADR 9). Applied when a server is added AND again on
 * every call, so switching the policy to allowlist takes effect immediately
 * for servers that already exist.
 */
export function assertAllowedByPolicy(url: string, policy: McpPolicy): void {
  if (policy.mode !== 'allowlist') return;
  const host = hostOf(url);
  if (!anyDomainMatches(host, policy.domains)) {
    throw new BlockedUrlError(`domain "${host}" is not on the MCP allowlist`);
  }
}

function buildHeaders(authHeader?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': MCP_PROTOCOL_VERSION,
  };
  if (authHeader) headers.authorization = authHeader;
  return headers;
}

/** Read the first JSON-RPC message from an SSE response body. */
async function readFirstSseMessage(res: Response): Promise<JsonRpcResponse> {
  if (!res.body) throw new McpError('empty SSE response');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('');
        if (!data) continue;
        try {
          return JSON.parse(data) as JsonRpcResponse;
        } catch {
          // keep reading
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  throw new McpError('MCP server closed the stream without a response');
}

async function rpc(url: string, body: unknown, opts: RpcOptions): Promise<JsonRpcResponse> {
  const res = await guardedFetch(
    url,
    {
      method: 'POST',
      headers: buildHeaders(opts.authHeader),
      body: JSON.stringify(body),
    },
    { allowInternal: opts.policy.allowInternal },
  );

  if (isRefusedRedirect(res.status)) {
    throw new McpError(`MCP server redirected (${res.status}); redirects are not followed`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new McpError(`MCP server returned ${res.status}: ${text.slice(0, 200)}`);
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    return readFirstSseMessage(res);
  }
  // 202 Accepted (notifications) and 204 No Content carry no body.
  if (res.status === 202 || res.status === 204) return { jsonrpc: '2.0' };
  return (await res.json()) as JsonRpcResponse;
}

async function initialize(url: string, opts: RpcOptions): Promise<void> {
  const res = await rpc(
    url,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: BRAND.slug, version: '0.1.0' },
      },
    },
    opts,
  );
  if (res.error) throw new McpError(`initialize failed: ${res.error.message}`);

  // Required notification; servers may answer 202 with no body.
  await rpc(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, opts);
}

export async function fetchTools(
  url: string,
  authHeader: string | null,
  policy: McpPolicy,
): Promise<McpToolDef[]> {
  assertAllowedByPolicy(url, policy);
  const opts: RpcOptions = { authHeader, policy };
  await initialize(url, opts);

  const res = await rpc(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, opts);
  if (res.error) throw new McpError(`tools/list failed: ${res.error.message}`);

  const result = res.result as { tools?: Array<{ name?: string; description?: string; inputSchema?: unknown }> };
  const tools = Array.isArray(result?.tools) ? result.tools : [];
  return tools
    .filter((t): t is { name: string; description?: string; inputSchema?: unknown } => typeof t.name === 'string')
    .map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

export async function callTool(
  url: string,
  authHeader: string | null,
  policy: McpPolicy,
  toolName: string,
  args: Record<string, unknown>,
): Promise<string> {
  // Re-checked on every call, not just at add time.
  assertAllowedByPolicy(url, policy);
  const opts: RpcOptions = { authHeader, policy };
  await initialize(url, opts);

  const res = await rpc(
    url,
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    },
    opts,
  );
  if (res.error) throw new McpError(`tools/call failed: ${res.error.message}`);

  const result = res.result as { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
  const text = (result?.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
  if (result?.isError) throw new McpError(text || 'tool returned an error');
  return text || JSON.stringify(result ?? null);
}
