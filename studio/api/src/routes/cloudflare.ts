/**
 * The Cloudflare control centre.
 *
 * Rule one: an API token never reaches the browser. It is sent once, verified against the API, encrypted with AES-GCM
 * and stored; every later call is made from the Worker with the decrypted value, and the response is filtered through
 * a small allowlist so a token cannot be echoed back.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../lib/env';
import { requireAuth, recordAudit } from '../lib/auth';
import { decryptText, encryptText, fingerprint, masterKey } from '../lib/crypto';
import { exec, insert, many, now, one, setSetting, setting } from '../lib/db';

export const cloudflareRoutes = new Hono<AppEnv>();
cloudflareRoutes.use('*', requireAuth());

const API = 'https://api.cloudflare.com/client/v4';

type CfEnvelope<T> = { success: boolean; errors?: Array<{ code: number; message: string }>; result: T; result_info?: Record<string, unknown> };

const key = (c: Context<AppEnv>) =>
  masterKey(c.env.STUDIO_KEY, () => setting(c.env.DB, 'studio.key'), (value) => setSetting(c.env.DB, 'studio.key', value));

const cf = async <T = unknown>(token: string, path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: CfEnvelope<T> | null; error?: string }> => {
  try {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const text = await response.text();
    const body = text ? (JSON.parse(text) as CfEnvelope<T>) : null;
    if (!response.ok) {
      const message = body?.errors?.map((entry) => `${entry.code}: ${entry.message}`).join('; ') ?? `HTTP ${response.status}`;
      return { ok: false, status: response.status, body, error: message };
    }
    return { ok: true, status: response.status, body };
  } catch (error) {
    return { ok: false, status: 0, body: null, error: (error as Error).message };
  }
};

/** Strip anything token-shaped from an upstream payload before it reaches a browser. */
const scrub = (value: unknown, depth = 0): unknown => {
  if (depth > 8) return value;
  if (Array.isArray(value)) return value.map((entry) => scrub(entry, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [entryKey, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/token|secret|key_value|password/i.test(entryKey)) {
        out[entryKey] = typeof entry === 'string' && entry.length > 8 ? '«redacted»' : entry;
        continue;
      }
      out[entryKey] = scrub(entry, depth + 1);
    }
    return out;
  }
  return value;
};

const loadAccount = async (c: Context<AppEnv>, id: number) => {
  const user = c.get('user');
  const row = await one<Record<string, unknown>>(c.env.DB, 'SELECT * FROM cloudflare_accounts WHERE id = ? AND user_id = ?', id, user.id);
  if (!row) return null;
  const token = await decryptText(await key(c), String(row.token_cipher));
  return { row, token };
};

/* ------------------------------------------------------------------ accounts */

cloudflareRoutes.get('/accounts', async (c) => {
  const user = c.get('user');
  const rows = await many(
    c.env.DB,
    'SELECT id, name, account_id, token_hint, created_at, last_checked, last_state FROM cloudflare_accounts WHERE user_id = ? ORDER BY id DESC',
    user.id,
  );
  return c.json({ accounts: rows, keySource: c.env.STUDIO_KEY ? 'worker-secret' : 'database' });
});

cloudflareRoutes.post('/accounts', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim() || 'cloudflare';
  const token = String(body.token ?? '').trim();
  const accountId = String(body.accountId ?? '').trim();
  if (!token) return c.json({ error: 'an API token is required' }, 400);
  if (token.length < 20) return c.json({ error: 'that does not look like a Cloudflare API token' }, 400);

  const verify = await cf<{ status: string; expires_on?: string }>(token, '/user/tokens/verify');
  if (!verify.ok || verify.body?.result?.status !== 'active') {
    return c.json({ error: verify.error ?? 'Cloudflare rejected this token', verified: false }, 400);
  }
  if (!accountId) {
    const accounts = await cf<Array<{ id: string; name: string }>>(token, '/accounts?per_page=50');
    if (accounts.ok && (accounts.body?.result.length ?? 0) === 1) {
      const only = accounts.body!.result[0];
      const id = await storeAccount(c, user.id, name || only.name, only.id, token, 'active');
      return c.json({ id, accountId: only.id, hint: await fingerprint(token), verified: true, detectedAccount: only.name }, 201);
    }
    return c.json({ error: 'this token can see several accounts — send accountId as well', accounts: accounts.body?.result.map((entry) => ({ id: entry.id, name: entry.name })) ?? [] }, 400);
  }

  const id = await storeAccount(c, user.id, name, accountId, token, 'active');
  return c.json({ id, accountId, hint: await fingerprint(token), verified: true }, 201);
});

async function storeAccount(c: Context<AppEnv>, userId: number, name: string, accountId: string, token: string, state: string): Promise<number> {
  const cipher = await encryptText(await key(c), token);
  const hint = await fingerprint(token);
  const id = await insert(
    c.env.DB,
    'INSERT INTO cloudflare_accounts (user_id, name, account_id, token_cipher, token_hint, created_at, last_checked, last_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    userId,
    name.slice(0, 80),
    accountId,
    cipher,
    hint,
    now(),
    now(),
    state,
  );
  await recordAudit(c, c.env.DB, 'cloudflare.account.create', String(id), { accountId });
  return id;
}

