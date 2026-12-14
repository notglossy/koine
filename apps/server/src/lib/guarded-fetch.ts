/**
 * Every outbound request to a user-supplied URL goes through here.
 *
 * The important detail is connect-time pinning: we resolve the hostname,
 * validate *every* returned address, and then connect to the validated
 * address while preserving the hostname for the Host header and TLS SNI.
 * Resolving again inside the HTTP client would reopen the check-then-connect
 * (DNS rebinding) window that the validation was meant to close.
 *
 * Redirects are never followed: a 30x is returned to the caller, which either
 * treats it as an error or re-validates the Location through this same
 * function.
 */
import { Agent, fetch as undiciFetch, type Dispatcher, type RequestInit } from 'undici';
import { BlockedUrlError, classifyIp, isInternalAddress, resolveAll } from './ssrf.js';

export interface GuardOptions {
  /** Admin opt-in to RFC1918 / loopback / ULA destinations (ADR 9). */
  allowInternal: boolean;
  /** Force HTTPS even for internal destinations. Default: false. */
  requireHttps?: boolean;
  timeoutMs?: number;
}

const USER_AGENT = 'koine/0.1 (+https://github.com/notglossy/koine)';

export async function guardedFetch(
  rawUrl: string,
  init: RequestInit,
  opts: GuardOptions,
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedUrlError('invalid URL');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BlockedUrlError(`unsupported scheme ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new BlockedUrlError('credentials in URL are not allowed');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');

  let addresses;
  try {
    addresses = await resolveAll(hostname);
  } catch {
    throw new BlockedUrlError('hostname did not resolve');
  }
  if (addresses.length === 0) throw new BlockedUrlError('hostname did not resolve');

  // Every address must pass — a hostname that resolves to both a public and
  // a private address must not be reachable through the public one.
  for (const addr of addresses) {
    const reason = classifyIp(addr.address, opts.allowInternal);
    if (reason) throw new BlockedUrlError(reason);
  }

  // HTTPS is required for public destinations regardless of the internal
  // opt-in. Plain http to an internal address is allowed only when the admin
  // opted in — and only because every address above already passed the
  // internal-allowed classification.
  const isExternal = addresses.some((addr) => !isInternalAddress(addr.address));
  if (opts.requireHttps === true || (isExternal && url.protocol !== 'https:')) {
    throw new BlockedUrlError('https required for external hosts');
  }
  if (!opts.allowInternal && url.protocol !== 'https:') {
    throw new BlockedUrlError('https required for external hosts');
  }

  const pinned = addresses[0]!;

  // Pin the connection to the validated address. `all: true` lookups are
  // supported because undici may request them.
  const dispatcher = new Agent({
    connect: {
      lookup: (_host, options, callback) => {
        const cb = callback as unknown as (
          err: NodeJS.ErrnoException | null,
          address: string | { address: string; family: number }[],
          family?: number,
        ) => void;
        if (options && (options as { all?: boolean }).all) {
          cb(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
          cb(null, pinned.address, pinned.family);
        }
      },
    },
  });

  // Combine the caller's signal with our timeout without losing either: an
  // explicit caller signal that never fires must not disable the timeout, and
  // a caller abort must still cancel the request.
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;

  try {
    const res = await undiciFetch(url, {
      ...init,
      redirect: 'manual',
      dispatcher: dispatcher as Dispatcher,
      signal,
      headers: { 'user-agent': USER_AGENT, ...(init.headers as Record<string, string> | undefined) },
    });
    // Defer closing the dispatcher until the body has been consumed or
    // cancelled, so closing the pool cannot abort a streaming response.
    wrapBodyWithCleanup(res, () => void dispatcher.close().catch(() => {}));
    return res;
  } catch (err) {
    void dispatcher.close().catch(() => {});
    throw err;
  }
}

/**
 * Wrap a response body so `cleanup` (dispatcher close) runs exactly once,
 * when the body finishes or is cancelled. Without this, closing the Agent
 * immediately after headers arrive can abort the stream.
 */
function wrapBodyWithCleanup(res: Response, cleanup: () => void): void {
  const body = res.body;
  if (!body) {
    cleanup();
    return;
  }
  let done = false;
  const run = (): void => {
    if (!done) {
      done = true;
      cleanup();
    }
  };
  const reader = body.getReader();
  const wrapped = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: finished, value } = await reader.read();
        if (finished) {
          controller.close();
          run();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        controller.error(err);
        run();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        run();
      }
    },
  });
  Object.defineProperty(res, 'body', { value: wrapped, configurable: true });
}

/** True when a response is a redirect we refused to follow. */
export function isRefusedRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}
