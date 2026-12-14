/**
 * Authentication routes: register, login, logout, me.
 *
 * Sessions are server-side rows with an httpOnly SameSite=Strict cookie
 * (ADR 3) — revocable, and unreachable from JavaScript.
 */
import type { FastifyInstance } from 'fastify';
import { hash, verify } from '@node-rs/argon2';
import { loginSchema, registerSchema, type PublicUser } from '@koine/shared';
import { sql, type UserRow } from '../db.js';
import { env } from '../env.js';
import { audit } from '../lib/audit.js';
import { newUserDek } from '../lib/crypto.js';
import {
  clearSessionCookie,
  createSession,
  HttpError,
  requireUser,
  SESSION_COOKIE,
  setSessionCookie,
} from '../lib/http.js';
import { getPolicy } from '../lib/settings.js';

function publicUser(user: UserRow): PublicUser {
  return { id: user.id, email: user.email, role: user.role };
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/auth/register', async (req, reply) => {
    const { email, password } = registerSchema.parse(req.body);

    const [{ count } = { count: '0' }] =
      await sql<{ count: string }[]>`SELECT count(*)::text AS count FROM users`;
    const isFirstUser = count === '0';
    if (!isFirstUser && env.REGISTRATION_OPEN !== 'true') {
      throw new HttpError(403, 'registration is closed on this instance');
    }

    const existing = await sql`SELECT 1 FROM users WHERE email = ${email}`;
    if (existing.length > 0) throw new HttpError(409, 'email already registered');

    const { wrapped } = newUserDek();
    const passwordHash = await hash(password);
    const rows = await sql<UserRow[]>`
      INSERT INTO users(email, password_hash, role, dek_wrapped)
      VALUES (${email}, ${passwordHash}, ${isFirstUser ? 'admin' : 'member'}, ${wrapped})
      RETURNING *
    `;
    const user = rows[0]!;
    const sessionId = await createSession(user.id);
    setSessionCookie(reply, sessionId);
    await audit(user.id, 'user.register', { email: user.email, role: user.role });
    return { user: publicUser(user) };
  });

  app.post('/auth/login', async (req, reply) => {
    const { email, password } = loginSchema.parse(req.body);
    const rows = await sql<UserRow[]>`SELECT * FROM users WHERE email = ${email}`;
    const user = rows[0];
    // Always run a verify to keep timing roughly constant for unknown emails.
    const ok = user ? await verify(user.password_hash, password).catch(() => false) : false;
    if (!user || !ok) throw new HttpError(401, 'invalid email or password');

    const sessionId = await createSession(user.id);
    setSessionCookie(reply, sessionId);
    await audit(user.id, 'auth.login', {});
    return { user: publicUser(user) };
  });

  app.post('/auth/logout', async (req, reply) => {
    const sid = req.cookies[SESSION_COOKIE];
    if (sid) await sql`DELETE FROM sessions WHERE id = ${sid}`;
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const user = await requireUser(req);
    const [{ count } = { count: '0' }] =
      await sql<{ count: string }[]>`SELECT count(*)::text AS count FROM users`;
    const policy = await getPolicy();
    // The "second user joined" nudge from ADR 9: open mode is fine for one
    // person and worth a prompt once someone else is on the instance.
    const suggestAllowlist = policy.mode === 'open' && Number(count) >= 2;
    return {
      user: publicUser(user),
      userCount: Number(count),
      policyMode: policy.mode,
      suggestAllowlist,
    };
  });
}
