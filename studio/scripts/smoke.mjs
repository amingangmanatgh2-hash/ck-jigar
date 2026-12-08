#!/usr/bin/env node
/**
 * End-to-end smoke test against a running studio.
 *
 *   node studio/scripts/smoke.mjs                         http://127.0.0.1:8787 (wrangler dev)
 *   BASE_URL=https://studio.example.com node studio/scripts/smoke.mjs
 *
 * It creates a throwaway account (or signs in with SMOKE_EMAIL/SMOKE_PASSWORD), exercises every route group, and
 * exits non-zero on the first broken promise. Nothing is mocked: this is the real Worker against a real database.
 */
const BASE = (process.env.BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const EMAIL = process.env.SMOKE_EMAIL ?? `smoke-${Date.now()}@example.com`;
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'smoke-password-123';

let cookie = '';
let csrf = '';
const failures = [];
const passes = [];

const call = async (method, path, body, extraHeaders = {}) => {
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  const response = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  return { status: response.status, body: json, headers: response.headers };
};

const check = (name, condition, detail = '') => {
  if (condition) {
    passes.push(name);
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

const section = (title) => console.log(`\n${title}`);

const run = async () => {
  console.log(`AMIN CONFIG STUDIO smoke test → ${BASE}`);

  section('health');
  const health = await call('GET', '/healthz');
  check('healthz answers ok', health.status === 200 && health.body.ok === true, JSON.stringify(health.body).slice(0, 120));

  section('auth');
  const status = await call('GET', '/api/auth/status');
  check('status reports the instance', status.status === 200 && typeof status.body.needsSetup === 'boolean');
  const unauth = await call('GET', '/api/stats');
  check('stats require a session', unauth.status === 401, `got ${unauth.status}`);

  if (status.body.needsSetup) {
    const setup = await call('POST', '/api/auth/setup', { email: EMAIL, password: PASSWORD, name: 'Smoke Owner' });
    check('setup creates the owner', setup.status === 201 && setup.body.user?.role === 'owner', JSON.stringify(setup.body).slice(0, 160));
    csrf = setup.body.csrf;
  } else {
    const adminEmail = process.env.ADMIN_EMAIL ?? EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD ?? PASSWORD;
    const login = await call('POST', '/api/auth/login', { email: adminEmail, password: adminPassword });
    check('login succeeds', login.status === 200, `${JSON.stringify(login.body).slice(0, 160)} — set ADMIN_EMAIL and ADMIN_PASSWORD to sign in to an instance that already has an owner`);
    if (login.status !== 200) {
      console.log('\nThis instance already has an owner. Re-run with:');
      console.log('  ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=… node studio/scripts/smoke.mjs\n');
      process.exitCode = 1;
      return;
    }
    csrf = login.body.csrf;
  }
  check('a CSRF token was issued', typeof csrf === 'string' && csrf.length > 10);
  const me = await call('GET', '/api/auth/me');
  check('me returns the signed-in user', me.status === 200 && typeof me.body.user?.id === 'number', JSON.stringify(me.body).slice(0, 120));

  const savedCsrf = csrf;
  csrf = '';
  const noCsrf = await call('POST', '/api/configurations', { name: 'csrf probe', format: 'json', body: '{}' });
  check('a write without a CSRF token is refused', noCsrf.status === 403, `got ${noCsrf.status}`);
  csrf = savedCsrf;

  section('engine');
  const formats = await call('GET', '/api/formats');
  check('28 formats are registered', formats.body.count === 28, `got ${formats.body.count}`);
  check('10 data formats and 18 generators', formats.body.dataFormats === 10 && formats.body.generators === 18);

  const generated = await call('POST', '/api/generate', {
    format: 'nginx',
    input: { serverName: 'smoke.example.com', upstream: '127.0.0.1:8080', tls: true, gzip: true, rateLimit: true, securityHeaders: true },
  });
  check('nginx generation returns a file', generated.status === 200 && generated.body.text.includes('server_name smoke.example.com'));

  const validated = await call('POST', '/api/validate', {
    format: 'json',
    text: '{\n  "name": "api",\n  "password": "plaintext-secret-value",\n  "url": "http://example.com"\n}',
  });
  check('validation finds the plaintext secret', validated.status === 200 && validated.body.findings.some((finding) => finding.id.startsWith('plaintext-secret')));
  check('validation scores the document', typeof validated.body.score === 'number' && validated.body.score < 100);

  const converted = await call('POST', '/api/convert', { from: 'json', to: 'yaml', text: '{"a":1,"b":{"c":2}}' });
  check('json → yaml conversion', converted.status === 200 && converted.body.text.includes('a: 1'));

  const diff = await call('POST', '/api/diff', { left: 'a\nb\n', right: 'a\nc\n', format: 'json' });
  check('diff counts the change', diff.status === 200 && diff.body.added === 1 && diff.body.removed === 1);

  const explained = await call('POST', '/api/explain', { format: 'json', text: '{"a":1}', lang: 'en' });
  check('explain answers (offline is fine)', explained.status === 200 && Array.isArray(explained.body.summary) && explained.body.summary.length > 0);

  section('workspace');
  const project = await call('POST', '/api/projects', { name: `smoke project ${Date.now()}`, format: 'json' });
  check('project created', project.status === 201 && project.body.project?.id > 0, JSON.stringify(project.body).slice(0, 160));
  const projectId = project.body.project?.id;

  const config = await call('POST', '/api/configurations', { name: 'smoke config', format: 'json', body: '{\n  "a": 1\n}', projectId });
  check('configuration created', config.status === 201 && config.body.configuration?.id > 0);
  const configId = config.body.configuration?.id;

  const updated = await call('PUT', `/api/configurations/${configId}`, { body: '{\n  "a": 2\n}', message: 'second value' });
  check('update writes a new version', updated.status === 200 && updated.body.version === 2, JSON.stringify(updated.body).slice(0, 160));

  const versions = await call('GET', `/api/configurations/${configId}/versions`);
  check('two versions are stored', versions.body.versions?.length === 2);

  const restored = await call('POST', `/api/configurations/${configId}/restore/1`);
  check('restore brings back version 1', restored.status === 200 && JSON.parse(restored.body.body).a === 1);

  const configValidate = await call('POST', `/api/configurations/${configId}/validate`, {});
  check('a configuration can be validated and stored', configValidate.status === 200 && typeof configValidate.body.score === 'number');

  const profile = await call('POST', '/api/profiles', {
    name: 'smoke wireguard',
    kind: 'wireguard',
    body: '[Interface]\nPrivateKey = aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ABCD=\nAddress = 10.66.66.2/32\n',
  });
  check('connection profile created', profile.status === 201 && profile.body.secrets >= 1);
  const profileRead = await call('GET', `/api/profiles/${profile.body.id}`);
  check('profile is redacted by default', profileRead.status === 200 && profileRead.body.redacted === true && !profileRead.body.profile.body.includes('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789ABCD='));

  const backup = await call('POST', '/api/backups', { kind: 'full' });
  check('backup created', backup.status === 201 && backup.body.size > 10);
  const backupRestore = await call('POST', `/api/backups/${backup.body.id}/restore`);
  check('backup restores configurations', backupRestore.status === 200 && backupRestore.body.restored >= 1);

  section('automation');
  const automation = await call('POST', '/api/automations', {
    name: 'smoke automation',
    trigger: 'webhook',
    actions: [{ type: 'validate', format: 'json', text: '{"ok":true}' }, { type: 'notify', message: 'smoke run' }],
  });
  check('automation created with a webhook secret', automation.status === 201 && typeof automation.body.webhookSecret === 'string');
  const automationId = automation.body.id;
  const secret = automation.body.webhookSecret;

  if (!secret) {
    check('the webhook secret is available', false, 'the automation was not created');
    return;
  }
  const body = JSON.stringify({ event: 'push' });
  const signature = await (async () => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  })();
  const hook = await fetch(`${BASE}/api/webhooks/${automationId}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-signature': `sha256=${signature}` }, body });
  const hookBody = await hook.json();
  check('signed webhook runs the automation', hook.status === 200 && hookBody.status === 'success', JSON.stringify(hookBody).slice(0, 200));

  const badHook = await fetch(`${BASE}/api/webhooks/${automationId}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-signature': 'deadbeef' }, body });
  check('an unsigned webhook is rejected', badHook.status === 401, `got ${badHook.status}`);

  const runs = await call('GET', `/api/automations/${automationId}/runs`);
  check('the run log recorded both attempts', runs.status === 200 && runs.body.runs.length >= 2);

  const scheduled = await call('POST', '/api/automations', { name: 'smoke schedule', trigger: 'schedule', cron: '*/15 * * * *', actions: [{ type: 'notify', message: 'tick' }] });
  check('a cron schedule is accepted', scheduled.status === 201 && scheduled.body.nextRuns.length === 3);
  const badCron = await call('POST', '/api/automations', { name: 'bad', trigger: 'schedule', cron: '99 * * * *', actions: [] });
  check('an invalid cron is refused', badCron.status === 400);

  section('network lab');
  const cidr = await call('GET', '/api/network/cidr?cidr=10.20.30.40/22&split=24&count=4');
  check('cidr maths', cidr.status === 200 && cidr.body.subnet.network === '10.20.28.0' && cidr.body.split.subnets.length === 4, JSON.stringify(cidr.body.subnet ?? {}).slice(0, 120));
  const check1 = await call('POST', '/api/network/cidr/check', { subnet: '10.0.0.0/8', address: '10.1.2.3' });
  check('containment check', check1.status === 200 && check1.body.inside === true);
  const summarize1 = await call('POST', '/api/network/cidr/summarize', { first: '10.0.0.1', last: '10.0.0.6' });
  check('range summarisation', summarize1.status === 200 && summarize1.body.cidrs.length === 4);

  const headerAudit = await call('POST', '/api/network/headers/audit', { headers: { 'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff' } });
  check('header audit scores what it is given', headerAudit.status === 200 && headerAudit.body.score > 0 && headerAudit.body.score < 100);

  const cert = await call('POST', '/api/network/tls/parse', {
    pem: '-----BEGIN CERTIFICATE-----\nMIIDmDCCAoCgAwIBAgIUIYjJ/qIOlZDiAvMUQx3etjUbLe8wDQYJKoZIhvcNAQEL\n-----END CERTIFICATE-----',
  });
  check('a truncated certificate is refused honestly', cert.status === 400, `got ${cert.status}`);

  section('cloudflare');
  const accounts = await call('GET', '/api/cloudflare/accounts');
  check('account list never contains a token', accounts.status === 200 && !JSON.stringify(accounts.body).match(/token_cipher/));
  const badToken = await call('POST', '/api/cloudflare/accounts', { name: 'nope', token: 'short', accountId: 'abc' });
  check('a short token is refused before any API call', badToken.status === 400);

  section('admin');
  const stats = await call('GET', '/api/stats');
  check('dashboard stats are real numbers', stats.status === 200 && stats.body.stats.configurations >= 1 && stats.body.stats.templates >= 10, JSON.stringify(stats.body.stats ?? {}).slice(0, 160));
  const templates = await call('GET', '/api/templates');
  check('template marketplace is seeded', templates.status === 200 && templates.body.templates.length >= 10);
  const install = await call('POST', `/api/templates/${templates.body.templates[0].slug}/install`, {});
  check('a template installs as a configuration', install.status === 201 && install.body.id > 0);
  const auditLog = await call('GET', '/api/admin/audit?limit=20');
  check('audit log records the session', auditLog.status === 200 && auditLog.body.entries.length > 5);
  const healthCheck = await call('GET', '/api/admin/health');
  check('admin health reports the database', healthCheck.status === 200 && healthCheck.body.db.ok === true);
  const exportAll = await call('GET', '/api/admin/export');
  check('export contains the workspace', exportAll.status === 200 && exportAll.body.configurations.length >= 2);
  const plugins = await call('GET', '/api/admin/plugins');
  check('built-in plugins are registered', plugins.status === 200 && plugins.body.plugins.length >= 2);

  section('sign out');
  const logout = await call('POST', '/api/auth/logout', {});
  check('logout succeeds', logout.status === 200);
  const afterLogout = await call('GET', '/api/stats');
  check('the session is gone after logout', afterLogout.status === 401, `got ${afterLogout.status}`);

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.log(`  ✗ ${failure}`);
    process.exitCode = 1;
  }
};

run().catch((error) => {
  console.error('smoke test crashed:', error);
  process.exitCode = 1;
});
