/**
 * Demo services — lets `docker compose up` produce a working chat with tool
 * calls and no external API key.
 *
 * Two OpenAI-compatible / MCP surfaces on two ports:
 *   :4100/v1/chat/completions   a tiny scripted provider
 *   :4200/mcp                   an MCP server (Streamable HTTP) with 3 tools
 *
 * This is a test fixture, not a model. Replace it in Settings → Provider with
 * any real OpenAI-compatible endpoint (OpenRouter, OpenAI, Ollama, vLLM).
 */
import http from 'node:http';

const PROVIDER_PORT = Number(process.env.PROVIDER_PORT ?? 4100);
const MCP_PORT = Number(process.env.MCP_PORT ?? 4200);
const MCP_TOKEN = process.env.DEMO_MCP_TOKEN ?? 'demo-token';

const json = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

// ─── Scripted OpenAI-compatible provider ─────────────────────────────────

interface ChatMessage {
  role: string;
  content: string | null;
  tool_call_id?: string;
}

interface ToolDef {
  type: 'function';
  function: { name: string; description?: string };
}

function sseWrite(res: http.ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function streamText(res: http.ServerResponse, text: string): void {
  const words = text.split(/(\s+)/);
  let index = 0;
  const timer = setInterval(() => {
    if (index >= words.length) {
      clearInterval(timer);
      sseWrite(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    sseWrite(res, { choices: [{ delta: { content: words[index] } }] });
    index += 1;
  }, 12);
}

const providerServer = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    json(res, 200, { object: 'list', data: [{ id: 'demo-model', object: 'model' }] });
    return;
  }
  if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
    json(res, 404, { error: { message: 'not found' } });
    return;
  }

  let body = '';
  req.on('data', (chunk: Buffer) => {
    body += chunk.toString('utf8');
  });
  req.on('end', () => {
    const parsed = JSON.parse(body) as {
      model?: string;
      messages?: ChatMessage[];
      tools?: ToolDef[];
      stream?: boolean;
    };
    const messages = parsed.messages ?? [];
    const tools = parsed.tools ?? [];
    const last = messages[messages.length - 1];

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    // A tool result has come back: summarise it.
    if (last?.role === 'tool') {
      streamText(res, `The tool answered: ${(last.content ?? '').slice(0, 500)}`);
      return;
    }

    const userText = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';

    // "add 2 and 3" → call the add tool.
    const addTool = tools.find((t) => t.function.name.endsWith('add'));
    const numbers = userText.match(/-?\d+(\.\d+)?/g);

    if (addTool && numbers && numbers.length >= 2) {
      sseWrite(res, {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_demo_1',
                  type: 'function',
                  function: {
                    name: addTool.function.name,
                    arguments: JSON.stringify({ a: Number(numbers[0]), b: Number(numbers[1]) }),
                  },
                },
              ],
            },
          },
        ],
      });
      sseWrite(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    streamText(
      res,
      `Demo provider here — no external model is configured. You said: "${userText.slice(0, 200)}". ` +
        'Point Settings → Provider at any OpenAI-compatible endpoint to use a real model.',
    );
  });
});

// ─── Demo MCP server (Streamable HTTP, 2026-07-28) ───────────────────────

const TOOLS = [
  {
    name: 'add',
    description: 'Add two numbers and return the sum.',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      required: ['a', 'b'],
    },
  },
  {
    name: 'echo',
    description: 'Echo a string back.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'server_time',
    description: 'Return the current server time (UTC).',
    inputSchema: { type: 'object', properties: {} },
  },
];

const mcpServer = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    json(res, 200, { status: 'ok' });
    return;
  }
  if (req.method !== 'POST' || req.url !== '/mcp') {
    json(res, 404, { error: 'not found' });
    return;
  }

  const auth = req.headers.authorization;
  if (MCP_TOKEN && auth !== `Bearer ${MCP_TOKEN}`) {
    json(res, 401, { jsonrpc: '2.0', error: { code: -32001, message: 'unauthorized' } });
    return;
  }

  let body = '';
  req.on('data', (chunk: Buffer) => {
    body += chunk.toString('utf8');
  });
  req.on('end', () => {
    const msg = JSON.parse(body) as {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
    };

    // Notifications get 202 with no body.
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }

    switch (msg.method) {
      case 'initialize':
        json(res, 200, {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2026-07-28',
            capabilities: { tools: {} },
            serverInfo: { name: 'koine-demo-mcp', version: '0.1.0' },
          },
        });
        return;

      case 'tools/list':
        json(res, 200, { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
        return;

      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        let text: string;
        let isError = false;
        if (name === 'add') {
          const a = Number(args.a);
          const b = Number(args.b);
          if (Number.isNaN(a) || Number.isNaN(b)) {
            text = 'a and b must be numbers';
            isError = true;
          } else {
            text = String(a + b);
          }
        } else if (name === 'echo') {
          text = String(args.text ?? '');
        } else if (name === 'server_time') {
          text = new Date().toISOString();
        } else {
          text = `unknown tool ${name}`;
          isError = true;
        }
        json(res, 200, {
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text }], isError },
        });
        return;
      }

      default:
        json(res, 200, {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `method not found: ${msg.method}` },
        });
    }
  });
});

providerServer.listen(PROVIDER_PORT, '0.0.0.0', () => {
  console.log(`demo provider on :${PROVIDER_PORT}`);
});
mcpServer.listen(MCP_PORT, '0.0.0.0', () => {
  console.log(`demo MCP server on :${MCP_PORT}`);
});
