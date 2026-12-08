/** Automations: cron and webhook triggers, conditions, actions, and a run log that records what actually happened. */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../lib/env';
import { requireAuth, recordAudit } from '../lib/auth';
import { exec, insert, many, now, one, prune, pruneBackups, setting, type DB } from '../lib/db';
import { describeCron, evaluateConditions, executeActions, nextRuns, parseCron, verifyWebhook, webhookSecret, type Action, type Condition } from '../lib/automation';
import { validateDocument } from '../lib/validate';
import { sha256Hex } from '../lib/crypto';

export const automationRoutes = new Hono<AppEnv>();
automationRoutes.use('*', requireAuth());

/** The webhook secret is derived, not stored: same input, same secret, nothing to leak from the database. */
export const secretFor = async (env: AppEnv['Bindings'], automationId: number): Promise<string> => {
  const material = env.STUDIO_KEY ?? (await setting(env.DB, 'studio.key')) ?? 'amin-config-studio';
  return (await sha256Hex(`${material}:automation:${automationId}`)).slice(0, 48);
};

const handlersFor = async (db: DB, userId: number) => ({
  validate: async (formatId: string, text: string) => {
    const report = validateDocument(formatId, text);
    return { ok: report.ok, summary: report.summary };
  },
  snapshot: async (label: string) => {
    const payload = {
      kind: 'automation',
      label,
      created: now(),
      configurations: await many(db, 'SELECT name, format, body FROM configurations WHERE user_id = ?', userId),
      profiles: await many(db, 'SELECT name, kind, body FROM network_profiles WHERE user_id = ?', userId),
    };
    const text = JSON.stringify(payload);
    const id = await insert(db, 'INSERT INTO backups (user_id, kind, payload, size, created_at) VALUES (?, ?, ?, ?, ?)', userId, 'automation', text, text.length, now());
    await pruneBackups(db, 20);
    return { id: String(id) };
  },
  cleanup: async (keep: number) => {
    const before = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM automation_runs');
    await prune(db, keep);
    const after = await one<{ n: number }> (db, 'SELECT COUNT(*) AS n FROM automation_runs');
    return { removed: Number(before?.n ?? 0) - Number(after?.n ?? 0) };
  },
});

export async function runAutomation(env: AppEnv['Bindings'], row: Record<string, unknown>, payload: unknown, allowNetwork = true) {
  const db = env.DB;
  const automationId = Number(row.id);
  const actions = JSON.parse(String(row.actions_json ?? '[]')) as Action[];
  const startedAt = now();
  const runId = await insert(db, 'INSERT INTO automation_runs (automation_id, status, output, started_at) VALUES (?, ?, ?, ?)', automationId, 'running', '', startedAt);
  const results = await executeActions(actions, await handlersFor(db, Number(row.user_id)), { payload, allowNetwork });
  const ok = results.every((entry) => entry.ok);
  const output = JSON.stringify(results).slice(0, 8000);
  await exec(db, 'UPDATE automation_runs SET status = ?, output = ?, finished_at = ? WHERE id = ?', ok ? 'success' : 'failed', output, now(), runId);
  await exec(db, 'UPDATE automations SET last_run_at = ? WHERE id = ?', now(), automationId);
  return { runId, status: ok ? 'success' : 'failed', results, startedAt, durationMs: now() - startedAt };
}

automationRoutes.get('/', async (c) => {
  const user = c.get('user');
  const rows = await many(c.env.DB, 'SELECT * FROM automations WHERE user_id = ? ORDER BY id DESC', user.id);
  return c.json({
    automations: await Promise.all(rows.map(async (row) => ({
      ...row,
      actions: JSON.parse(String(row.actions_json ?? '[]')),
      description: row.cron ? describeCron(String(row.cron)) : 'not scheduled',
      validCron: row.cron ? (() => { try { parseCron(String(row.cron)); return true; } catch { return false; } })() : null,
      nextRuns: row.cron ? nextRuns(String(row.cron), new Date(), 3) : [],
      webhookSecret: row.trigger === 'webhook' ? await secretFor(c.env, Number(row.id)) : null,
      runs: await many(c.env.DB, 'SELECT id, status, started_at, finished_at FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT 3', row.id),
    }))),
  });
});

