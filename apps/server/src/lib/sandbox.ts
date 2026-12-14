/**
 * Client for the sandbox runner.
 *
 * The app never touches the Docker socket (ADR 6/8). It asks the runner,
 * which owns the socket, for one execution.
 */
import type { SandboxResult } from '@koine/shared';
import { env } from '../env.js';
import { HttpError } from './http.js';

export async function runInSandbox(code: string, userId: string): Promise<SandboxResult> {
  let res: Response;
  try {
    res = await fetch(`${env.SANDBOX_RUNNER_URL}/run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-runner-token': env.SANDBOX_RUNNER_TOKEN,
      },
      body: JSON.stringify({ code, userId }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw new HttpError(502, `sandbox runner unreachable: ${(err as Error).message}`);
  }

  if (res.status === 429) {
    throw new HttpError(429, 'sandbox capacity reached; try again shortly', 'sandbox_busy');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new HttpError(502, `sandbox runner error ${res.status}: ${text.slice(0, 200)}`);
  }

  return (await res.json()) as SandboxResult;
}
