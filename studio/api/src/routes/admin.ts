/** Administration: audit trail, health, settings, plugins, retention and a full export. */
import { Hono } from 'hono';
import type { AppEnv } from '../lib/env';
import { requireAuth, requireRole, recordAudit } from '../lib/auth';
import { exec, many, now, one, prune, pruneBackups, setSetting, setting } from '../lib/db';
import { PLUGINS } from '../lib/seed';

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use('*', requireAuth());

adminRoutes.get('/overview', requireRole('owner', 'admin'), async (c) => {
  const db = c.env.DB;
  const tables = ['users', 'sessions', 'configurations', 'config_versions', 'validation_results', 'projects', 'templates', 'network_profiles', 'automations', 'automation_runs', 'deployments', 'backups', 'audit_logs', 'cloudflare_accounts', 'plugins', 'api_keys'];
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const row = await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = Number(row?.n ?? 0);
  }
  const sizes = await one<{ size: number }>(db, 'SELECT COALESCE(SUM(size), 0) AS size FROM backups');
  const lastAudit = await many(db, 'SELECT id, action, target, created_at FROM audit_logs ORDER BY id DESC LIMIT 10');
  const topActions = await many(db, 'SELECT action, COUNT(*) AS n FROM audit_logs GROUP BY action ORDER BY n DESC LIMIT 10');
  return c.json({ counts, backupBytes: sizes?.size ?? 0, lastAudit, topActions });
});

adminRoutes.get('/audit', requireRole('owner', 'admin'), async (c) => {
  const limit = Math.min(Number(c.req.query('limit') ?? 100), 500);
  const action = c.req.query('action');
  const rows = action
    ? await many(c.env.DB, 'SELECT a.*, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.action LIKE ? ORDER BY a.id DESC LIMIT ?', `%${action}%`, limit)
    : await many(c.env.DB, 'SELECT a.*, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?', limit);
  return c.json({ entries: rows.map((row) => ({ ...row, meta: (() => { try { return JSON.parse(String(row.meta_json)); } catch { return {}; } })() })) });
});

adminRoutes.get('/health', async (c) => {
  const started = Date.now();
  let dbOk = true;
  let dbError: string | null = null;
  try {
    await one(c.env.DB, 'SELECT 1 AS ok');
  } catch (error) {
    dbOk = false;
    dbError = (error as Error).message;
  }
  const dbMs = Date.now() - started;

  let kvOk: boolean | null = null;
  if (c.env.CACHE) {
    try {
      await c.env.CACHE.put('health:ping', String(Date.now()), { expirationTtl: 60 });
      kvOk = Boolean(await c.env.CACHE.get('health:ping'));
    } catch {
      kvOk = false;
    }
  }

  let r2Ok: boolean | null = null;
  if (c.env.FILES) {
    try {
      await c.env.FILES.head('health/ping');
      r2Ok = true;
    } catch {
      r2Ok = false;
    }
  }

  const migrations = await one<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").catch(() => null);

  return c.json({
    ok: dbOk && kvOk !== false && r2Ok !== false,
    check: 'db',
    db: { ok: dbOk, ms: dbMs, error: dbError, tables: Number(migrations?.n ?? 0) },
    kv: c.env.CACHE ? { ok: kvOk } : { configured: false },
    r2: c.env.FILES ? { ok: r2Ok } : { configured: false },
    ai: Boolean(c.env.AI),
    keySource: c.env.STUDIO_KEY ? 'worker-secret' : 'database',
    version: c.env.VERSION ?? '1.0.0',
    environment: c.env.ENVIRONMENT ?? 'production',
    time: now(),
  });
});

adminRoutes.get('/settings', requireRole('owner', 'admin'), async (c) => {
  const rows = await many<{ key: string; value: string }>(c.env.DB, 'SELECT key, value FROM settings ORDER BY key');
  return c.json({ settings: Object.fromEntries(rows.filter((row) => row.key !== 'studio.key').map((row) => [row.key, row.value])) });
});

const SETTING_KEYS = new Set(['site.name', 'registration.open', 'retention.runs', 'retention.backups', 'retention.auditDays', 'webhooks.enabled', 'ai.enabled']);

adminRoutes.put('/settings', requireRole('owner', 'admin'), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const entries = Object.entries(body.settings ?? {}).filter(([key]) => SETTING_KEYS.has(key));
  if (!entries.length) return c.json({ error: `nothing to write; allowed keys: ${[...SETTING_KEYS].join(', ')}` }, 400);
  for (const [key, value] of entries) await setSetting(c.env.DB, key, String(value).slice(0, 500));
  await recordAudit(c, c.env.DB, 'settings.update', '', Object.fromEntries(entries));
  return c.json({ ok: true, written: entries.map(([key]) => key) });
});

adminRoutes.get('/plugins', async (c) => {
  const rows = await many(c.env.DB, 'SELECT * FROM plugins ORDER BY slug');
  return c.json({ plugins: rows.map((row) => ({ ...row, manifest: (() => { try { return JSON.parse(String(row.manifest_json)); } catch { return {}; } })() })) });
});

