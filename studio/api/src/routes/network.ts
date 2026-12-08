/**
 * The Network Lab.
 *
 * Everything here either talks to a public DNS-over-HTTPS resolver, fetches a URL the user named, or does arithmetic
 * locally. No DPI evasion, no traffic disguising — this is a diagnostics bench, not a circumvention tool.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../lib/env';
import { requireAuth } from '../lib/auth';
import { describe, split, contains, summarize, analyse } from '../lib/cidr';
import { parseCertificate } from '../lib/x509';
import { rateLimit } from '../lib/db';

export const networkRoutes = new Hono<AppEnv>();

const RESOLVERS = [
  { name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query' },
  { name: 'Google', url: 'https://dns.google/resolve' },
  { name: 'Quad9', url: 'https://dns.quad9.net:5053/dns-query' },
];

type DohAnswer = { name: string; type: number; TTL: number; data: string };

const typeName = (code: number): string =>
  ({ 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 35: 'NAPTR', 43: 'DS', 46: 'RRSIG', 48: 'DNSKEY', 52: 'TLSA', 64: 'SVCB', 65: 'HTTPS', 99: 'SPF', 257: 'CAA' })[code] ?? String(code);

const guard = async (c: Context<AppEnv>, bucket: string, limit: number, window: number) => {
  const identity = c.get('user') as { id: number } | undefined;
  const result = await rateLimit(c.env.DB, `net:${bucket}:${identity?.id ?? 'anon'}`, limit, window);
  return result.allowed;
};

networkRoutes.use('*', requireAuth());

/* ------------------------------------------------------------------ DNS */

networkRoutes.get('/dns', async (c) => {
  const name = (c.req.query('name') ?? '').trim();
  const type = (c.req.query('type') ?? 'A').toUpperCase();
  if (!name) return c.json({ error: 'name is required' }, 400);
  if (!/^[A-Za-z0-9_.-]{1,253}$/.test(name)) return c.json({ error: 'that is not a valid hostname' }, 400);
  const code = ({ A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28, SRV: 33, CAA: 257 } as Record<string, number>)[type] ?? 1;
  if (!(await guard(c, 'dns', 60, 60))) return c.json({ error: 'too many lookups — wait a minute' }, 429);

  const results = await Promise.all(
    RESOLVERS.map(async (resolver) => {
      const started = Date.now();
      try {
        const url = `${resolver.url}?name=${encodeURIComponent(name)}&type=${type}`;
        const response = await fetch(url, { headers: { accept: 'application/dns-json' } });
        const body = (await response.json()) as { Status?: number; Answer?: DohAnswer[]; Authority?: DohAnswer[] };
        const answers = (body.Answer ?? []).map((answer) => ({ name: answer.name, ttl: answer.TTL, type: typeName(answer.type), data: answer.data }));
        return {
          resolver: resolver.name,
          ok: response.ok && (body.Status ?? 0) === 0,
          status: body.Status ?? 0,
          answers,
          ms: Date.now() - started,
          error: (body.Status ?? 0) === 3 ? 'NXDOMAIN — the name does not exist' : (body.Status ?? 0) !== 0 ? `resolver status ${body.Status}` : null,
        };
      } catch (error) {
        return { resolver: resolver.name, ok: false, status: null, answers: [], ms: Date.now() - started, error: (error as Error).message };
      }
    }),
  );

  const sets = results.filter((result) => result.ok).map((result) => JSON.stringify(result.answers.map((answer) => answer.data).sort()));
  const agreed = sets.length > 0 && sets.every((entry) => entry === sets[0]);
  return c.json({
    name,
    type,
    resolvers: results,
    propagation: {
      agreed,
      reachable: results.filter((result) => result.ok).length,
      total: results.length,
      note: agreed ? 'Every resolver returned the same answer set.' : 'Resolvers disagree — a change may still be propagating, or a split-horizon setup is in effect.',
    },
    checkedAt: Date.now(),
  });
});

/* ------------------------------------------------------------------ HTTP + headers */

const SECURITY_HEADERS: Array<{ header: string; good: (value: string) => boolean; why: string }> = [
  { header: 'strict-transport-security', good: (value) => /max-age=\d{5,}/i.test(value), why: 'HSTS keeps browsers on HTTPS for a year or more.' },
  { header: 'content-security-policy', good: (value) => value.length > 0 && !/unsafe-eval/i.test(value), why: 'A CSP limits what injected script can do.' },
  { header: 'x-content-type-options', good: (value) => /nosniff/i.test(value), why: 'Stops MIME sniffing turning uploads into scripts.' },
  { header: 'x-frame-options', good: (value) => /deny|sameorigin/i.test(value), why: 'Blocks clickjacking in an iframe.' },
  { header: 'referrer-policy', good: (value) => /strict-origin|no-referrer|same-origin/i.test(value), why: 'Keeps URLs (and their tokens) out of third-party logs.' },
  { header: 'permissions-policy', good: (value) => value.length > 0, why: 'Turns off browser features the page does not need.' },
];

