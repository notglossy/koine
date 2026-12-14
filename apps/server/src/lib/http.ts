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
