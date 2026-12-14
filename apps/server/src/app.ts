/**
 * Fastify application factory.
 *
 * Route plugins are registered here; the process entry point (index.ts)
 * only deals with migrations, listening and graceful shutdown.
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { env } from './env.js';
import { HttpError } from './lib/http.js';
import { BlockedUrlError } from './lib/ssrf.js';
import { adminRoutes } from './routes/admin.js';
import { artifactRoutes } from './routes/artifacts.js';
import { authRoutes } from './routes/auth.js';
import { chatRoutes } from './routes/chats.js';
import { mcpRoutes } from './routes/mcp.js';
import { sandboxRoutes } from './routes/sandbox.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: true,
    // Must exceed the largest accepted payload (2,000,000-char artifact HTML,
    // up to 4 bytes/char in UTF-8) plus JSON overhead.
    bodyLimit: 10 * 1024 * 1024,
  });

  await app.register(cookie);

  // Registered before the route plugins so it applies to every one of them.
  app.setErrorHandler((err, req, reply) => {
    // A hijacked SSE response cannot be turned into an error response.
    if (reply.raw.headersSent) {
      if (!reply.raw.writableEnded) reply.raw.end();
      return;
    }

    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          message: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
          code: 'validation_error',
        },
      });
    }
    if (err instanceof BlockedUrlError) {
      return reply.code(403).send({ error: { message: err.reason, code: 'blocked' } });
    }
    if (err instanceof HttpError) {
      return reply
        .code(err.statusCode)
        .send({ error: { message: err.message, code: err.code ?? 'error' } });
    }

    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { message: 'internal error', code: 'internal' } });
  });

  // CSRF defence for a cookie-authenticated API: reject state-changing
  // requests whose Origin is not the app origin. Non-browser clients that
  // omit Origin are still blocked by SameSite=Strict on the cookie.
  app.addHook('onRequest', async (req) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (origin && origin !== env.APP_ORIGIN) {
      throw new HttpError(403, 'origin not allowed', 'bad_origin');
    }
  });

  app.get('/api/health', async () => ({ status: 'ok' }));

  await app.register(authRoutes, { prefix: '/api' });
  await app.register(chatRoutes, { prefix: '/api' });
  await app.register(mcpRoutes, { prefix: '/api' });
  await app.register(adminRoutes, { prefix: '/api' });
  await app.register(sandboxRoutes, { prefix: '/api' });
  await app.register(artifactRoutes, { prefix: '/api' });

  // Built web app, when present (production image). In development the SPA
  // is served by Vite and proxies /api here.
  const webRoot = path.resolve(process.cwd(), 'web');
  if (existsSync(path.join(webRoot, 'index.html'))) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api')) {
        return reply.code(404).send({ error: { message: 'not found', code: 'not_found' } });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