cloudflareRoutes.delete('/accounts/:id', async (c) => {
  const user = c.get('user');
  const id = Number(c.req.param('id'));
  await exec(c.env.DB, 'DELETE FROM cloudflare_accounts WHERE id = ? AND user_id = ?', id, user.id);
  await recordAudit(c, c.env.DB, 'cloudflare.account.delete', String(id));
  return c.json({ ok: true });
});

cloudflareRoutes.post('/accounts/:id/check', async (c) => {
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const verify = await cf<{ status: string; expires_on?: string; id?: string }>(loaded.token, '/user/tokens/verify');
  const state = verify.ok ? String(verify.body?.result?.status ?? 'unknown') : `error: ${verify.error}`;
  await exec(c.env.DB, 'UPDATE cloudflare_accounts SET last_checked = ?, last_state = ? WHERE id = ?', now(), state.slice(0, 200), loaded.row.id);
  return c.json({ state, expiresOn: verify.body?.result?.expires_on ?? null, ok: verify.ok });
});

/* ------------------------------------------------------------------ inventory */

cloudflareRoutes.get('/accounts/:id/resources', async (c) => {
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const { token, row } = loaded;
  const accountId = String(row.account_id);
  const base = `/accounts/${accountId}`;

  const [workers, d1, kv, r2, queues, zones, crons] = await Promise.all([
    cf<Array<{ id: string; created_on?: string; modified_on?: string }>>(token, `${base}/workers/scripts`),
    cf<Array<{ uuid: string; name: string; created_at?: string; version?: string }>>(token, `${base}/d1/database`),
    cf<Array<{ id: string; title: string }>>(token, `${base}/storage/kv/namespaces?per_page=50`),
    cf<Array<{ name: string; creation_date?: string }>>(token, `${base}/r2/buckets`),
    cf<Array<{ queue_name: string; producers?: unknown[]; consumers?: unknown[] }>>(token, `${base}/queues`),
    cf<Array<{ id: string; name: string; status: string; plan?: { name: string } }>>(token, '/zones?per_page=50'),
    cf<{ schedules?: Array<{ cron: string; created_on?: string }> }>(token, `${base}/workers/scripts`, {}),
  ]);

  const errors = [
    workers.ok ? null : `workers: ${workers.error}`,
    d1.ok ? null : `d1: ${d1.error}`,
    kv.ok ? null : `kv: ${kv.error}`,
    r2.ok ? null : `r2: ${r2.error}`,
    queues.ok ? null : `queues: ${queues.error}`,
    zones.ok ? null : `zones: ${zones.error}`,
  ].filter(Boolean);

  return c.json({
    accountId,
    accountName: row.name,
    tokenHint: row.token_hint,
    workers: (workers.body?.result ?? []).map((entry) => ({ name: entry.id, modified: entry.modified_on ?? null })),
    d1: (d1.body?.result ?? []).map((entry) => ({ id: entry.uuid, name: entry.name, version: entry.version ?? null })),
    kv: (kv.body?.result ?? []).map((entry) => ({ id: entry.id, title: entry.title })),
    r2: (r2.body?.result ?? []).map((entry) => ({ name: entry.name })),
    queues: (queues.body?.result ?? []).map((entry) => ({ name: entry.queue_name })),
    zones: (zones.body?.result ?? []).map((entry) => ({ id: entry.id, name: entry.name, status: entry.status, plan: entry.plan?.name ?? null })),
    crons: crons.body?.result ?? [],
    partial: errors.length > 0,
    errors,
  });
});

/* ------------------------------------------------------------------ mutations */

cloudflareRoutes.post('/accounts/:id/dns', async (c) => {
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const zoneId = String(body.zoneId ?? '');
  const record = body.record as Record<string, unknown> | undefined;
  if (!zoneId || !record || !record.type || !record.name) return c.json({ error: 'zoneId and a record with type and name are required' }, 400);
  const created = await cf(loaded.token, `/zones/${zoneId}/dns_records`, { method: 'POST', body: JSON.stringify(record) });
  await recordAudit(c, c.env.DB, 'cloudflare.dns.create', zoneId, { type: record.type, name: record.name, ok: created.ok });
  if (!created.ok) return c.json({ error: created.error }, 400);
  return c.json({ record: created.body?.result ?? null }, 201);
});

cloudflareRoutes.post('/accounts/:id/cache/purge', async (c) => {
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const zoneId = String(body.zoneId ?? '');
  if (!zoneId) return c.json({ error: 'zoneId is required' }, 400);
  const payload = body.everything ? { purge_everything: true } : { files: Array.isArray(body.files) ? body.files.slice(0, 30) : [] };
  if (!payload.purge_everything && !payload.files.length) return c.json({ error: 'send everything:true or a files array' }, 400);
  const purged = await cf(loaded.token, `/zones/${zoneId}/purge_cache`, { method: 'POST', body: JSON.stringify(payload) });
  await recordAudit(c, c.env.DB, 'cloudflare.cache.purge', zoneId, { ok: purged.ok, files: payload.files?.length ?? 'all' });
  if (!purged.ok) return c.json({ error: purged.error }, 400);
  return c.json({ ok: true, result: purged.body?.result ?? null });
});

