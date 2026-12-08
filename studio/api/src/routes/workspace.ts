/** Projects, configurations with version history, connection profiles and backups. */
import { Hono } from 'hono';
import type { AppEnv } from '../lib/env';
import { exec, insert, many, now, one, pruneBackups } from '../lib/db';
import { requireAuth, recordAudit } from '../lib/auth';
import { formatById } from '../lib/formats';
import { validateDocument } from '../lib/validate';
import { findSecrets, redactText } from '../lib/redact';

export const workspaceRoutes = new Hono<AppEnv>();
workspaceRoutes.use('*', requireAuth());

const slugify = (text: string): string =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'project';

/* ------------------------------------------------------------------ projects */

workspaceRoutes.get('/projects', async (c) => {
  const user = c.get('user');
  const includeArchived = c.req.query('archived') === '1';
  const rows = await many(
    c.env.DB,
    `SELECT p.*, (SELECT COUNT(*) FROM configurations c WHERE c.project_id = p.id) AS configurations
       FROM projects p WHERE p.owner_id = ? ${includeArchived ? '' : 'AND p.archived = 0'} ORDER BY p.updated_at DESC`,
    user.id,
  );
  return c.json({ projects: rows });
});

workspaceRoutes.post('/projects', async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim();
  if (!name) return c.json({ error: 'name is required' }, 400);
  const format = String(body.format ?? 'json');
  if (!formatById(format)) return c.json({ error: 'unknown format' }, 400);
  let slug = slugify(name);
  const taken = await one(c.env.DB, 'SELECT id FROM projects WHERE slug = ?', slug);
  if (taken) slug = `${slug}-${Math.random().toString(36).slice(2, 5)}`;
  const id = await insert(
    c.env.DB,
    'INSERT INTO projects (owner_id, name, slug, description, format, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    user.id,
    name.slice(0, 120),
    slug,
    String(body.description ?? '').slice(0, 500),
    format,
    now(),
    now(),
  );
  await recordAudit(c, c.env.DB, 'project.create', String(id), { name });
  return c.json({ project: await one(c.env.DB, 'SELECT * FROM projects WHERE id = ?', id) }, 201);
});

workspaceRoutes.patch('/projects/:id', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const owned = await one(c.env.DB, 'SELECT id FROM projects WHERE id = ? AND owner_id = ?', id, user.id);
  if (!owned) return c.json({ error: 'project not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.name === 'string' && body.name.trim()) await exec(c.env.DB, 'UPDATE projects SET name = ? WHERE id = ?', body.name.trim().slice(0, 120), id);
  if (typeof body.description === 'string') await exec(c.env.DB, 'UPDATE projects SET description = ? WHERE id = ?', body.description.slice(0, 500), id);
  if (typeof body.archived === 'boolean') await exec(c.env.DB, 'UPDATE projects SET archived = ? WHERE id = ?', body.archived ? 1 : 0, id);
  await exec(c.env.DB, 'UPDATE projects SET updated_at = ? WHERE id = ?', now(), id);
  return c.json({ project: await one(c.env.DB, 'SELECT * FROM projects WHERE id = ?', id) });
});

workspaceRoutes.delete('/projects/:id', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  await exec(c.env.DB, 'DELETE FROM projects WHERE id = ? AND owner_id = ?', id, user.id);
  await recordAudit(c, c.env.DB, 'project.delete', String(id));
  return c.json({ ok: true });
});

workspaceRoutes.get('/projects/:id/files', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const owned = await one(c.env.DB, 'SELECT id FROM projects WHERE id = ? AND owner_id = ?', id, user.id);
  if (!owned) return c.json({ error: 'project not found' }, 404);
  return c.json({ files: await many(c.env.DB, 'SELECT * FROM project_files WHERE project_id = ? ORDER BY path', id) });
});

workspaceRoutes.put('/projects/:id/files', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const owned = await one(db, 'SELECT id FROM projects WHERE id = ? AND owner_id = ?', id, user.id);
  if (!owned) return c.json({ error: 'project not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const path = String(body.path ?? '').trim();
  const format = String(body.format ?? 'json');
  if (!path) return c.json({ error: 'path is required' }, 400);
  if (!formatById(format)) return c.json({ error: 'unknown format' }, 400);
  await exec(
    db,
    `INSERT INTO project_files (project_id, path, format, content, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, path) DO UPDATE SET format = excluded.format, content = excluded.content, updated_at = excluded.updated_at`,
    id,
    path.slice(0, 200),
    format,
    String(body.content ?? ''),
    now(),
  );
  await exec(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now(), id);
  return c.json({ ok: true, files: await many(db, 'SELECT * FROM project_files WHERE project_id = ? ORDER BY path', id) });
});

workspaceRoutes.delete('/projects/:id/files', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const path = c.req.query('path') ?? '';
  await exec(c.env.DB, 'DELETE FROM project_files WHERE project_id = ? AND path = ? AND project_id IN (SELECT id FROM projects WHERE owner_id = ?)', id, path, user.id);
  return c.json({ ok: true });
});

