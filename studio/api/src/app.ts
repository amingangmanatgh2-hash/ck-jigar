/** The HTTP surface: middleware, mounts, error handling and the seed that runs once per database. */
import { Hono } from 'hono';
import type { AppEnv } from './lib/env';
import { authRoutes, accountRoutes } from './routes/auth';
import { studioRoutes } from './routes/studio';
import { workspaceRoutes } from './routes/workspace';
import { networkRoutes } from './routes/network';
import { cloudflareRoutes } from './routes/cloudflare';
import { automationRoutes, webhookRoutes } from './routes/automations';
import { adminRoutes } from './routes/admin';
import { insert, now, one, setting, setSetting } from './lib/db';
import { PLUGINS, TEMPLATES } from './lib/seed';

export const app = new Hono<AppEnv>();

let seeded: Promise<void> | null = null;

/** Insert the built-in templates and plugins exactly once per database. */
export async function ensureSeed(env: AppEnv['Bindings']): Promise<void> {
  const version = await setting(env.DB, 'seed.version');
  if (version === '1') return;
  const stamp = now();
  for (const template of TEMPLATES) {
    const existing = await one<{ id: number }>(env.DB, 'SELECT id FROM templates WHERE slug = ?', template.slug);
    if (existing) continue;
    const id = await insert(
      env.DB,
      'INSERT INTO templates (slug, name, description, category, tags, format, body, built_in, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      template.slug,
      template.name,
      template.description,
      template.category,
      template.tags.join(','),
      template.format,
      template.body,
      stamp,
      stamp,
    );
    await insert(env.DB, 'INSERT INTO template_versions (template_id, version, body, created_at) VALUES (?, 1, ?, ?)', id, template.body, stamp);
  }
  for (const plugin of PLUGINS) {
    const existing = await one<{ id: number }>(env.DB, 'SELECT id FROM plugins WHERE slug = ?', plugin.slug);
    if (existing) continue;
    await insert(
      env.DB,
      'INSERT INTO plugins (slug, name, version, kind, manifest_json, enabled, built_in, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?)',
      plugin.slug,
      plugin.name,
      plugin.version,
      'validator',
      JSON.stringify(plugin),
      stamp,
    );
  }
  await setSetting(env.DB, 'seed.version', '1');
}

app.use('*', async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);
  c.set('authKind', 'none');
  c.header('x-request-id', requestId);
  const started = Date.now();
  await next();
  c.header('server-timing', `app;dur=${Date.now() - started}`);
});

app.use('*', async (c, next) => {
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'strict-origin-when-cross-origin');
  c.header('x-frame-options', 'DENY');
  c.header('permissions-policy', 'geolocation=(), camera=(), microphone=()');
  await next();
});

/** CORS for the API: same-origin by default, plus whatever ALLOWED_ORIGINS lists (the Vite dev server). */
app.use('/api/*', async (c, next) => {
  const allowed = String(c.env.ALLOWED_ORIGINS ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
  const origin = c.req.header('origin');
  if (origin && (allowed.includes(origin) || origin === new URL(c.req.url).origin)) {
    c.header('access-control-allow-origin', origin);
    c.header('vary', 'origin');
    c.header('access-control-allow-credentials', 'true');
    c.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    c.header('access-control-allow-headers', 'content-type, authorization, x-csrf-token, x-studio-signature, x-studio-timestamp');
    c.header('access-control-max-age', '600');
  }
  if (c.req.method === 'OPTIONS') return c.body(null, 204);
  await next();
});

/** Seed lazily, once, in the background — the first request must not wait for it. */
app.use('/api/*', async (c, next) => {
  if (!seeded) {
    seeded = ensureSeed(c.env).catch((error) => {
      seeded = null;
      console.error('seed failed', error);
    });
  }
  c.executionCtx?.waitUntil?.(seeded);
  await next();
});

app.get('/healthz', async (c) => {
  try {
    const row = await one<{ ok: number }>(c.env.DB, 'SELECT 1 AS ok');
    return c.json({ ok: row?.ok === 1, service: 'amin-config-studio', version: c.env.VERSION ?? '1.0.0', time: now() });
  } catch (error) {
    return c.json({ ok: false, service: 'amin-config-studio', error: (error as Error).message }, 503);
  }
});

// public webhooks first: a signed request must reach its handler without passing the session guard below
app.route('/api/webhooks', webhookRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/auth', accountRoutes);
app.route('/api', studioRoutes);
app.route('/api', workspaceRoutes);
app.route('/api/network', networkRoutes);
app.route('/api/cloudflare', cloudflareRoutes);
app.route('/api/automations', automationRoutes);
app.route('/api/admin', adminRoutes);

app.notFound(async (c) => {
  const url = new URL(c.req.url);
  if (url.pathname.startsWith('/api/')) {
    return c.json({ error: `no route for ${c.req.method} ${url.pathname}`, code: 'not_found' }, 404);
  }
  // the SPA is served by the assets binding; this is the fallback when assets are absent (tests, direct API use)
  if (c.env.ASSETS) {
    const asset = await c.env.ASSETS.fetch(c.req.raw);
    if (asset.status !== 404) return asset;
    const index = await c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw));
    if (index.status === 200) return index;
  }
  return c.json({ error: 'not found', hint: 'the studio UI is served from the assets binding' }, 404);
});

app.onError((error, c) => {
  console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), path: c.req.path, message: error.message, stack: error.stack }));
  const status = (error as { status?: number }).status;
  return c.json(
    {
      error: status && status < 500 ? error.message : 'something went wrong on our side',
      code: 'internal',
      requestId: c.get('requestId') ?? null,
    },
    (status && status >= 400 && status < 600 ? status : 500) as 400,
  );
});
