/** Sign-in, the first-run owner account, sessions, API keys and per-user settings. */
import { Hono } from 'hono';
import type { AppEnv } from '../lib/env';
import { audit, clientIp, exec, insert, many, now, one, rateLimit, type DB } from '../lib/db';
import {
  createUser,
  endSession,
  issueApiKey,
  loginThrottle,
  recordAudit,
  requireAuth,
  requireRole,
  resolveIdentity,
  startSession,
  userCount,
  verifyLogin,
} from '../lib/auth';

export const authRoutes = new Hono<AppEnv>();
/** routes that need a signed-in user */
export const accountRoutes = new Hono<AppEnv>();

const settingsFor = async (db: DB, userId: number) => {
  const row = await one<{ theme_json: string; lang: string; density: string; sidebar: string; widgets: string }>(
    db,
    'SELECT theme_json, lang, density, sidebar, widgets FROM user_settings WHERE user_id = ?',
    userId,
  );
  if (!row) {
    return { theme: { preset: 'midnight', accent: '#22d3ee' }, lang: 'fa', density: 'comfortable', sidebar: 'right', widgets: ['stats', 'recent', 'health'] };
  }
  let theme: unknown = {};
  try {
    theme = JSON.parse(row.theme_json);
  } catch {
    theme = {};
  }
  let widgets: string[] = [];
  try {
    widgets = JSON.parse(row.widgets);
  } catch {
    widgets = [];
  }
  return { theme, lang: row.lang, density: row.density, sidebar: row.sidebar, widgets };
};

authRoutes.get('/status', async (c) => {
  const count = await userCount(c.env.DB);
  return c.json({
    needsSetup: count === 0,
    users: count,
    version: c.env.VERSION ?? '1.0.0',
    environment: c.env.ENVIRONMENT ?? 'production',
    ai: Boolean(c.env.AI),
    storage: { kv: Boolean(c.env.CACHE), r2: Boolean(c.env.FILES) },
    time: now(),
  });
});

authRoutes.post('/setup', async (c) => {
  const db = c.env.DB;
  if ((await userCount(db)) > 0) return c.json({ error: 'this studio already has an owner', code: 'already_setup' }, 409);
  const limit = await rateLimit(db, `setup:${clientIp(c) ?? 'unknown'}`, 5, 3600);
  if (!limit.allowed) return c.json({ error: 'too many attempts', retryAfter: limit.resetIn }, 429);
  const body = await c.req.json().catch(() => ({}));
  const created = await createUser(db, { email: body.email, password: body.password, name: body.name, role: 'owner' });
  if (!created.ok) return c.json({ error: created.error }, 400);
  const session = await startSession(c, db, created.user.id);
  await audit(db, created.user.id, 'auth.setup', created.user.email, {}, clientIp(c));
  return c.json({ user: created.user, csrf: session.csrf }, 201);
});

authRoutes.post('/login', async (c) => {
  const db = c.env.DB;
  const body = await c.req.json().catch(() => ({}));
  const email = String(body.email ?? '');
  const throttle = await loginThrottle(c, db, email || 'unknown');
  if (!throttle.allowed) {
    await audit(db, null, 'auth.login.throttled', email, {}, clientIp(c));
    return c.json({ error: 'too many attempts — try again later', retryAfter: throttle.retryAfter }, 429);
  }
  const result = await verifyLogin(db, email, String(body.password ?? ''));
  if (!result.ok) {
    await audit(db, null, 'auth.login.failed', email, {}, clientIp(c));
    return c.json({ error: result.error }, 401);
  }
  const user = {
    id: Number(result.row.id),
    email: String(result.row.email),
    name: String(result.row.name),
    role: String(result.row.role),
    created_at: Number(result.row.created_at),
    last_login_at: now(),
  };
  const session = await startSession(c, db, user.id);
  await audit(db, user.id, 'auth.login', user.email, {}, clientIp(c));
  return c.json({ user, csrf: session.csrf, settings: await settingsFor(db, user.id) });
});

authRoutes.get('/me', async (c) => {
  const identity = await resolveIdentity(c, c.env.DB);
  if (!identity) return c.json({ error: 'authentication required', code: 'unauthenticated' }, 401);
  return c.json({
    user: identity.user,
    csrf: identity.session?.csrf ?? null,
    authKind: identity.kind,
    settings: await settingsFor(c.env.DB, identity.user.id),
  });
});

accountRoutes.use('*', requireAuth());

accountRoutes.post('/logout', async (c) => {
  await endSession(c, c.env.DB);
  return c.json({ ok: true });
});

