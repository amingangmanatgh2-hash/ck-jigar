/** The engine endpoints: formats, generate, parse, validate, convert, diff, format, explain, templates, dashboard. */
import { Hono } from 'hono';
import type { AppEnv } from '../lib/env';
import { FORMATS, formatById, generateFile, defaultsFor, dataFormat, transform, GENERATORS } from '../lib/formats';
import { parseData, serializeData } from '../lib/formats-data';
import { validateDocument } from '../lib/validate';
import { lineDiff, structuralDiff, formatText } from '../lib/diff';
import { redactValue } from '../lib/redact';
import { insert, many, now, one } from '../lib/db';
import { requireAuth } from '../lib/auth';

export const studioRoutes = new Hono<AppEnv>();

const MAX_BODY = 400_000;

const readText = (value: unknown): string => (typeof value === 'string' ? value : '');

studioRoutes.get('/formats', (c) =>
  c.json({
    count: FORMATS.length,
    dataFormats: FORMATS.filter((format) => format.kind === 'data').length,
    generators: GENERATORS.length,
    formats: FORMATS,
  }),
);

studioRoutes.get('/formats/:id', (c) => {
  const entry = formatById(c.req.param('id'));
  if (!entry) return c.json({ error: 'unknown format' }, 404);
  return c.json({ format: entry, defaults: entry.kind === 'generator' ? defaultsFor(entry.id) : null });
});

studioRoutes.post('/generate', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const format = String(body.format ?? '');
  const input = (body.input ?? {}) as Record<string, unknown>;
  const result = generateFile(format, input);
  if (!result.ok) return c.json({ error: result.error, issues: result.issues }, 400);
  const report = formatById(format)?.kind === 'generator' ? validateDocument(format, result.text) : null;
  return c.json({ format, text: result.text, value: result.value, issues: result.issues, report });
});

studioRoutes.post('/parse', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const format = String(body.format ?? 'json');
  const text = readText(body.text);
  if (text.length > MAX_BODY) return c.json({ error: 'document is too large (400 KB limit)' }, 413);
  const data = dataFormat(format);
  if (!data) return c.json({ error: `"${format}" is generated from a form, not parsed from text` }, 400);
  const parsed = parseData(data, text);
  if (!parsed.ok) return c.json({ ok: false, error: parsed.error, line: parsed.line ?? null }, 422);
  return c.json({ ok: true, value: parsed.value, warnings: parsed.warnings });
});

studioRoutes.post('/validate', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const format = String(body.format ?? 'json');
  let text = readText(body.text);
  if (!text && body.input) {
    const generated = generateFile(format, body.input as Record<string, unknown>);
    if (!generated.ok) return c.json({ ok: false, error: generated.error, issues: generated.issues, findings: [] }, 400);
    text = generated.text;
  }
  if (text.length > MAX_BODY) return c.json({ error: 'document is too large (400 KB limit)' }, 413);
  return c.json(validateDocument(format, text));
});

studioRoutes.post('/convert', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const from = String(body.from ?? '');
  const to = String(body.to ?? '');
  const text = readText(body.text);
  if (text.length > MAX_BODY) return c.json({ error: 'document is too large (400 KB limit)' }, 413);
  const result = transform(from, to, text);
  if (!result.ok) return c.json(result, 422);
  return c.json(result);
});

studioRoutes.post('/diff', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const left = readText(body.left);
  const right = readText(body.right);
  const format = String(body.format ?? 'json');
  const lines = lineDiff(left, right);
  let structural: ReturnType<typeof structuralDiff> | null = null;
  const data = dataFormat(format);
  if (data) {
    const a = parseData(data, left);
    const b = parseData(data, right);
    if (a.ok && b.ok) structural = structuralDiff(a.value, b.value);
  }
  return c.json({ ...lines, structural, identical: left === right });
});

studioRoutes.post('/format', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const result = formatText(String(body.format ?? 'json'), readText(body.text), body.mode === 'minify' ? 'minify' : 'pretty');
  return c.json(result, result.ok ? 200 : 422);
});

studioRoutes.post('/redact', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { redactText } = await import('../lib/redact');
  const text = readText(body.text);
  return c.json(redactText(text));
});

/* ------------------------------------------------------------------ templates */

