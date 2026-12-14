/**
 * Small HTTP helpers shared by the routes.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sql, type UserRow } from '../db.js';
import { env } from '../env.js';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const SESSION_COOKIE = 'koine_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ─── Rate limiting ───────────────────────────────────────────────────────
// Process-local fixed window. Koine is a single-process self-hosted app, so
// this is adequate; a multi-instance deployment needs a shared store.

const RATE_BUCKETS = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_BUCKETS = 10_000;

/** True when the caller has exceeded `limit` attempts in the current window. */
export async function checkRateLimit(key: string, limit: number, windowMs = RATE_WINDOW_MS): Promise<boolean> {
  const now = Date.now();
  // Opportunistically drop expired buckets so the map cannot grow unbounded.
  if (RATE_BUCKETS.size > RATE_MAX_BUCKETS) {
    for (const [k, v] of RATE_BUCKETS) {
      if (v.resetAt <= now) RATE_BUCKETS.delete(k);
    }
  }
  const bucket = RATE_BUCKETS.get(key);
  if (!bucket || bucket.resetAt <= now) {
    RATE_BUCKETS.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

export async function requireUser(req: FastifyRequest): Promise<UserRow> {
  const sid = req.cookies[SESSION_COOKIE];
  if (!sid) throw new HttpError(401, 'authentication required', 'unauthenticated');
  const rows = await sql<UserRow[]>`
    SELECT u.* FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ${sid} AND s.expires_at > now()
  `;
  const user = rows[0];
  if (!user) throw new HttpError(401, 'session expired', 'session_expired');
  return user;
}

export async function requireAdmin(req: FastifyRequest): Promise<UserRow> {
  const user = await requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'admin only', 'forbidden');
  return user;
}

export async function createSession(userId: string): Promise<string> {
  const rows = await sql<{ id: string }[]>`
    INSERT INTO sessions(user_id, expires_at)
    VALUES (${userId}, now() + interval '7 days')
    RETURNING id
  `;
  return rows[0]!.id;
}

export function setSessionCookie(reply: FastifyReply, sessionId: string): void {
  reply.setCookie(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.APP_ORIGIN.startsWith('https://'),
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