accountRoutes.patch('/me', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = typeof body.name === 'string' ? body.name.trim() : null;
  if (name) await exec(db, 'UPDATE users SET name = ? WHERE id = ?', name.slice(0, 80), user.id);
  if (typeof body.password === 'string' && body.password) {
    if (body.password.length < 10) return c.json({ error: 'password must be at least 10 characters' }, 400);
    const { hashPassword } = await import('../lib/crypto');
    await exec(db, 'UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(body.password), user.id);
    // every other session for this user is no longer trusted
    await exec(db, 'DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, c.get('session')?.id ?? 0);
    await recordAudit(c, db, 'user.password', String(user.id));
  }
  const row = await one(db, 'SELECT id, email, name, role, created_at, last_login_at FROM users WHERE id = ?', user.id);
  return c.json({ user: row });
});

accountRoutes.put('/settings', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const theme = typeof body.theme === 'object' && body.theme ? body.theme : {};
  const lang = body.lang === 'en' || body.lang === 'fa' ? body.lang : 'fa';
  const density = ['comfortable', 'compact'].includes(String(body.density)) ? body.density : 'comfortable';
  const sidebar = ['right', 'left'].includes(String(body.sidebar)) ? body.sidebar : 'right';
  const widgets = Array.isArray(body.widgets) ? body.widgets.filter((entry: unknown) => typeof entry === 'string').slice(0, 24) : [];
  await exec(
    db,
    `INSERT INTO user_settings (user_id, theme_json, lang, density, sidebar, widgets, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET theme_json = excluded.theme_json, lang = excluded.lang, density = excluded.density,
       sidebar = excluded.sidebar, widgets = excluded.widgets, updated_at = excluded.updated_at`,
    user.id,
    JSON.stringify(theme),
    lang,
    density,
    sidebar,
    JSON.stringify(widgets),
    now(),
  );
  return c.json({ ok: true, settings: await settingsFor(db, user.id) });
});

accountRoutes.get('/sessions', async (c) => {
  const user = c.get('user');
  const rows = await many(
    c.env.DB,
    'SELECT id, user_agent, ip, created_at, expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 50',
    user.id,
  );
  return c.json({ sessions: rows, current: c.get('session')?.id ?? null });
});

accountRoutes.delete('/sessions/:id', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  await exec(c.env.DB, 'DELETE FROM sessions WHERE id = ? AND user_id = ?', id, user.id);
  return c.json({ ok: true });
});

accountRoutes.get('/api-keys', async (c) => {
  const user = c.get('user');
  const rows = await many(c.env.DB, 'SELECT id, name, prefix, scopes, created_at, last_used_at, revoked FROM api_keys WHERE user_id = ? ORDER BY id DESC', user.id);
  return c.json({ keys: rows });
});

accountRoutes.post('/api-keys', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim() || 'api key';
  const scopes = Array.isArray(body.scopes) ? body.scopes.join(',') : 'read,write';
  const created = await issueApiKey(c.env.DB, user.id, name, scopes);
  await recordAudit(c, c.env.DB, 'api_key.create', String(created.id), { name });
  // the secret is shown exactly once
  return c.json({ id: created.id, key: created.key, prefix: created.prefix, scopes }, 201);
});

accountRoutes.delete('/api-keys/:id', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  await exec(c.env.DB, 'UPDATE api_keys SET revoked = 1 WHERE id = ? AND user_id = ?', id, user.id);
  await recordAudit(c, c.env.DB, 'api_key.revoke', String(id));
  return c.json({ ok: true });
});

accountRoutes.get('/users', requireRole('owner', 'admin'), async (c) => {
  const rows = await many(c.env.DB, 'SELECT id, email, name, role, disabled, created_at, last_login_at FROM users ORDER BY id');
  return c.json({ users: rows });
});

accountRoutes.post('/users', requireRole('owner', 'admin'), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const role = ['owner', 'admin', 'member'].includes(String(body.role)) ? (body.role as 'owner' | 'admin' | 'member') : 'member';
  const created = await createUser(c.env.DB, { email: body.email, password: body.password, name: body.name, role });
  if (!created.ok) return c.json({ error: created.error }, 400);
  await recordAudit(c, c.env.DB, 'user.create', created.user.email, { role });
  return c.json({ user: created.user }, 201);
});

accountRoutes.patch('/users/:id', requireRole('owner'), async (c) => {
  const id = Number(c.req.param('id'));
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.role === 'string' && ['owner', 'admin', 'member'].includes(body.role)) {
    await exec(c.env.DB, 'UPDATE users SET role = ? WHERE id = ?', body.role, id);
  }
  if (typeof body.disabled === 'boolean') {
    await exec(c.env.DB, 'UPDATE users SET disabled = ? WHERE id = ?', body.disabled ? 1 : 0, id);
  }
  await recordAudit(c, c.env.DB, 'user.update', String(id), body);
  return c.json({ ok: true });
});
