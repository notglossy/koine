/**
 * Thin API client. Cookie auth (credentials: 'include'), JSON everywhere,
 * SSE parsed by hand because the chat endpoint streams from a POST.
 */
export interface User {
  id: string;
  email: string;
  role: 'admin' | 'member';
}

export interface MeResponse {
  user: User;
  userCount: number;
  policyMode: 'open' | 'allowlist';
  suggestAllowlist: boolean;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    ...init,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const error = (data as { error?: { message?: string } }).error;
    throw new Error(error?.message ?? `request failed (${res.status})`);
  }
  return data as T;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface McpServer {
  id: string;
  name: string;
  url: string;
  tools: { name: string; description?: string }[];
}

export interface Policy {
  mode: 'open' | 'allowlist';
  domains: string[];
  allowInternal: boolean;
}

export interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  runtime: string;
}

export interface Artifact {
  id: string;
  title: string;
  ownerEmail: string;
  url: string;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  detail: Record<string, unknown>;
  at: string;
  actor: string | null;
}

export interface StreamHandlers {
  onDelta: (text: string) => void;
  onToolCall: (info: { tool: string; server: string; args: string }) => void;
  onToolResult: (info: { tool: string; ok: boolean; result: string }) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onDone: () => void;
}

export const api = {
  me: () => request<MeResponse>('/auth/me'),
  login: (email: string, password: string) =>
    request<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  register: (email: string, password: string) =>
    request<{ user: User }>('/auth/register', { method: 'POST', body: JSON.stringify({ email, password }) }),
  logout: () => request<{ ok: true }>('/auth/logout', { method: 'POST' }),

  chats: () => request<{ chats: Chat[] }>('/chats'),
  createChat: (title?: string) =>
    request<{ chat: Chat }>('/chats', { method: 'POST', body: JSON.stringify(title ? { title } : {}) }),
  messages: (chatId: string) => request<{ messages: Message[] }>(`/chats/${chatId}/messages`),

  mcpServers: () => request<{ servers: McpServer[] }>('/mcp/servers'),
  addMcp: (name: string, url: string, authHeader?: string) =>
    request<{ server: McpServer }>('/mcp/servers', {
      method: 'POST',
      body: JSON.stringify({ name, url, ...(authHeader ? { authHeader } : {}) }),
    }),
  deleteMcp: (id: string) => request<{ ok: true }>(`/mcp/servers/${id}`, { method: 'DELETE' }),

  policy: () =>
    request<{ policy: Policy; userCount: number; suggestAllowlist: boolean }>('/admin/policy'),
  updatePolicy: (policy: Policy) =>
    request<{ policy: Policy }>('/admin/policy', { method: 'PUT', body: JSON.stringify(policy) }),
  audit: () => request<{ entries: AuditEntry[] }>('/admin/audit'),
  provider: () =>
    request<{ provider: { baseUrl: string; model: string; hasKey: boolean } }>('/admin/provider'),
  updateProvider: (baseUrl: string, model: string, apiKey?: string) =>
    request<{ ok: true }>('/admin/provider', {
      method: 'PUT',
      body: JSON.stringify({ baseUrl, model, ...(apiKey ? { apiKey } : {}) }),
    }),

  runSandbox: (code: string) =>
    request<{ result: SandboxResult }>('/sandbox/run', { method: 'POST', body: JSON.stringify({ code }) }),

  publishArtifact: (title: string, html: string) =>
    request<{ artifact: Artifact }>('/artifacts', { method: 'POST', body: JSON.stringify({ title, html }) }),
  artifacts: () => request<{ artifacts: Artifact[] }>('/artifacts'),

  async streamMessage(chatId: string, content: string, handlers: StreamHandlers): Promise<void> {
    const res = await fetch(`/api/chats/${chatId}/messages`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    if (!res.ok || !res.body) {
      handlers.onError(`request failed (${res.status})`);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        let event = 'message';
        const dataLines: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) continue;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(dataLines.join('')) as Record<string, unknown>;
        } catch {
          continue;
        }
        switch (event) {
          case 'delta':
            handlers.onDelta(String(payload.text ?? ''));
            break;
          case 'tool_call':
            handlers.onToolCall(payload as unknown as { tool: string; server: string; args: string });
            break;
          case 'tool_result':
            handlers.onToolResult(payload as unknown as { tool: string; ok: boolean; result: string });
            break;
          case 'notice':
            handlers.onNotice(String(payload.message ?? ''));
            break;
          case 'error':
            handlers.onError(String(payload.message ?? ''));
            break;
          case 'done':
            handlers.onDone();
            break;
          default:
            break;
        }
      }
    }
  },
};