automationRoutes.post('/', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim();
  if (!name) return c.json({ error: 'name is required' }, 400);
  const trigger = ['schedule', 'manual', 'webhook', 'change'].includes(String(body.trigger)) ? String(body.trigger) : 'manual';
  const cron = String(body.cron ?? '').trim();
  if (trigger === 'schedule') {
    if (!cron) return c.json({ error: 'a schedule needs a cron expression' }, 400);
    try {
      parseCron(cron);
    } catch (error) {
      return c.json({ error: `invalid cron: ${(error as Error).message}` }, 400);
    }
  }
  const actions = Array.isArray(body.actions) ? body.actions.slice(0, 20) : [];
  const conditions = Array.isArray(body.conditions) ? body.conditions.slice(0, 20) : [];
  const encoded = actions.map((action: Record<string, unknown>) => ({
    ...action,
    _conditions: conditions,
    _mode: body.mode === 'any' ? 'any' : 'all',
  }));
  const id = await insert(
    db,
    'INSERT INTO automations (user_id, name, trigger, cron, actions_json, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    user.id,
    name.slice(0, 120),
    trigger,
    cron,
    JSON.stringify(encoded),
    body.enabled === false ? 0 : 1,
    now(),
  );
  await recordAudit(c, db, 'automation.create', String(id), { trigger, actions: actions.length });
  return c.json({
    id,
    webhookSecret: trigger === 'webhook' ? await secretFor(c.env, id) : null,
    webhookUrl: trigger === 'webhook' ? `/api/webhooks/${id}` : null,
    nextRuns: trigger === 'schedule' ? nextRuns(cron, new Date(), 3) : [],
  }, 201);
});