/* ------------------------------------------------------------------ configurations */

workspaceRoutes.get('/configurations', async (c) => {
  const user = c.get('user');
  const format = c.req.query('format');
  const search = c.req.query('q');
  const project = c.req.query('project');
  const where = ['user_id = ?'];
  const params: unknown[] = [user.id];
  if (format) {
    where.push('format = ?');
    params.push(format);
  }
  if (search) {
    where.push('name LIKE ?');
    params.push(`%${search}%`);
  }
  if (project) {
    where.push('project_id = ?');
    params.push(Number(project));
  }
  const rows = await many(
    c.env.DB,
    `SELECT id, project_id, name, format, source, is_public, created_at, updated_at, LENGTH(body) AS size,
            (SELECT COUNT(*) FROM config_versions v WHERE v.configuration_id = configurations.id) AS versions
       FROM configurations WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 300`,
    ...params,
  );
  return c.json({ configurations: rows });
});

workspaceRoutes.post('/configurations', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim() || 'untitled';
  const format = String(body.format ?? 'json');
  if (!formatById(format)) return c.json({ error: 'unknown format' }, 400);
  const text = String(body.body ?? '');
  if (text.length > 1_000_000) return c.json({ error: 'configuration is too large (1 MB limit)' }, 413);
  const id = await insert(
    db,
    'INSERT INTO configurations (project_id, user_id, name, format, body, schema_json, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    body.projectId ?? null,
    user.id,
    name.slice(0, 160),
    format,
    text,
    body.schema ? JSON.stringify(body.schema) : null,
    ['editor', 'builder', 'generator', 'template', 'import'].includes(String(body.source)) ? body.source : 'editor',
    now(),
    now(),
  );
  await insert(db, 'INSERT INTO config_versions (configuration_id, version, body, message, author_id, created_at) VALUES (?, 1, ?, ?, ?, ?)', id, text, String(body.message ?? 'created'), user.id, now());
  await recordAudit(c, db, 'configuration.create', String(id), { name, format });
  return c.json({ configuration: await one(db, 'SELECT * FROM configurations WHERE id = ?', id) }, 201);
});

const ownedConfiguration = async (c: Parameters<typeof recordAudit>[0], id: number) => {
  const user = c.get('user');
  return one<Record<string, unknown>>(c.env.DB, 'SELECT * FROM configurations WHERE id = ? AND user_id = ?', id, user.id);
};

workspaceRoutes.get('/configurations/:id', async (c) => {
  const row = await ownedConfiguration(c, Number(c.req.param('id')));
  if (!row) return c.json({ error: 'configuration not found' }, 404);
  const versions = await many(c.env.DB, 'SELECT id, version, message, created_at, LENGTH(body) AS size FROM config_versions WHERE configuration_id = ? ORDER BY version DESC', row.id);
  return c.json({ configuration: { ...row, schema: row.schema_json ? JSON.parse(String(row.schema_json)) : null }, versions });
});

workspaceRoutes.put('/configurations/:id', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const row = await ownedConfiguration(c, id);
  if (!row) return c.json({ error: 'configuration not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const text = typeof body.body === 'string' ? body.body : String(row.body);
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 160) : String(row.name);
  const format = typeof body.format === 'string' && formatById(body.format) ? body.format : String(row.format);
  const changed = text !== String(row.body) || name !== String(row.name) || format !== String(row.format);

  await exec(db, 'UPDATE configurations SET name = ?, format = ?, body = ?, updated_at = ? WHERE id = ?', name, format, text, now(), id);
  if (body.schema !== undefined) {
    await exec(db, 'UPDATE configurations SET schema_json = ? WHERE id = ?', body.schema ? JSON.stringify(body.schema) : null, id);
  }

  let version: number | null = null;
  if (changed) {
    const last = await one<{ version: number }>(db, 'SELECT MAX(version) AS version FROM config_versions WHERE configuration_id = ?', id);
    version = Number(last?.version ?? 0) + 1;
    await insert(db, 'INSERT INTO config_versions (configuration_id, version, body, message, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, version, text, String(body.message ?? 'edited').slice(0, 200), user.id, now());
    if (body.validate) {
      const report = validateDocument(format, text);
      await insert(db, 'INSERT INTO validation_results (configuration_id, format, ok, issues_json, created_at) VALUES (?, ?, ?, ?, ?)', id, format, report.ok ? 1 : 0, JSON.stringify(report.findings), now());
    }
  }
  await recordAudit(c, db, 'configuration.update', String(id), { version });
  return c.json({ ok: true, version, configuration: await one(db, 'SELECT * FROM configurations WHERE id = ?', id) });
});

workspaceRoutes.delete('/configurations/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const user = c.get('user');
  await exec(c.env.DB, 'DELETE FROM configurations WHERE id = ? AND user_id = ?', id, user.id);
  await recordAudit(c, c.env.DB, 'configuration.delete', String(id));
  return c.json({ ok: true });
});

