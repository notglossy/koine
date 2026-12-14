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
  checkRateLimit,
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

/**
 * Verified against when the account does not exist, so login timing does not
 * reveal whether an email is registered. This is a dummy hash of a throwaway
 * password, not a credential.
 */
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$7DUKIbT/tAYOC0e9oOppdA$BJqzIi7VacWIzZ85Ds6zpEAJLn6kXMWZQnOU0JyUxfc';

type RegisterTxResult =
  | { ok: true; user: UserRow }
  | { ok: false; reason: 'exists' | 'closed' };

/**
 * The "first user is admin" decision and the insert happen under an advisory
 * lock, so two concurrent registrations on a fresh instance cannot both
 * observe an empty users table and both become admins.
 */
async function registerUser(email: string, passwordHash: string, wrappedDek: string): Promise<RegisterTxResult> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(727001)`;
    const [{ count } = { count: '0' }] =
      await tx<{ count: string }[]>`SELECT count(*)::text AS count FROM users`;
    const isFirstUser = count === '0';
    if (!isFirstUser && env.REGISTRATION_OPEN !== 'true') {
      return { ok: false, reason: 'closed' } as const;
    }
    try {
      const rows = await tx<UserRow[]>`
        INSERT INTO users(email, password_hash, role, dek_wrapped)
        VALUES (${email}, ${passwordHash}, ${isFirstUser ? 'admin' : 'member'}, ${wrappedDek})
        RETURNING *
      `;
      return { ok: true, user: rows[0]! } as const;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return { ok: false, reason: 'exists' } as const;
      }
      throw err;
    }
  });
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/auth/register', async (req, reply) => {
    const { email, password } = registerSchema.parse(req.body);
    const limited = await checkRateLimit(`register:${req.ip}`, 5, 60_000);
    if (limited) throw new HttpError(429, 'too many registration attempts', 'rate_limited');

    const { wrapped } = newUserDek();
    const passwordHash = await hash(password);
    const result = await registerUser(email, passwordHash, wrapped);
    if (!result.ok) {
      if (result.reason === 'closed') {
        throw new HttpError(403, 'registration is closed on this instance');
      }
      throw new HttpError(409, 'email already registered');
    }

    const user = result.user;
    const sessionId = await createSession(user.id);
    setSessionCookie(reply, sessionId);
    await audit(user.id, 'user.register', { email: user.email, role: user.role });
    return { user: publicUser(user) };
  });

  app.post('/auth/login', async (req, reply) => {
    const { email, password } = loginSchema.parse(req.body);
    const limited = await checkRateLimit(`login:${email}`, 10, 60_000);
    if (limited) throw new HttpError(429, 'too many login attempts, try again shortly', 'rate_limited');

    const rows = await sql<UserRow[]>`SELECT * FROM users WHERE email = ${email}`;
    const user = rows[0];
    // Always run a verify (against a dummy hash for unknown emails) to keep
    // timing roughly constant.
    const ok = await verify(user?.password_hash ?? DUMMY_PASSWORD_HASH, password).catch(() => false);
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