networkRoutes.post('/headers/inspect', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const target = String(body.url ?? '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(target)) return c.json({ error: 'provide a full http(s) URL' }, 400);
  if (!(await guard(c, 'http', 40, 60))) return c.json({ error: 'too many requests — wait a minute' }, 429);

  const chain: Array<{ url: string; status: number; location: string | null; ms: number }> = [];
  let current = target;
  let response: Response | null = null;
  const started = Date.now();
  try {
    for (let hop = 0; hop < 6; hop++) {
      const hopStart = Date.now();
      response = await fetch(current, { method: 'GET', redirect: 'manual', headers: { 'user-agent': 'amin-config-studio/1.0 (+diagnostics)' } });
      chain.push({ url: current, status: response.status, location: response.headers.get('location'), ms: Date.now() - hopStart });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        current = new URL(location, current).toString();
        continue;
      }
      break;
    }
  } catch (error) {
    return c.json({ error: `could not reach the URL: ${(error as Error).message}` }, 502);
  }

  const final = response!;
  const headers: Record<string, string> = {};
  final.headers.forEach((value, key) => {
    headers[key] = value;
  });

  const audit = SECURITY_HEADERS.map((rule) => {
    const value = headers[rule.header] ?? '';
    return { header: rule.header, present: Boolean(value), value, ok: value ? rule.good(value) : false, why: rule.why };
  });

  const cookies = String(headers['set-cookie'] ?? '');
  const cookieFlags = {
    secure: /;\s*secure/i.test(cookies) || !cookies,
    httpOnly: /;\s*httponly/i.test(cookies) || !cookies,
    sameSite: /;\s*samesite=/i.test(cookies) || !cookies,
  };

  return c.json({
    url: target,
    finalUrl: current,
    status: final.status,
    statusText: final.statusText,
    totalMs: Date.now() - started,
    chain,
    headers,
    audit,
    score: Math.round((audit.filter((entry) => entry.ok).length / audit.length) * 100),
    cookies: cookieFlags,
    cors: {
      allowOrigin: headers['access-control-allow-origin'] ?? null,
      allowCredentials: headers['access-control-allow-credentials'] ?? null,
      wildcard: headers['access-control-allow-origin'] === '*',
    },
    cache: {
      control: headers['cache-control'] ?? null,
      age: headers['age'] ?? null,
      cfCacheStatus: headers['cf-cache-status'] ?? null,
      etag: headers['etag'] ?? null,
    },
    server: headers['server'] ?? null,
    poweredBy: headers['x-powered-by'] ?? null,
  });
});

/** Audit a header set the user pasted, without touching the network. */
networkRoutes.post('/headers/audit', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const raw: Record<string, string> = body.headers && typeof body.headers === 'object' ? body.headers : {};
  const lower: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) lower[key.toLowerCase()] = String(value);
  const audit = SECURITY_HEADERS.map((rule) => {
    const value = lower[rule.header] ?? '';
    return { header: rule.header, present: Boolean(value), value, ok: value ? rule.good(value) : false, why: rule.why };
  });
  return c.json({ audit, score: Math.round((audit.filter((entry) => entry.ok).length / audit.length) * 100) });
});

/* ------------------------------------------------------------------ TLS */

networkRoutes.post('/tls/parse', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = parseCertificate(String(body.pem ?? ''));
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  return c.json({ certificate: parsed.certificate });
});

/* ------------------------------------------------------------------ addresses */

networkRoutes.get('/cidr', async (c) => {
  const cidr = (c.req.query('cidr') ?? '').trim();
  if (!cidr) return c.json({ error: 'cidr is required' }, 400);
  const base = describe(cidr);
  if (!base) return c.json({ error: 'that is not a valid IPv4/IPv6 address or CIDR block' }, 400);
  const newPrefix = c.req.query('split') ? Number(c.req.query('split')) : null;
  const count = c.req.query('count') ? Number(c.req.query('count')) : 8;
  return c.json({
    subnet: base,
    split: newPrefix !== null ? { prefix: newPrefix, subnets: split(cidr, newPrefix, count) } : null,
    binary: base.version === 4
      ? {
          network: base.network.split('.').map((octet) => Number(octet).toString(2).padStart(8, '0')).join(' '),
          mask: base.netmask.split('.').map((octet) => Number(octet).toString(2).padStart(8, '0')).join(' '),
        }
      : null,
  });
});

