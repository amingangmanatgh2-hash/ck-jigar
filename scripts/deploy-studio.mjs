#!/usr/bin/env node
/**
 * Publish AMIN CONFIG STUDIO.
 *
 *   node scripts/deploy-studio.mjs            create what is missing, migrate, build the UI, deploy, verify
 *   node scripts/deploy-studio.mjs --dry-run  explain what would happen; contact nobody
 *
 * Credentials come from the environment, either as single variables or as one `DEPLOY_ENV` value holding KEY=VALUE
 * lines (the shape the GitHub workflow uses):
 *
 *   CLOUDFLARE_ACCOUNT_ID=...   CLOUDFLARE_API_TOKEN=...
 *
 * The token needs Workers Scripts:Edit and D1:Edit. Workers KV Storage:Edit and Workers R2 Storage:Edit add the cache
 * and the object store; without them those bindings are left out and the Worker deploys anyway (the health panel then
 * reports them as not configured). Nothing secret is printed — the encrypted token key is never echoed.
 *
 * The Zeus panel is never touched: this deploys a Worker called `amin-config-studio` with its own database, namespace
 * and bucket.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { credentials } from './env.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const studioDir = `${root}studio/`;
const webDir = `${studioDir}web/`;
const DB_NAME = 'amin-studio-db';
const KV_TITLE = 'amin-studio-cache';
const R2_BUCKET = 'amin-studio-files';
const WORKER_NAME = 'amin-config-studio';
const GENERATED_CONFIG = 'wrangler.deploy.jsonc';
const dryRun = process.argv.includes('--dry-run');

const api = async (path, init = {}) => {
  const { accountId, token } = credentials();
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    const detail = (body.errors ?? []).map((entry) => `${entry.code}: ${entry.message}`).join('; ') || `HTTP ${response.status}`;
    throw new Error(`${init.method ?? 'GET'} ${path} → ${detail}`);
  }
  return body.result;
};

async function ensureDatabase(accountId) {
  const list = await api(`/accounts/${accountId}/d1/database?name=${encodeURIComponent(DB_NAME)}`);
  const found = (Array.isArray(list) ? list : list?.databases ?? []).find((entry) => entry.name === DB_NAME);
  if (found) return found.uuid ?? found.id;
  const created = await api(`/accounts/${accountId}/d1/database`, { method: 'POST', body: JSON.stringify({ name: DB_NAME }) });
  return created.uuid ?? created.id;
}

/**
 * KV is a convenience here: the Worker treats the binding as optional (it only feeds the health panel and the
 * rate-limit cache). A token without Workers KV Storage:Edit must not block a deployment, so a refusal is a warning.
 */
async function ensureKv(accountId) {
  try {
    const list = await api(`/accounts/${accountId}/storage/kv/namespaces?per_page=100`);
    const found = (list ?? []).find((entry) => entry.title === KV_TITLE);
    if (found) return found.id;
    const created = await api(`/accounts/${accountId}/storage/kv/namespaces`, { method: 'POST', body: JSON.stringify({ title: KV_TITLE }) });
    return created.id;
  } catch (error) {
    console.warn(`     kv unavailable (${error.message})`);
    console.warn('     the token needs "Workers KV Storage:Edit" for this binding — deploying without KV');
    return null;
  }
}

/** R2 is optional in the same way: exports fall back to the database when the bucket is missing. */
async function ensureBucket(accountId) {
  try {
    const list = await api(`/accounts/${accountId}/r2/buckets`);
    const found = (list?.buckets ?? []).find((entry) => entry.name === R2_BUCKET);
    if (found) return R2_BUCKET;
    await api(`/accounts/${accountId}/r2/buckets`, { method: 'POST', body: JSON.stringify({ name: R2_BUCKET }) });
    return R2_BUCKET;
  } catch (error) {
    console.warn(`     r2 unavailable (${error.message})`);
    console.warn('     the token needs "Workers R2 Storage:Edit" for this binding — deploying without R2');
    return null;
  }
}

async function ensureSubdomain(accountId) {
  const current = await api(`/accounts/${accountId}/workers/subdomain`).catch(() => null);
  return current?.subdomain ?? '';
}

const wrangler = (args, options = {}) => {
  const { accountId, token } = credentials();
  const result = spawnSync('npx', ['--no-install', 'wrangler', ...args], {
    cwd: studioDir,
    encoding: 'utf8',
    env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId, WRANGLER_SEND_METRICS: 'false' },
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    throw new Error(`wrangler ${args.join(' ')} failed${output ? `:\n${output}` : ''}`);
  }
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
};

/**
 * JSONC → JSON without touching string literals.
 *
 * A regex version ate everything between a glob in a string and a cron expression, so comments are dropped with a
 * tiny scanner that knows when it is inside a string.
 */