workspaceRoutes.get('/configurations/:id/versions', async (c) => {
  const row = await ownedConfiguration(c, Number(c.req.param('id')));
  if (!row) return c.json({ error: 'configuration not found' }, 404);
  return c.json({ versions: await many(c.env.DB, 'SELECT * FROM config_versions WHERE configuration_id = ? ORDER BY version DESC', row.id) });
});

workspaceRoutes.post('/configurations/:id/restore/:version', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const row = await ownedConfiguration(c, Number(c.req.param('id')));
  if (!row) return c.json({ error: 'configuration not found' }, 404);
  const version = Number(c.req.param('version'));
  const target = await one<{ body: string }>(db, 'SELECT body FROM config_versions WHERE configuration_id = ? AND version = ?', row.id, version);
  if (!target) return c.json({ error: 'version not found' }, 404);
  const last = await one<{ version: number }>(db, 'SELECT MAX(version) AS version FROM config_versions WHERE configuration_id = ?', row.id);
  const next = Number(last?.version ?? 0) + 1;
  await exec(db, 'UPDATE configurations SET body = ?, updated_at = ? WHERE id = ?', target.body, now(), row.id);
  await insert(db, 'INSERT INTO config_versions (configuration_id, version, body, message, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', row.id, next, target.body, `restored version ${version}`, user.id, now());
  await recordAudit(c, db, 'configuration.restore', String(row.id), { from: version, to: next });
  return c.json({ ok: true, version: next, body: target.body });
});

