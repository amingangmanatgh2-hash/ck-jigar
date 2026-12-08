/**
 * Authentication: password sessions with CSRF tokens, plus scoped API keys for automation.
 *
 * Nothing about a token is ever stored in the clear — the cookie holds a random value and D1 holds its SHA-256.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { audit, clientIp, exec, insert, now, one, rateLimit, type DB } from './db';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './crypto';
import type { AppEnv } from './env';

export type Role = 'owner' | 'admin' | 'member';
export type User = { id: number; email: string; name: string; role: Role; created_at: number; last_login_at: number | null };
export type Session = { id: number; user_id: number; csrf: string; expires_at: number };

export const SESSION_COOKIE = 'acs_session';
export const SESSION_TTL_MS = 7 * 86_400_000;

export type Variables = {
  user: User;
  session: Session | null;
  csrf: string | null;
  authKind: 'session' | 'api-key' | 'none';
  requestId: string;
};

const publicUser = (row: Record<string, unknown>): User => ({
  id: Number(row.id),
  email: String(row.email),
  name: String(row.name),
  role: String(row.role) as Role,
  created_at: Number(row.created_at),
  last_login_at: row.last_login_at === null || row.last_login_at === undefined ? null : Number(row.last_login_at),
});

export async function userCount(db: DB): Promise<number> {
  const row = await one<{ count: number }>(db, 'SELECT COUNT(*) AS count FROM users');
  return Number(row?.count ?? 0);
}

export async function createUser(db: DB, input: { email: string; password: string; name: string; role?: Role }): Promise<{ ok: true; user: User } | { ok: false; error: string }> {
  const email = String(input.email ?? '').trim().toLowerCase();
  const name = String(input.name ?? '').trim();
  const password = String(input.password ?? '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'a valid email address is required' };
  if (name.length < 2) return { ok: false, error: 'name is too short' };
  if (password.length < 10) return { ok: false, error: 'password must be at least 10 characters' };
  const existing = await one<{ id: number }>(db, 'SELECT id FROM users WHERE email = ?', email);
  if (existing) return { ok: false, error: 'that email is already registered' };
  const role: Role = input.role ?? ((await userCount(db)) === 0 ? 'owner' : 'member');
  const hash = await hashPassword(password);
  const id = await insert(db, 'INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)', email, name, hash, role, now());
  const row = await one(db, 'SELECT id, email, name, role, created_at, last_login_at FROM users WHERE id = ?', id);
  if (!row) return { ok: false, error: 'could not create the user' };
  return { ok: true, user: publicUser(row) };
}

export async function verifyLogin(db: DB, email: string, password: string): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; error: string }> {
  const row = await one<Record<string, unknown>>(db, 'SELECT * FROM users WHERE email = ?', String(email ?? '').trim().toLowerCase());
  // always run a hash check so a missing account and a wrong password take the same time
  const stored = String(row?.password_hash ?? 'pbkdf2$120000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  const valid = await verifyPassword(stored, String(password ?? ''));
  if (!row || !valid) return { ok: false, error: 'email or password is incorrect' };
  if (Number(row.disabled) === 1) return { ok: false, error: 'this account is disabled' };
  return { ok: true, row };
}

export async function startSession(c: Context, db: DB, userId: number): Promise<{ token: string; csrf: string; expiresAt: number }> {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expiresAt = now() + SESSION_TTL_MS;
  await insert(
    db,
    'INSERT INTO sessions (user_id, token_hash, csrf, user_agent, ip, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId,
    await sha256Hex(token),
    csrf,
    (c.req.header('user-agent') ?? '').slice(0, 200),
    clientIp(c),
    now(),
    expiresAt,
  );
  await exec(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', now(), userId);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return { token, csrf, expiresAt };
}

export async function endSession(c: Context, db: DB): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await exec(db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256Hex(token));
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

const bearer = (c: Context): string | null => {
  const header = c.req.header('authorization') ?? '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : null;
};

/** Resolve the caller from the session cookie or an API key. Never throws — returns null when unauthenticated. */
export async function resolveIdentity(c: Context, db: DB): Promise<{ user: User; session: Session | null; kind: 'session' | 'api-key' } | null> {
  const key = bearer(c);
  if (key && key.startsWith('azk_')) {
    const hash = await sha256Hex(key);
    const row = await one<Record<string, unknown>>(db,
      `SELECT u.id, u.email, u.name, u.role, u.created_at, u.last_login_at, u.disabled, k.id AS key_id
         FROM api_keys k JOIN users u ON u.id = k.user_id
        WHERE k.key_hash = ? AND k.revoked = 0`, hash);
    if (!row || Number(row.disabled) === 1) return null;
    await exec(db, 'UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), Number(row.key_id));
    return { user: publicUser(row), session: null, kind: 'api-key' };
  }

  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const row = await one<Record<string, unknown>>(db,
    `SELECT s.id AS session_id, s.user_id, s.csrf, s.expires_at, u.id, u.email, u.name, u.role, u.created_at, u.last_login_at, u.disabled
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`, await sha256Hex(token));
  if (!row) return null;
  if (Number(row.expires_at) < now()) {
    await exec(db, 'DELETE FROM sessions WHERE id = ?', Number(row.session_id));
    return null;
  }
  if (Number(row.disabled) === 1) return null;
  return {
    user: publicUser(row),
    session: { id: Number(row.session_id), user_id: Number(row.user_id), csrf: String(row.csrf), expires_at: Number(row.expires_at) },
    kind: 'session',
  };
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Origin check for state-changing requests: a browser must come from an allowed origin. */
export function originAllowed(c: Context, allowed: string[]): boolean {
  const origin = c.req.header('origin');
  if (!origin) return true; // curl, automation, server-to-server
  const url = new URL(c.req.url);
  const sameOrigin = origin === url.origin;
  if (sameOrigin) return true;
  return allowed.includes(origin);
}

export function csrfValid(c: Context, session: Session | null): boolean {
  if (!session) return false;
  const provided = c.req.header('x-csrf-token') ?? '';
  if (!provided) return false;
  if (provided.length !== session.csrf.length) return false;
  let diff = 0;
  for (let index = 0; index < provided.length; index++) diff |= provided.charCodeAt(index) ^ session.csrf.charCodeAt(index);
  return diff === 0;
}

/** Guard used by every route group that needs a signed-in user. */
export function requireAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const db = c.env.DB as DB;
    const identity = await resolveIdentity(c, db);
    if (!identity) {
      return c.json({ error: 'authentication required', code: 'unauthenticated' }, 401);
    }
    if (!SAFE.has(c.req.method) && identity.kind === 'session') {
      const allowed = String(c.env.ALLOWED_ORIGINS ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
      if (!originAllowed(c, allowed)) {
        return c.json({ error: 'origin not allowed', code: 'bad_origin' }, 403);
      }
      if (!csrfValid(c, identity.session)) {
        return c.json({ error: 'missing or invalid CSRF token', code: 'csrf' }, 403);
      }
    }
    c.set('user', identity.user);
    c.set('session', identity.session);
    c.set('csrf', identity.session?.csrf ?? null);
    c.set('authKind', identity.kind);
    await next();
  };
}

export const requireRole = (...roles: Role[]): MiddlewareHandler<AppEnv> => async (c, next) => {
  const user = c.get('user');
  if (!user || !roles.includes(user.role)) return c.json({ error: 'your role cannot do that', code: 'forbidden' }, 403);
  await next();
};

/** API keys: `azk_<prefix>_<secret>`; only the hash is stored. */
export async function issueApiKey(db: DB, userId: number, name: string, scopes = 'read,write'): Promise<{ key: string; id: number; prefix: string }> {
  const prefix = randomToken(6).replace(/[-_]/g, 'x').slice(0, 8);
  const secret = randomToken(24);
  const key = `azk_${prefix}_${secret}`;
  const hash = await sha256Hex(key);
  const id = await insert(db, 'INSERT INTO api_keys (user_id, name, prefix, key_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)', userId, name.slice(0, 80), prefix, hash, scopes, now());
  return { key, id, prefix };
}

export async function loginThrottle(c: Context, db: DB, email: string): Promise<{ allowed: boolean; retryAfter: number }> {
  const ip = clientIp(c) ?? 'unknown';
  const byIp = await rateLimit(db, `login:ip:${ip}`, 20, 900);
  const byEmail = await rateLimit(db, `login:email:${email.toLowerCase()}`, 8, 900);
  if (!byIp.allowed || !byEmail.allowed) return { allowed: false, retryAfter: Math.max(byIp.resetIn, byEmail.resetIn) };
  return { allowed: true, retryAfter: 0 };
}

export async function recordAudit(c: Context, db: DB, action: string, target = '', meta: unknown = {}): Promise<void> {
  const user = c.get('user') as User | undefined;
  await audit(db, user?.id ?? null, action, target, meta, clientIp(c));
}
