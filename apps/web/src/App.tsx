import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { BRAND } from '@koine/shared';
import {
  api,
  type Artifact,
  type AuditEntry,
  type Chat,
  type McpServer,
  type MeResponse,
  type Message,
  type Policy,
  type SandboxResult,
} from './api.js';

type View = 'chat' | 'tools' | 'artifacts' | 'admin';

// ─── Shell ───────────────────────────────────────────────────────────────

export function App(): ReactElement {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <div className="center muted">Loading…</div>;
  if (!me) return <AuthScreen onAuthed={setMe} />;

  return (
    <Shell
      me={me}
      onLogout={async () => {
        await api.logout().catch(() => {});
        setMe(null);
      }}
    />
  );
}

function Shell({ me, onLogout }: { me: MeResponse; onLogout: () => void }): ReactElement {
  const [view, setView] = useState<View>('chat');
  const [dismissed, setDismissed] = useState(false);
  const isAdmin = me.user.role === 'admin';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          {BRAND.name}
          <span className="badge subtle">self-hosted</span>
        </div>
        <nav className="tabs">
          {(
            [
              ['chat', 'Chat'],
              ['tools', 'Tools'],
              ['artifacts', 'Artifacts'],
              ...(isAdmin ? [['admin', 'Admin'] as const] : []),
            ] as Array<readonly [View, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              className={view === key ? 'tab active' : 'tab'}
              onClick={() => setView(key)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          <span className="muted small">
            {me.user.email} · {me.user.role}
          </span>
          <button className="button ghost" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </header>

      {me.suggestAllowlist && !dismissed && isAdmin && (
        <div className="banner">
          <span>
            This instance is in <b>open</b> MCP mode and now has {me.userCount} users — anyone can
            add any MCP server. Consider switching to an allowlist.
          </span>
          <span className="banner-actions">
            <button className="button small" onClick={() => setView('admin')}>
              Review policy
            </button>
            <button className="button ghost small" onClick={() => setDismissed(true)}>
              Dismiss
            </button>
          </span>
        </div>
      )}

      <main className="content">
        {view === 'chat' && <ChatView />}
        {view === 'tools' && <ToolsView />}
        {view === 'artifacts' && <ArtifactsView />}
        {view === 'admin' && isAdmin && <AdminView />}
      </main>
    </div>
  );
}

// ─── Auth ────────────────────────────────────────────────────────────────

function AuthScreen({ onAuthed }: { onAuthed: (me: MeResponse) => void }): ReactElement {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await api.login(email, password);
      else await api.register(email, password);
      onAuthed(await api.me());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <form className="card auth-card" onSubmit={submit}>
        <h1>{BRAND.name}</h1>
        <p className="muted small">{BRAND.tagline}</p>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            minLength={8}
            required
          />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="button primary full" disabled={busy}>
          {mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        <button
          type="button"
          className="link-like"
          onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
        >
          {mode === 'login' ? 'First user? Create the admin account' : 'Have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}

// ─── Chat ────────────────────────────────────────────────────────────────

interface ToolEvent {
  tool: string;
  server?: string;
  status: 'call' | 'ok' | 'error';
  detail?: string;
}

function ChatView(): ReactElement {
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState('');
  const [toolEvents, setToolEvents] = useState<ToolEvent[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadChats = useCallback(async () => {
    const { chats } = await api.chats();
    setChats(chats);
    return chats;
  }, []);

  useEffect(() => {
    void loadChats().then((list) => {
      if (list.length > 0) setActiveId(list[0]!.id);
    });
  }, [loadChats]);

  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      return;
    }
    void api.messages(activeId).then(({ messages }) => setMessages(messages));
  }, [activeId]);

  const newChat = async (): Promise<void> => {
    const { chat } = await api.createChat();
    await loadChats();
    setActiveId(chat.id);
  };

  const send = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!input.trim() || busy) return;
    let chatId = activeId;
    if (!chatId) {
      const { chat } = await api.createChat(input.slice(0, 60));
      await loadChats();
      chatId = chat.id;
      setActiveId(chat.id);
    }

    const content = input;
    setInput('');
    setBusy(true);
    setStreaming('');
    setToolEvents([]);
    setError(null);
    setNotice(null);
    setMessages((prev) => [
      ...prev,
      { id: `local-${Date.now()}`, role: 'user', content, createdAt: new Date().toISOString() },
    ]);

    let assistant = '';
    try {
      await api.streamMessage(chatId, content, {
        onDelta: (text) => {
          assistant += text;
          setStreaming(assistant);
        },
        onToolCall: (info) =>
          setToolEvents((prev) => [
            ...prev,
            { tool: info.tool, server: info.server, status: 'call', detail: info.args },
          ]),
        onToolResult: (info) =>
          setToolEvents((prev) => [
            ...prev,
            { tool: info.tool, status: info.ok ? 'ok' : 'error', detail: info.result },
          ]),
        onNotice: (message) => setNotice(message),
        onError: (message) => setError(message),
        onDone: () => {},
      });
      const { messages } = await api.messages(chatId);
      setMessages(messages);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStreaming('');
      setBusy(false);
    }
  };

  return (
    <div className="chat-layout">
      <aside className="chat-list card">
        <button className="button full" onClick={newChat}>
          + New chat
        </button>
        <ul>
          {chats.map((chat) => (
            <li key={chat.id}>
              <button
                className={chat.id === activeId ? 'chat-item active' : 'chat-item'}
                onClick={() => setActiveId(chat.id)}
              >
                {chat.title}
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="chat-pane card">
        <div className="messages">
          {messages.length === 0 && !streaming && (
            <p className="muted">
              Start a conversation. Add an MCP server in <b>Tools</b> and the model can call it —
              try “add 2 and 3” with the bundled demo tools.
            </p>
          )}
          {messages.map((message) => (
            <div key={message.id} className={`message ${message.role}`}>
              <div className="message-role">{message.role}</div>
              <div className="message-body">{message.content}</div>
            </div>
          ))}
          {toolEvents.length > 0 && (
            <div className="tool-log">
              {toolEvents.map((event, index) => (
                <div key={index} className={`tool-chip ${event.status}`}>
                  <b>{event.tool}</b>
                  {event.server ? <span className="muted"> · {event.server}</span> : null}
                  <code>{event.detail?.slice(0, 200)}</code>
                </div>
              ))}
            </div>
          )}
          {streaming && (
            <div className="message assistant">
              <div className="message-role">assistant</div>
              <div className="message-body">{streaming}</div>
            </div>
          )}
          {notice && <div className="notice">{notice}</div>}
          {error && <div className="error">{error}</div>}
        </div>

        <form className="composer" onSubmit={send}>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask anything…"
            disabled={busy}
          />
          <button className="button primary" disabled={busy || !input.trim()}>
            {busy ? '…' : 'Send'}
          </button>
        </form>
      </section>
    </div>
  );
}

// ─── Tools ───────────────────────────────────────────────────────────────

function ToolsView(): ReactElement {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [name, setName] = useState('Demo tools');
  const [url, setUrl] = useState('http://demo:4200/mcp');
  const [authHeader, setAuthHeader] = useState('Bearer demo-token');
  const [mcpError, setMcpError] = useState<string | null>(null);

  const [code, setCode] = useState(
    'import platform\nprint("python", platform.python_version())\nprint("sum", sum(range(1, 11)))\n',
  );
  const [sandbox, setSandbox] = useState<SandboxResult | null>(null);
  const [sandboxError, setSandboxError] = useState<string | null>(null);

  const [title, setTitle] = useState('Hello artifact');
  const [html, setHtml] = useState(
    '<!doctype html><html><body style="font-family:system-ui;padding:2rem">\n  <h1>Hello from an artifact</h1>\n  <p>Rendered on an isolated origin.</p>\n</body></html>',
  );
  const [published, setPublished] = useState<Artifact | null>(null);

  const load = useCallback(async () => {
    const { servers } = await api.mcpServers();
    setServers(servers);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addServer = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setMcpError(null);
    try {
      await api.addMcp(name, url, authHeader || undefined);
      await load();
    } catch (err) {
      setMcpError((err as Error).message);
    }
  };

  return (
    <div className="grid">
      <section className="card">
        <h2>Your MCP servers</h2>
        <p className="muted small">
          You own these. Credentials are encrypted per user and never shared. In allowlist mode
          only approved domains can be added.
        </p>
        <ul className="list">
          {servers.map((server) => (
            <li key={server.id}>
              <div>
                <b>{server.name}</b>
                <div className="muted small">{server.url}</div>
                <div className="muted small">
                  {server.tools.length} tool{server.tools.length === 1 ? '' : 's'}:{' '}
                  {server.tools.map((t) => t.name).join(', ') || 'none'}
                </div>
              </div>
              <button
                className="button ghost small"
                onClick={async () => {
                  await api.deleteMcp(server.id);
                  await load();
                }}
              >
                Remove
              </button>
            </li>
          ))}
          {servers.length === 0 && <li className="muted">No servers yet.</li>}
        </ul>

        <form className="stack" onSubmit={addServer}>
          <label className="field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label className="field">
            <span>Streamable HTTP URL</span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} required />
          </label>
          <label className="field">
            <span>Authorization header (optional)</span>
            <input value={authHeader} onChange={(e) => setAuthHeader(e.target.value)} />
          </label>
          {mcpError && <div className="error">{mcpError}</div>}
          <button className="button primary">Add server</button>
        </form>
      </section>

      <section className="card">
        <h2>Sandbox</h2>
        <p className="muted small">
          Runs in a throwaway gVisor container: no network, read-only root, 1 CPU, 512 MiB, 30 s.
        </p>
        <textarea rows={6} value={code} onChange={(e) => setCode(e.target.value)} />
        <button
          className="button primary"
          onClick={async () => {
            setSandboxError(null);
            setSandbox(null);
            try {
              const { result } = await api.runSandbox(code);
              setSandbox(result);
            } catch (err) {
              setSandboxError((err as Error).message);
            }
          }}
        >
          Run code
        </button>
        {sandboxError && <div className="error">{sandboxError}</div>}
        {sandbox && (
          <pre className="output">
            exit {sandbox.exitCode ?? 'killed'}
            {sandbox.timedOut ? ' (timed out)' : ''} · {sandbox.durationMs} ms · {sandbox.runtime}
            {'\n'}
            {sandbox.stdout}
            {sandbox.stderr ? `\n[stderr]\n${sandbox.stderr}` : ''}
          </pre>
        )}
      </section>

      <section className="card">
        <h2>Publish an artifact</h2>
        <p className="muted small">
          Served from a different origin with a CSP sandbox header. Anyone with the link can view
          it.
        </p>
        <label className="field">
          <span>Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <textarea rows={6} value={html} onChange={(e) => setHtml(e.target.value)} />
        <button
          className="button primary"
          onClick={async () => {
            const { artifact } = await api.publishArtifact(title, html);
            setPublished(artifact);
          }}
        >
          Publish
        </button>
        {published && (
          <div className="notice">
            Published —{' '}
            <a href={published.url} target="_blank" rel="noreferrer">
              open artifact
            </a>
            <div className="muted small">{published.url}</div>
          </div>
        )}
      </section>
    </div>
  );
}

// ─── Artifacts ───────────────────────────────────────────────────────────

function ArtifactsView(): ReactElement {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);

  useEffect(() => {
    void api.artifacts().then(({ artifacts }) => setArtifacts(artifacts));
  }, []);

  return (
    <section className="card">
      <h2>Published artifacts</h2>
      <p className="muted small">Shared across this instance; links are unguessable.</p>
      <ul className="list">
        {artifacts.map((artifact) => (
          <li key={artifact.id}>
            <div>
              <a href={artifact.url} target="_blank" rel="noreferrer">
                <b>{artifact.title}</b>
              </a>
              <div className="muted small">
                {artifact.ownerEmail} · {new Date(artifact.createdAt).toLocaleString()}
              </div>
            </div>
            <a className="button ghost small" href={artifact.url} target="_blank" rel="noreferrer">
              Open
            </a>
          </li>
        ))}
        {artifacts.length === 0 && <li className="muted">Nothing published yet.</li>}
      </ul>
    </section>
  );
}

// ─── Admin ───────────────────────────────────────────────────────────────

function AdminView(): ReactElement {
  const [policy, setPolicy] = useState<Policy>({ mode: 'open', domains: [], allowInternal: false });
  const [domainsText, setDomainsText] = useState('');
  const [saved, setSaved] = useState(false);

  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);

  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [{ policy }, provider, audit] = await Promise.all([
      api.policy(),
      api.provider(),
      api.audit(),
    ]);
    setPolicy(policy);
    setDomainsText(policy.domains.join('\n'));
    setBaseUrl(provider.provider.baseUrl);
    setModel(provider.provider.model);
    setHasKey(provider.provider.hasKey);
    setAuditEntries(audit.entries);
  }, []);

  useEffect(() => {
    void load().catch((err: Error) => setError(err.message));
  }, [load]);

  const savePolicy = async (): Promise<void> => {
    setError(null);
    try {
      const domains = domainsText
        .split('\n')
        .map((d) => d.trim())
        .filter(Boolean);
      const { policy: updated } = await api.updatePolicy({ ...policy, domains });
      setPolicy(updated);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="grid">
      <section className="card">
        <h2>MCP policy</h2>
        <label className="field">
          <span>Mode</span>
          <select
            value={policy.mode}
            onChange={(e) => setPolicy({ ...policy, mode: e.target.value as Policy['mode'] })}
          >
            <option value="open">open — users may add any MCP server</option>
            <option value="allowlist">allowlist — approved domains only</option>
          </select>
        </label>
        <label className="field">
          <span>Allowed domains (one per line; *.example.com matches subdomains)</span>
          <textarea
            rows={5}
            value={domainsText}
            onChange={(e) => setDomainsText(e.target.value)}
            disabled={policy.mode !== 'allowlist'}
          />
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={policy.allowInternal}
            onChange={(e) => setPolicy({ ...policy, allowInternal: e.target.checked })}
          />
          <span>
            Allow internal addresses (RFC1918, loopback). Metadata endpoints stay blocked.
          </span>
        </label>
        {error && <div className="error">{error}</div>}
        <button className="button primary" onClick={savePolicy}>
          {saved ? 'Saved' : 'Save policy'}
        </button>
      </section>

      <section className="card">
        <h2>Model provider</h2>
        <p className="muted small">
          Any OpenAI-compatible endpoint. The key is encrypted at rest and never returned to the
          browser.
        </p>
        <label className="field">
          <span>Base URL</span>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://openrouter.ai/api/v1"
          />
        </label>
        <label className="field">
          <span>Model</span>
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="anthropic/claude-sonnet-4.5"
          />
        </label>
        <label className="field">
          <span>API key {hasKey ? '(stored — leave blank to keep)' : ''}</span>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasKey ? '••••••••' : 'sk-or-…'}
          />
        </label>
        <button
          className="button primary"
          onClick={async () => {
            setError(null);
            try {
              await api.updateProvider(baseUrl, model, apiKey || undefined);
              setApiKey('');
              await load();
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          Save provider
        </button>
      </section>

      <section className="card wide">
        <h2>Audit log</h2>
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {auditEntries.map((entry) => (
              <tr key={entry.id}>
                <td className="muted small">{new Date(entry.at).toLocaleString()}</td>
                <td className="small">{entry.actor ?? '—'}</td>
                <td className="small">
                  <span className={entry.action.includes('blocked') ? 'badge danger' : 'badge'}>
                    {entry.action}
                  </span>
                </td>
                <td className="small">
                  <code>{JSON.stringify(entry.detail).slice(0, 180)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