workspaceRoutes.post('/configurations/:id/validate', async (c) => {
  const db = c.env.DB;
  const row = await ownedConfiguration(c, Number(c.req.param('id')));
  if (!row) return c.json({ error: 'configuration not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const text = typeof body.body === 'string' ? body.body : String(row.body);
  const report = validateDocument(String(row.format), text);
  await insert(db, 'INSERT INTO validation_results (configuration_id, format, ok, issues_json, created_at) VALUES (?, ?, ?, ?, ?)', row.id, String(row.format), report.ok ? 1 : 0, JSON.stringify(report.findings), now());
  return c.json(report);
});

/* ------------------------------------------------------------------ connection profiles */

const KINDS = ['wireguard', 'openvpn', 'ssh', 'socks5', 'http-proxy', 'tls', 'dns', 'reverse-proxy'];

workspaceRoutes.get('/profiles', async (c) => {
  const user = c.get('user');
  const rows = await many(c.env.DB, 'SELECT * FROM network_profiles WHERE user_id = ? ORDER BY updated_at DESC', user.id);
  return c.json({
    profiles: rows.map((row) => {
      const { text, redactions } = redactText(String(row.body));
      return { ...row, body: text.slice(0, 2000), redactions, secretCount: findSecrets(String(row.body)).length };
    }),
  });
});

workspaceRoutes.post('/profiles', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim();
  const kind = String(body.kind ?? '');
  if (!name) return c.json({ error: 'name is required' }, 400);
  if (!KINDS.includes(kind)) return c.json({ error: `kind must be one of: ${KINDS.join(', ')}` }, 400);
  const text = String(body.body ?? '');
  if (text.length > 200_000) return c.json({ error: 'profile is too large' }, 413);
  const id = await insert(
    db,
    'INSERT INTO network_profiles (user_id, name, kind, category, body, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    user.id,
    name.slice(0, 120),
    kind,
    String(body.category ?? 'general').slice(0, 40),
    text,
    JSON.stringify(body.meta ?? {}),
    now(),
    now(),
  );
  await insert(db, 'INSERT INTO network_profile_versions (profile_id, version, body, created_at) VALUES (?, 1, ?, ?)', id, text, now());
  await recordAudit(c, db, 'profile.create', String(id), { kind });
  return c.json({ id, secrets: findSecrets(text).length }, 201);
});

workspaceRoutes.get('/profiles/:id', async (c) => {
  const user = c.get('user');
  const row = await one<Record<string, unknown>>(c.env.DB, 'SELECT * FROM network_profiles WHERE id = ? AND user_id = ?', Number(c.req.param('id')), user.id);
  if (!row) return c.json({ error: 'profile not found' }, 404);
  const raw = c.req.query('raw') === '1';
  const body = raw ? String(row.body) : redactText(String(row.body)).text;
  const versions = await many(c.env.DB, 'SELECT id, version, created_at FROM network_profile_versions WHERE profile_id = ? ORDER BY version DESC', row.id);
  return c.json({ profile: { ...row, body }, redacted: !raw, secrets: findSecrets(String(row.body)).length, versions });
});

workspaceRoutes.put('/profiles/:id', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const row = await one<Record<string, unknown>>(db, 'SELECT * FROM network_profiles WHERE id = ? AND user_id = ?', id, user.id);
  if (!row) return c.json({ error: 'profile not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const text = typeof body.body === 'string' ? body.body : String(row.body);
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : String(row.name);
  await exec(db, 'UPDATE network_profiles SET name = ?, body = ?, updated_at = ? WHERE id = ?', name, text, now(), id);
  if (text !== String(row.body)) {
    const last = await one<{ version: number }>(db, 'SELECT MAX(version) AS version FROM network_profile_versions WHERE profile_id = ?', id);
    await insert(db, 'INSERT INTO network_profile_versions (profile_id, version, body, created_at) VALUES (?, ?, ?, ?)', id, Number(last?.version ?? 0) + 1, text, now());
  }
  return c.json({ ok: true });
});

workspaceRoutes.delete('/profiles/:id', async (c) => {
  const user = c.get('user');
  await exec(c.env.DB, 'DELETE FROM network_profiles WHERE id = ? AND user_id = ?', Number(c.req.param('id')), user.id);
  return c.json({ ok: true });
});

/* ------------------------------------------------------------------ backups */

workspaceRoutes.get('/backups', async (c) => {
  const user = c.get('user');
  const rows = await many(c.env.DB, 'SELECT id, kind, size, created_at FROM backups WHERE user_id = ? ORDER BY id DESC LIMIT 100', user.id);
  return c.json({ backups: rows });
});

workspaceRoutes.post('/backups', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const kind = ['full', 'configurations', 'profiles'].includes(String(body.kind)) ? String(body.kind) : 'full';
  const payload: Record<string, unknown> = { kind, created: now(), version: 1 };
  if (kind === 'full' || kind === 'configurations') {
    payload.configurations = await many(db, 'SELECT name, format, body, source, updated_at FROM configurations WHERE user_id = ?', user.id);
    payload.projects = await many(db, 'SELECT name, slug, description, format FROM projects WHERE owner_id = ?', user.id);
  }
  if (kind === 'full' || kind === 'profiles') {
    payload.profiles = await many(db, 'SELECT name, kind, category, body, meta_json FROM network_profiles WHERE user_id = ?', user.id);
  }
  payload.automations = await many(db, 'SELECT name, trigger, cron, actions_json, enabled FROM automations WHERE user_id = ?', user.id);
  const text = JSON.stringify(payload);
  const id = await insert(db, 'INSERT INTO backups (user_id, kind, payload, size, created_at) VALUES (?, ?, ?, ?, ?)', user.id, kind, text, text.length, now());
  await pruneBackups(db, 20);
  await recordAudit(c, db, 'backup.create', String(id), { kind, size: text.length });
  return c.json({ id, kind, size: text.length }, 201);
});

workspaceRoutes.get('/backups/:id', async (c) => {
  const user = c.get('user');
  const row = await one<{ payload: string }>(c.env.DB, 'SELECT payload FROM backups WHERE id = ? AND user_id = ?', Number(c.req.param('id')), user.id);
  if (!row) return c.json({ error: 'backup not found' }, 404);
  return c.json({ payload: JSON.parse(row.payload) });
});

workspaceRoutes.post('/backups/:id/restore', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const row = await one<{ payload: string }>(db, 'SELECT payload FROM backups WHERE id = ? AND user_id = ?', Number(c.req.param('id')), user.id);
  if (!row) return c.json({ error: 'backup not found' }, 404);
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  let restored = 0;
  for (const entry of (payload.configurations as Record<string, unknown>[] | undefined) ?? []) {
    const id = await insert(
      db,
      'INSERT INTO configurations (user_id, name, format, body, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      user.id,
      `${String(entry.name)} (restored)`.slice(0, 160),
      String(entry.format ?? 'json'),
      String(entry.body ?? ''),
      'import',
      now(),
      now(),
    );
    await insert(db, 'INSERT INTO config_versions (configuration_id, version, body, message, author_id, created_at) VALUES (?, 1, ?, ?, ?, ?)', id, String(entry.body ?? ''), 'restored from backup', user.id, now());
    restored++;
  }
  await recordAudit(c, db, 'backup.restore', String(c.req.param('id')), { restored });
  return c.json({ ok: true, restored });
});