studioRoutes.get('/templates', async (c) => {
  const category = c.req.query('category');
  const search = c.req.query('q');
  let sql = 'SELECT id, slug, name, description, category, tags, format, built_in, downloads, created_at FROM templates';
  const params: unknown[] = [];
  const where: string[] = [];
  if (category) {
    where.push('category = ?');
    params.push(category);
  }
  if (search) {
    where.push('(name LIKE ? OR description LIKE ? OR tags LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY downloads DESC, name ASC LIMIT 200';
  const rows = await many(c.env.DB, sql, ...params);
  return c.json({
    templates: rows.map((row) => ({ ...row, tags: String(row.tags ?? '').split(',').filter(Boolean) })),
    categories: ['network', 'cloudflare', 'devops', 'security', 'data'],
  });
});

studioRoutes.get('/templates/:slug', async (c) => {
  const row = await one(c.env.DB, 'SELECT * FROM templates WHERE slug = ?', c.req.param('slug'));
  if (!row) return c.json({ error: 'template not found' }, 404);
  return c.json({ template: { ...row, tags: String(row.tags ?? '').split(',').filter(Boolean) } });
});

studioRoutes.post('/templates/:slug/install', requireAuth(), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const row = await one<Record<string, unknown>>(db, 'SELECT * FROM templates WHERE slug = ?', c.req.param('slug'));
  if (!row) return c.json({ error: 'template not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? row.name).slice(0, 120);
  const id = await insert(
    db,
    'INSERT INTO configurations (user_id, name, format, body, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    user.id,
    name,
    String(row.format),
    String(row.body),
    'template',
    now(),
    now(),
  );
  await insert(db, 'INSERT INTO config_versions (configuration_id, version, body, message, author_id, created_at) VALUES (?, 1, ?, ?, ?, ?)', id, String(row.body), `installed from template ${row.slug}`, user.id, now());
  await c.env.DB.prepare('UPDATE templates SET downloads = downloads + 1 WHERE id = ?').bind(row.id).run();
  return c.json({ id, name, format: row.format }, 201);
});

studioRoutes.post('/templates', requireAuth(), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim();
  const format = String(body.format ?? 'json');
  const text = readText(body.body);
  if (!name || !text) return c.json({ error: 'name and body are required' }, 400);
  if (!formatById(format)) return c.json({ error: 'unknown format' }, 400);
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)}-${Math.random().toString(36).slice(2, 6)}`;
  const tags = Array.isArray(body.tags) ? body.tags.join(',') : String(body.tags ?? '');
  const category = ['network', 'cloudflare', 'devops', 'security', 'data'].includes(String(body.category)) ? body.category : 'data';
  const id = await insert(
    db,
    'INSERT INTO templates (slug, name, description, category, tags, format, body, built_in, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)',
    slug,
    name.slice(0, 120),
    String(body.description ?? '').slice(0, 500),
    category,
    tags.slice(0, 200),
    format,
    text,
    user.id,
    now(),
    now(),
  );
  return c.json({ id, slug }, 201);
});

/* ------------------------------------------------------------------ explanation */

const offlineExplain = (formatId: string, text: string, report: ReturnType<typeof validateDocument>) => {
  const entry = formatById(formatId);
  const lines = text.split('\n');
  if (!entry) return ['This format is not part of the registry, so nothing can be said about it.'];
  const notes: string[] = [
    `${entry.label} (${entry.language}) — ${lines.length} lines, ${text.length} bytes, ${entry.kind === 'generator' ? 'produced by a typed input form' : 'read as structured data'}.`,
  ];
  const data = dataFormat(formatId);
  if (data) {
    const parsed = parseData(data, text);
    if (!parsed.ok) notes.push(`It does not parse: ${parsed.error}.`);
    else {
      const value = parsed.value;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const keys = Object.keys(value as Record<string, unknown>);
        notes.push(`${keys.length} top-level keys: ${keys.slice(0, 12).join(', ')}${keys.length > 12 ? ', …' : ''}.`);
      } else if (Array.isArray(value)) {
        notes.push(`A list with ${value.length} entries.`);
      } else notes.push('A single scalar value.');
    }
  }
  if (report.counts.security) notes.push(`${report.counts.security} security finding${report.counts.security === 1 ? '' : 's'} — see the validation panel; the first is: ${report.findings[0]?.message ?? ''}`);
  if (report.counts.warning) notes.push(`${report.counts.warning} warning${report.counts.warning === 1 ? '' : 's'} worth reading before this goes to production.`);
  if (!report.counts.security && !report.counts.warning) notes.push('No security findings: the rules that apply to this format are satisfied.');
  notes.push(`Health score ${report.score}/100.`);
  return notes;
};

studioRoutes.post('/explain', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const formatId = String(body.format ?? 'json');
  const text = readText(body.text).slice(0, 60_000);
  const report = validateDocument(formatId, text);
  const lang = body.lang === 'en' ? 'en' : 'fa';
  const offline = offlineExplain(formatId, text, report);

  if (!c.env.AI) return c.json({ source: 'offline', summary: offline, report, ai: false });

  const prompt = [
    'You are a senior infrastructure engineer reviewing a configuration file.',
    `File type: ${formatId}. Validation result: ${report.summary}; health score ${report.score}/100.`,
    `Findings: ${report.findings.slice(0, 12).map((finding) => `${finding.level}: ${finding.message}`).join(' | ') || 'none'}.`,
    'Answer in 6 short bullet points: what this file does, what it depends on, the risks you see, what to change first.',
    `Reply in ${lang === 'fa' ? 'Persian' : 'English'}. No preamble.`,
    '--- file ---',
    text.slice(0, 6000),
  ].join('\n');

  try {
    const raw = await c.env.AI.run('@cf/meta/llama-3.1-8b-instruct', { prompt, max_tokens: 700 });
    const answer = typeof raw === 'string' ? raw : String((raw as { response?: string })?.response ?? '');
    if (!answer.trim()) throw new Error('empty model response');
    return c.json({ source: 'ai', summary: answer.split('\n').map((line) => line.trim()).filter(Boolean), report, ai: true });
  } catch (error) {
    return c.json({ source: 'offline', summary: offline, report, ai: false, note: `model unavailable: ${(error as Error).message}` });
  }
});

studioRoutes.post('/optimize', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const formatId = String(body.format ?? 'json');
  const text = readText(body.text);
  const report = validateDocument(formatId, text);
  const suggestions = report.findings
    .filter((finding) => finding.fix)
    .map((finding) => ({ id: finding.id, level: finding.level, problem: finding.message, fix: finding.fix }));

  const data = dataFormat(formatId);
  if (data) {
    const parsed = parseData(data, text);
    if (parsed.ok) {
      const pretty = serializeData(data, parsed.value);
      if (pretty.length > text.length && formatId === 'json') {
        suggestions.push({ id: 'size', level: 'info' as const, problem: 'This document has whitespace that is not needed at runtime.', fix: 'Use the minify action (on average 30–60% smaller for JSON).' });
      }
      if (formatId !== 'jsonc' && /\/\/|\/\*/.test(text)) {
        suggestions.push({ id: 'comments', level: 'info' as const, problem: 'Comments are stored inside the document.', fix: 'Keep comments in jsonc while editing, then convert to json for the runtime copy.' });
      }
    }
  }
  return c.json({ score: report.score, suggestions: suggestions.slice(0, 40), report });
});

/* ------------------------------------------------------------------ dashboard */

studioRoutes.get('/stats', requireAuth(), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const since = now() - 86_400_000;
  const [configs, versions, validations, projects, templates, profiles, automations, runs, deployments, backups, audit24, keys, users] = await Promise.all([
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM configurations WHERE user_id = ?', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM config_versions v JOIN configurations c ON c.id = v.configuration_id WHERE c.user_id = ?', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM validation_results v JOIN configurations c ON c.id = v.configuration_id WHERE c.user_id = ?', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM projects WHERE owner_id = ? AND archived = 0', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM templates'),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM network_profiles WHERE user_id = ?', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM automations WHERE user_id = ?', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.user_id = ? AND r.started_at > ?', user.id, since),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM deployments WHERE created_at > ?', since),
    one<{ n: number; size: number }>(db, 'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size FROM backups WHERE user_id = ?', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM audit_logs WHERE created_at > ?', since),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked = 0', user.id),
    one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM users'),
  ]);
  const recentConfigs = await many(db, 'SELECT id, name, format, updated_at FROM configurations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 5', user.id);
  const recentRuns = await many(db, 'SELECT r.id, r.status, r.started_at, a.name FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.user_id = ? ORDER BY r.id DESC LIMIT 5', user.id);
  return c.json({
    stats: {
      configurations: configs?.n ?? 0,
      versions: versions?.n ?? 0,
      validations: validations?.n ?? 0,
      projects: projects?.n ?? 0,
      templates: templates?.n ?? 0,
      networkProfiles: profiles?.n ?? 0,
      automations: automations?.n ?? 0,
      runs24h: runs?.n ?? 0,
      deployments24h: deployments?.n ?? 0,
      backups: backups?.n ?? 0,
      backupBytes: backups?.size ?? 0,
      audit24h: audit24?.n ?? 0,
      apiKeys: keys?.n ?? 0,
      users: users?.n ?? 0,
    },
    formats: { total: FORMATS.length, data: FORMATS.filter((format) => format.kind === 'data').length, generators: GENERATORS.length },
    recent: { configurations: recentConfigs, runs: recentRuns },
    runtime: {
      ai: Boolean(c.env.AI),
      kv: Boolean(c.env.CACHE),
      r2: Boolean(c.env.FILES),
      version: c.env.VERSION ?? '1.0.0',
      environment: c.env.ENVIRONMENT ?? 'production',
      time: now(),
    },
  });
});

studioRoutes.get('/value/redact', (c) => {
  const url = c.req.query('json');
  if (!url) return c.json({ error: 'pass ?json=' }, 400);
  try {
    return c.json({ value: redactValue(JSON.parse(url)) });
  } catch {
    return c.json({ error: 'not valid JSON' }, 400);
  }
});