adminRoutes.post('/plugins/:slug/toggle', requireRole('owner', 'admin'), async (c) => {
  const slug = c.req.param('slug');
  const body = await c.req.json().catch(() => ({}));
  const row = await one<{ id: number }>(c.env.DB, 'SELECT id FROM plugins WHERE slug = ?', slug);
  if (!row) return c.json({ error: 'plugin not found' }, 404);
  await exec(c.env.DB, 'UPDATE plugins SET enabled = ? WHERE id = ?', body.enabled === false ? 0 : 1, row.id);
  await recordAudit(c, c.env.DB, 'plugin.toggle', slug, { enabled: body.enabled !== false });
  return c.json({ ok: true });
});

adminRoutes.post('/plugins', requireRole('owner', 'admin'), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const slug = String(body.slug ?? '').trim().toLowerCase();
  const kind = String(body.kind ?? 'validator');
  if (!/^[a-z0-9][a-z0-9-]{2,48}$/.test(slug)) return c.json({ error: 'slug must be 3-48 characters of a-z, 0-9 and -' }, 400);
  if (!['validator', 'generator', 'template', 'widget'].includes(kind)) return c.json({ error: 'kind must be validator, generator, template or widget' }, 400);
  const manifest = {
    slug,
    name: String(body.name ?? slug).slice(0, 80),
    version: String(body.version ?? '0.1.0').slice(0, 20),
    kind,
    description: String(body.description ?? '').slice(0, 400),
    capabilities: Array.isArray(body.capabilities) ? body.capabilities.filter((entry: unknown) => typeof entry === 'string').slice(0, 12) : [],
    // plugins are declarative: they extend the format registry with rules, they do not run arbitrary code
    rules: Array.isArray(body.rules) ? body.rules.slice(0, 40) : [],
  };
  await exec(
    c.env.DB,
    `INSERT INTO plugins (slug, name, version, kind, manifest_json, enabled, built_in, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?)
     ON CONFLICT(slug) DO UPDATE SET name = excluded.name, version = excluded.version, kind = excluded.kind, manifest_json = excluded.manifest_json`,
    slug,
    manifest.name,
    manifest.version,
    kind,
    JSON.stringify(manifest),
    now(),
  );
  await recordAudit(c, c.env.DB, 'plugin.register', slug, { kind });
  return c.json({ plugin: manifest }, 201);
});

adminRoutes.post('/maintenance/cleanup', requireRole('owner', 'admin'), async (c) => {
  const keepRuns = Number((await setting(c.env.DB, 'retention.runs')) ?? 200);
  const keepBackups = Number((await setting(c.env.DB, 'retention.backups')) ?? 20);
  const pruned = await prune(c.env.DB, Number.isFinite(keepRuns) ? keepRuns : 200);
  const backups = await pruneBackups(c.env.DB, Number.isFinite(keepBackups) ? keepBackups : 20);
  await recordAudit(c, c.env.DB, 'maintenance.cleanup', '', { ...pruned, backups });
  return c.json({ ...pruned, backups });
});

adminRoutes.get('/rate-limits', requireRole('owner', 'admin'), async (c) => {
  return c.json({ windows: await many(c.env.DB, 'SELECT key, count, window_start FROM rate_limits ORDER BY window_start DESC LIMIT 200') });
});

adminRoutes.delete('/rate-limits/:key', requireRole('owner', 'admin'), async (c) => {
  await exec(c.env.DB, 'DELETE FROM rate_limits WHERE key = ?', c.req.param('key'));
  return c.json({ ok: true });
});

/** Everything this user owns, as one JSON file. Secrets are excluded by design. */
adminRoutes.get('/export', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const payload = {
    exportedAt: new Date().toISOString(),
    version: 1,
    user: { email: user.email, name: user.name, role: user.role },
    configurations: await many(db, 'SELECT name, format, body, source, schema_json, created_at, updated_at FROM configurations WHERE user_id = ?', user.id),
    versions: await many(db, 'SELECT v.configuration_id, v.version, v.message, v.created_at FROM config_versions v JOIN configurations c ON c.id = v.configuration_id WHERE c.user_id = ?', user.id),
    projects: await many(db, 'SELECT name, slug, description, format FROM projects WHERE owner_id = ?', user.id),
    profiles: await many(db, 'SELECT name, kind, category, body FROM network_profiles WHERE user_id = ?', user.id),
    automations: await many(db, 'SELECT name, trigger, cron, actions_json, enabled FROM automations WHERE user_id = ?', user.id),
    accountHints: await many(db, 'SELECT name, account_id, token_hint FROM cloudflare_accounts WHERE user_id = ?', user.id),
  };
  await recordAudit(c, db, 'export.full', String(user.id));
  return c.json(payload, 200, { 'content-disposition': `attachment; filename="amin-config-studio-${new Date().toISOString().slice(0, 10)}.json"` });
});

export const BUILTIN_PLUGINS = PLUGINS;