networkRoutes.post('/cidr/check', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const subnet = String(body.subnet ?? '');
  const address = String(body.address ?? '');
  const inside = contains(subnet, address);
  const described = describe(subnet);
  if (!described) return c.json({ error: 'invalid subnet' }, 400);
  return c.json({ subnet: described.cidr, address, inside, version: described.version });
});

networkRoutes.post('/cidr/summarize', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const first = String(body.first ?? '');
  const last = String(body.last ?? '');
  const cidrs = summarize(first, last);
  if (!cidrs.length) return c.json({ error: 'provide a valid first and last address of the same family' }, 400);
  return c.json({ cidrs, count: cidrs.length, analysis: analyse(cidrs) });
});

/* ------------------------------------------------------------------ diagnostics */

networkRoutes.get('/diagnostics', async (c) => {
  const host = (c.req.query('host') ?? '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!host) return c.json({ error: 'host is required' }, 400);
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) return c.json({ error: 'that is not a valid hostname' }, 400);
  if (!(await guard(c, 'diag', 20, 60))) return c.json({ error: 'too many diagnostics — wait a minute' }, 429);

  const checks: Array<{ id: string; label: string; ok: boolean; detail: string; ms?: number }> = [];

  const lookup = async (type: string) => {
    const started = Date.now();
    try {
      const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: 'application/dns-json' } });
      const body = (await response.json()) as { Answer?: DohAnswer[] };
      return { ok: (body.Answer ?? []).length > 0, answers: (body.Answer ?? []).map((answer) => `${typeName(answer.type)} ${answer.data}`), ms: Date.now() - started };
    } catch (error) {
      return { ok: false, answers: [] as string[], ms: Date.now() - started, error: (error as Error).message };
    }
  };

  const [a, aaaa] = await Promise.all([lookup('A'), lookup('AAAA')]);
  checks.push({ id: 'dns-a', label: 'IPv4 address (A)', ok: a.ok, detail: a.ok ? a.answers.join(', ') : 'no A record', ms: a.ms });
  checks.push({ id: 'dns-aaaa', label: 'IPv6 address (AAAA)', ok: aaaa.ok, detail: aaaa.ok ? aaaa.answers.join(', ') : 'no AAAA record — IPv6 clients fall back to IPv4', ms: aaaa.ms });

  const started = Date.now();
  try {
    const response = await fetch(`https://${host}`, { method: 'GET', redirect: 'follow', headers: { 'user-agent': 'amin-config-studio/1.0 (+diagnostics)' } });
    const ms = Date.now() - started;
    checks.push({ id: 'https', label: 'HTTPS reachable', ok: response.ok || response.status < 500, detail: `${response.status} ${response.statusText}`, ms });
    const hsts = response.headers.get('strict-transport-security');
    checks.push({ id: 'hsts', label: 'HSTS enabled', ok: Boolean(hsts && /max-age=\d{4,}/i.test(hsts)), detail: hsts ?? 'no Strict-Transport-Security header' });
    const powered = response.headers.get('x-powered-by');
    checks.push({ id: 'banner', label: 'No version banner', ok: !powered, detail: powered ? `X-Powered-By: ${powered}` : 'the server does not advertise its stack' });
    const csp = response.headers.get('content-security-policy');
    checks.push({ id: 'csp', label: 'Content-Security-Policy', ok: Boolean(csp), detail: csp ?? 'no CSP header' });
  } catch (error) {
    checks.push({ id: 'https', label: 'HTTPS reachable', ok: false, detail: `request failed: ${(error as Error).message}`, ms: Date.now() - started });
  }

  try {
    const plain = await fetch(`http://${host}`, { method: 'GET', redirect: 'manual' });
    const location = plain.headers.get('location') ?? '';
    checks.push({
      id: 'redirect',
      label: 'HTTP redirects to HTTPS',
      ok: plain.status >= 300 && plain.status < 400 && location.startsWith('https://'),
      detail: location ? `${plain.status} → ${location}` : `HTTP answered ${plain.status} without redirecting`,
    });
  } catch {
    checks.push({ id: 'redirect', label: 'HTTP redirects to HTTPS', ok: true, detail: 'port 80 is closed, which is fine' });
  }

  const passed = checks.filter((check) => check.ok).length;
  return c.json({ host, checks, passed, total: checks.length, score: Math.round((passed / checks.length) * 100) });
});