function stripJsonc(text) {
  let out = '';
  let inString = false;
  let inLine = false;
  let inBlock = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    const next = text[index + 1];
    if (inLine) {
      if (character === '\n') {
        inLine = false;
        out += character;
      }
      continue;
    }
    if (inBlock) {
      if (character === '*' && next === '/') {
        inBlock = false;
        index++;
      }
      continue;
    }
    if (inString) {
      out += character;
      if (character === '\\') {
        out += text[++index] ?? '';
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      out += character;
      continue;
    }
    if (character === '/' && next === '/') {
      inLine = true;
      index++;
      continue;
    }
    if (character === '/' && next === '*') {
      inBlock = true;
      index++;
      continue;
    }
    out += character;
  }
  return out.replace(/,(?=\s*[}\]])/g, '');
}

/** The checked-in config with the real ids filled in. Written next to it and never committed. */
function writeConfig({ databaseId, kvId, withR2, assetDir }) {
  const source = readFileSync(`${studioDir}wrangler.jsonc`, 'utf8');
  const config = JSON.parse(stripJsonc(source));
  if (!config.d1_databases?.[0]) throw new Error('studio/wrangler.jsonc has no d1_databases entry to fill in');
  if (!config.assets) throw new Error('studio/wrangler.jsonc has no assets section');
  config.d1_databases[0].database_id = databaseId;
  if (config.kv_namespaces?.[0] && kvId) config.kv_namespaces[0].id = kvId;
  else delete config.kv_namespaces;
  if (!withR2) delete config.r2_buckets;
  if (assetDir) config.assets.directory = assetDir;
  writeFileSync(`${studioDir}${GENERATED_CONFIG}`, `${JSON.stringify(config, null, 2)}\n`);
  return `${studioDir}${GENERATED_CONFIG}`;
}

const fetchWithRetry = async (url, attempts = 8, pause = 4000) => {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { headers: { 'cache-control': 'no-cache' } });
      if (response.ok) return await response.json().catch(() => ({}));
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
  return null;
};

async function main() {
  const { accountId } = credentials();
  if (!dryRun && (!accountId || !credentials().token)) {
    console.error('Missing credentials. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or one DEPLOY_ENV value with those lines.');
    process.exit(1);
  }

  if (dryRun) {
    console.log(`would create D1 "${DB_NAME}", KV "${KV_TITLE}" and R2 "${R2_BUCKET}" if missing`);
    console.log(`would apply studio/api/migrations, build the UI with vite, and deploy the Worker "${WORKER_NAME}"`);
    console.log('would then poll /healthz until it answers');
    return;
  }

  console.log(`1/6  resources for "${WORKER_NAME}"`);
  const databaseId = await ensureDatabase(accountId);
  console.log(`     d1 ${DB_NAME} = ${databaseId}`);
  const kvId = await ensureKv(accountId);
  console.log(`     kv ${kvId ? `${KV_TITLE} = ${kvId}` : 'skipped (no permission) — the Worker runs without it'}`);
  const bucket = await ensureBucket(accountId);
  console.log(`     r2 ${bucket ?? 'skipped (no permission) — the Worker runs without it'}`);

  console.log('2/6  writing the deployment configuration');
  const configPath = writeConfig({ databaseId, kvId, withR2: Boolean(bucket), assetDir: './web/dist' });
  console.log(`     ${configPath.replace(root, '')}`);

  console.log('3/6  building the UI');
  const build = spawnSync('npx', ['--no-install', 'vite', 'build', '--config', 'studio/web/vite.config.ts'], { cwd: root, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`the UI build failed:\n${build.stdout ?? ''}${build.stderr ?? ''}`);

  console.log('4/6  applying migrations');
  wrangler(['d1', 'migrations', 'apply', DB_NAME, '--remote', '--config', GENERATED_CONFIG]);

  console.log('5/6  deploying the Worker');
  const output = wrangler(['deploy', '--config', GENERATED_CONFIG], { capture: true });
  process.stdout.write(output);

  const match = output.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i);
  const subdomain = await ensureSubdomain(accountId).catch(() => '');
  const url = match?.[0]?.replace(/\/$/, '') ?? (subdomain ? `https://${WORKER_NAME}.${subdomain}.workers.dev` : '');

  if (url) {
    writeFileSync(`${studioDir}.deployed-url`, `${url}\n`);
    console.log(`6/6  checking ${url}/healthz`);
    const health = await fetchWithRetry(`${url}/healthz`);
    if (health?.ok) {
      console.log(`     healthy · version ${health.version}`);
      const status = await fetch(`${url}/api/auth/status`).then((response) => response.json()).catch(() => null);
      if (status?.needsSetup) console.log('     the studio is waiting for its first owner: open the URL and create it');
      else if (status) console.log(`     ${status.users} account(s) already exist`);
    } else {
      console.warn('     the health probe did not answer yet — the first request after a cold deploy can take a minute');
    }
    console.log(`\nAMIN CONFIG STUDIO: ${url}`);
  } else {
    console.warn('     deployed, but the address could not be read from the output');
  }
}

main().catch((error) => {
  console.error(`\ndeploy failed: ${error.message}`);
  process.exitCode = 1;
});
