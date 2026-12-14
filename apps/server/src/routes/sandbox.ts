/**
 * Sandbox execution route.
 *
 * Delegates to the runner, which owns the Docker socket (ADR 6). The app
 * itself has no container control.
 */
import type { FastifyInstance } from 'fastify';
import { sandboxRunSchema } from '@koine/shared';
import { audit } from '../lib/audit.js';
import { HttpError, requireUser } from '../lib/http.js';
import { runInSandbox } from '../lib/sandbox.js';

export async function sandboxRoutes(app: FastifyInstance): Promise<void> {
  app.post('/sandbox/run', async (req) => {
    const user = await requireUser(req);
    const { code } = sandboxRunSchema.parse(req.body);
    if (Buffer.byteLength(code, 'utf8') > 64_000) {
      throw new HttpError(413, 'code too large');
    }

    const result = await runInSandbox(code, user.id);
    await audit(user.id, 'sandbox.run', {
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      runtime: result.runtime,
      codeBytes: code.length,
    });
    return { result };
  });
}