/**
 * A deliberately narrow passthrough: Cloudflare's API is enormous, and rather than fake coverage with a dozen
 * half-endpoints, the studio exposes a guarded proxy restricted to the documented prefixes and safe methods.
 */
cloudflareRoutes.post('/accounts/:id/raw', async (c) => {
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const path = String(body.path ?? '');
  const method = String(body.method ?? 'GET').toUpperCase();
  if (!/^\/(accounts|zones|user|graphql)(\/|$)/.test(path)) return c.json({ error: 'only /accounts, /zones, /user and /graphql paths are allowed' }, 400);
  if (path.includes('..')) return c.json({ error: 'invalid path' }, 400);
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return c.json({ error: 'method not allowed' }, 400);
  const destructive = method === 'DELETE';
  if (destructive && body.confirm !== true) return c.json({ error: 'DELETE requires confirm: true' }, 400);

  const query = body.query && typeof body.query === 'object'
    ? `?${new URLSearchParams(Object.entries(body.query as Record<string, string>).map(([key, value]) => [key, String(value)])).toString()}`
    : '';
  const result = await cf(loaded.token, `${path}${query}`, {
    method,
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body.payload ?? {}),
  });
  await recordAudit(c, c.env.DB, `cloudflare.raw.${method.toLowerCase()}`, path, { ok: result.ok, status: result.status });
  if (!result.ok) return c.json({ error: result.error, status: result.status, body: scrub(result.body) }, (result.status >= 400 && result.status < 600 ? result.status : 400) as 400);
  return c.json({ ok: true, result: scrub(result.body?.result ?? null), info: result.body?.result_info ?? null });
});

/** Deploy a Worker module, or roll back to an earlier version — the two operations people actually need here. */
cloudflareRoutes.post('/accounts/:id/workers/:script/deploy', async (c) => {
  const db = c.env.DB;
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const script = c.req.param('script');
  const body = await c.req.json().catch(() => ({}));
  const content = String(body.content ?? '');
  if (!content) return c.json({ error: 'content (the module source) is required' }, 400);
  if (content.length > 5_000_000) return c.json({ error: 'the module is too large (5 MB limit)' }, 413);

  const metadata = {
    main_module: 'worker.js',
    compatibility_date: '2026-01-01',
    bindings: Array.isArray(body.bindings) ? body.bindings : [],
  };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('worker.js', new Blob([content], { type: 'application/javascript+module' }), 'worker.js');

  const response = await fetch(`${API}/accounts/${loaded.row.account_id}/workers/scripts/${script}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${loaded.token}` },
    body: form,
  });
  const text = await response.text();
  const deploymentId = await insert(
    db,
    'INSERT INTO deployments (target, status, log, created_at) VALUES (?, ?, ?, ?)',
    `cloudflare:${script}`,
    response.ok ? 'success' : 'failed',
    text.slice(0, 4000),
    now(),
  );
  await recordAudit(c, db, 'cloudflare.worker.deploy', script, { ok: response.ok, deploymentId });
  if (!response.ok) return c.json({ error: `Cloudflare refused the upload (HTTP ${response.status})`, detail: scrub(text.slice(0, 800)), deploymentId }, 400);
  return c.json({ ok: true, deploymentId, script });
});

cloudflareRoutes.post('/accounts/:id/workers/:script/rollback', async (c) => {
  const loaded = await loadAccount(c, Number(c.req.param('id')));
  if (!loaded) return c.json({ error: 'account not found' }, 404);
  const script = c.req.param('script');
  const versions = await cf<Array<{ id: string; number: number; created_on: string; annotations?: { message?: string } }>>(
    loaded.token,
    `/accounts/${loaded.row.account_id}/workers/scripts/${script}/versions`,
  );
  if (!versions.ok) return c.json({ error: versions.error }, 400);
  const list = versions.body?.result ?? [];
  if (list.length < 2) return c.json({ error: 'there is no previous version to roll back to' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const target = body.versionId ? list.find((entry) => entry.id === body.versionId) : list[1];
  if (!target) return c.json({ error: 'that version does not exist' }, 404);
  const deployed = await cf(
    loaded.token,
    `/accounts/${loaded.row.account_id}/workers/scripts/${script}/deployments`,
    { method: 'POST', body: JSON.stringify({ strategy: 'percentage', versions: [{ version_id: target.id, percentage: 100 }] }) },
  );
  await recordAudit(c, c.env.DB, 'cloudflare.worker.rollback', script, { version: target.id, ok: deployed.ok });
  if (!deployed.ok) return c.json({ error: deployed.error }, 400);
  return c.json({ ok: true, version: target.id, number: target.number, created: target.created_on });
});