automationRoutes.patch('/:id', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const row = await one<Record<string, unknown>>(db, 'SELECT * FROM automations WHERE id = ? AND user_id = ?', id, user.id);
  if (!row) return c.json({ error: 'automation not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.name === 'string' && body.name.trim()) await exec(db, 'UPDATE automations SET name = ? WHERE id = ?', body.name.trim().slice(0, 120), id);
  if (typeof body.enabled === 'boolean') await exec(db, 'UPDATE automations SET enabled = ? WHERE id = ?', body.enabled ? 1 : 0, id);
  if (typeof body.cron === 'string' && body.cron.trim()) {
    try {
      parseCron(body.cron.trim());
    } catch (error) {
      return c.json({ error: `invalid cron: ${(error as Error).message}` }, 400);
    }
    await exec(db, 'UPDATE automations SET cron = ? WHERE id = ?', body.cron.trim(), id);
  }
  if (Array.isArray(body.actions)) await exec(db, 'UPDATE automations SET actions_json = ? WHERE id = ?', JSON.stringify(body.actions.slice(0, 20)), id);
  return c.json({ ok: true });
});

automationRoutes.delete('/:id', async (c) => {
  const user = c.get('user');
  await exec(c.env.DB, 'DELETE FROM automations WHERE id = ? AND user_id = ?', Number(c.req.param('id')), user.id);
  return c.json({ ok: true });
});

automationRoutes.post('/:id/run', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const row = await one<Record<string, unknown>>(db, 'SELECT * FROM automations WHERE id = ? AND user_id = ?', id, user.id);
  if (!row) return c.json({ error: 'automation not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const context = JSON.parse(String(row.actions_json ?? '[]'))[0] as { _conditions?: Condition[]; _mode?: 'all' | 'any' } | undefined;
  const gate = evaluateConditions(context?._conditions ?? [], context?._mode ?? 'all', body.payload ?? {});
  if (!gate.pass) {
    const runId = await insert(db, 'INSERT INTO automation_runs (automation_id, status, output, started_at, finished_at) VALUES (?, ?, ?, ?, ?)', id, 'skipped', JSON.stringify(gate.results), now(), now());
    return c.json({ runId, status: 'skipped', conditions: gate }, 200);
  }
  const result = await runAutomation(c.env, row, body.payload ?? {}, true);
  await recordAudit(c, db, 'automation.run', String(id), { status: result.status });
  return c.json({ ...result, conditions: gate });
});

automationRoutes.get('/:id/runs', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  const owned = await one(c.env.DB, 'SELECT id FROM automations WHERE id = ? AND user_id = ?', id, user.id);
  if (!owned) return c.json({ error: 'automation not found' }, 404);
  const rows = await many(c.env.DB, 'SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT 100', id);
  return c.json({ runs: rows.map((row) => ({ ...row, output: (() => { try { return JSON.parse(String(row.output)); } catch { return String(row.output); } })() })) });
});

/* ------------------------------------------------------------------ public webhook */

export const webhookRoutes = new Hono<AppEnv>();

webhookRoutes.post('/:id', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const row = await one<Record<string, unknown>>(db, 'SELECT * FROM automations WHERE id = ?', id);
  if (!row || Number(row.enabled) !== 1 || String(row.trigger) !== 'webhook') return c.json({ error: 'no such webhook' }, 404);

  const raw = await c.req.text();
  const verified = await verifyWebhook(
    await secretFor(c.env, id),
    raw,
    c.req.header('x-studio-signature') ?? null,
    c.req.header('x-studio-timestamp') ?? null,
  );
  if (!verified.ok) {
    await insert(db, 'INSERT INTO automation_runs (automation_id, status, output, started_at, finished_at) VALUES (?, ?, ?, ?, ?)', id, 'rejected', String(verified.reason ?? 'signature check failed'), now(), now());
    return c.json({ error: 'signature rejected', reason: verified.reason }, 401);
  }

  let payload: unknown = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw: raw.slice(0, 2000) };
  }

  const stored = JSON.parse(String(row.actions_json ?? '[]'))[0] as { _conditions?: Condition[]; _mode?: 'all' | 'any' } | undefined;
  const gate = evaluateConditions(stored?._conditions ?? [], stored?._mode ?? 'all', payload);
  if (!gate.pass) return c.json({ ok: true, skipped: true, conditions: gate }, 202);

  const result = await runAutomation(c.env, row, payload, true);
  return c.json({ ok: result.status === 'success', runId: result.runId, status: result.status, results: result.results }, result.status === 'success' ? 200 : 500);
});

/** Called by the scheduled handler: every enabled schedule whose cron fires in this minute. */
export async function runDueAutomations(env: AppEnv['Bindings'], at: Date = new Date()): Promise<Array<{ id: number; status: string }>> {
  const db = env.DB;
  const rows = await many<Record<string, unknown>>(db, "SELECT * FROM automations WHERE enabled = 1 AND trigger = 'schedule' AND cron <> ''");
  const out: Array<{ id: number; status: string }> = [];
  for (const row of rows) {
    try {
      const spec = parseCron(String(row.cron));
      const fires =
        spec.minute.includes(at.getUTCMinutes()) &&
        spec.hour.includes(at.getUTCHours()) &&
        spec.month.includes(at.getUTCMonth() + 1) &&
        spec.dayOfMonth.includes(at.getUTCDate()) &&
        spec.dayOfWeek.includes(at.getUTCDay());
      if (!fires) continue;
      const result = await runAutomation(env, row, { scheduled: at.toISOString() }, true);
      out.push({ id: Number(row.id), status: result.status });
    } catch {
      out.push({ id: Number(row.id), status: 'failed' });
    }
  }
  return out;
}

export const webhookSecretForTests = webhookSecret;
export type { Context };
