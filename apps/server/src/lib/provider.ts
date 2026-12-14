/**
 * OpenAI-compatible chat client with streaming and tool calling.
 *
 * Any endpoint that speaks /chat/completions works: OpenRouter, OpenAI,
 * Ollama, llama.cpp, vLLM, all of them.
 *
 * Provider requests go through guardedFetch like user-supplied MCP URLs:
 * admin-configured endpoints are still resolved, classified, DNS-pinned and
 * never redirected. `allowInternal` follows the admin's provider setting
 * (see settings.ts) so local models (Ollama on a LAN) work when opted in,
 * while public endpoints always require HTTPS.
 */
import { guardedFetch } from './guarded-fetch.js';

export interface ProviderConfig {
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  /** Admin opt-in: permit internal/RFC1918 destinations (and http to them). */
  allowInternal?: boolean;
}

export interface ToolDef {
  type: 'function';
  function: { name: string; description?: string; parameters?: unknown };
}

export type ProviderMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: RawToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface RawToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ProviderEvent =
  | { type: 'delta'; text: string }
  | { type: 'tools'; calls: RawToolCall[] }
  | { type: 'done' };

interface StreamChoice {
  delta?: {
    content?: string | null;
    tool_calls?: Array<{
      index?: number;
      id?: string;
      function?: { name?: string; arguments?: string };
    }>;
  };
}

export async function* streamCompletion(
  cfg: ProviderConfig,
  messages: ProviderMessage[],
  tools: ToolDef[],
  signal: AbortSignal,
): AsyncGenerator<ProviderEvent> {
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;

  const res = await guardedFetch(
    url,
    {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: cfg.model,
        messages,
        stream: true,
        ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
      }),
    },
    // Streaming completions legitimately run for minutes; the guard's timeout
    // is an upper bound, and the caller's signal still cancels promptly.
    { allowInternal: cfg.allowInternal ?? false, timeoutMs: 600_000 },
  );

  if (res.status >= 300 && res.status < 400) {
    throw new Error(`provider returned a redirect (${res.status}); redirects are not followed`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`provider returned ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.body) throw new Error('provider returned no body');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const pending = new Map<number, { id: string; name: string; arguments: string }>();

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          let parsed: { choices?: StreamChoice[] };
          try {
            parsed = JSON.parse(payload) as { choices?: StreamChoice[] };
          } catch {
            continue;
          }

          const delta = parsed.choices?.[0]?.delta;
          if (!delta) continue;

          if (typeof delta.content === 'string' && delta.content.length > 0) {
            yield { type: 'delta', text: delta.content };
          }

          for (const call of delta.tool_calls ?? []) {
            const index = call.index ?? 0;
            const existing = pending.get(index) ?? { id: '', name: '', arguments: '' };
            if (call.id) existing.id = call.id;
            if (call.function?.name) existing.name = call.function.name;
            if (call.function?.arguments) existing.arguments += call.function.arguments;
            pending.set(index, existing);
          }
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }

  if (pending.size > 0) {
    const calls: RawToolCall[] = [...pending.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, c]) => ({
        id: c.id || `call_${index}`,
        type: 'function' as const,
        function: { name: c.name, arguments: c.arguments || '{}' },
      }))
      .filter((c) => c.function.name.length > 0);
    if (calls.length > 0) yield { type: 'tools', calls };
  }

  yield { type: 'done' };
}
