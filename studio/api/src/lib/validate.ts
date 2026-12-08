/**
 * The validation engine.
 *
 * Two independent halves:
 *   1. syntax — can this document be read at all (and if not, which line broke it);
 *   2. security — text-level rules for the things that keep showing up in production incidents: plaintext secrets,
 *      `http://`, wildcard CORS, `ssl off`, privileged containers, root users, weak TLS, world-open ports.
 *
 * Rules run on the text, so they work for generated files (nginx, Dockerfile, …) exactly as they do for JSON.
 */
import { parseData, type DataFormatId } from './formats-data';
import { findSecrets } from './redact';
import { generateFile, dataFormat, formatById } from './formats';

export type Level = 'error' | 'warning' | 'info' | 'security';

export type Finding = {
  id: string;
  level: Level;
  message: string;
  detail?: string;
  line?: number;
  fix?: string;
};

type Rule = {
  id: string;
  level: Level;
  pattern: RegExp;
  message: string;
  detail?: string;
  fix?: string;
  /** a rule that should fire only when the pattern is *absent* */
  absent?: boolean;
  /** restrict to formats (by id or group) */
  only?: string[];
};

const RULES: Rule[] = [
  {
    id: 'plaintext-secret',
    level: 'security',
    pattern: /(password|secret|token|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?[A-Za-z0-9_\-+/=]{8,}/i,
    message: 'A secret appears in plaintext in this configuration.',
    detail: 'Configuration files get committed, copied to laptops and pasted into tickets. Keep secrets in Worker secrets, an env file outside git, or a secret manager, and reference them instead.',
    fix: 'Replace the literal with a reference such as ${PASSWORD} or an environment variable name.',
  },
  {
    id: 'plaintext-secret-var',
    level: 'security',
    pattern: /set\s+\$(password|secret|token|api_?key)\s+["']?\S+/i,
    message: 'A secret is assigned inside the server configuration itself.',
    fix: 'Read it from an environment file or a secret store and reference the variable instead.',
  },
  {
    id: 'private-key-block',
    level: 'security',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    message: 'A private key is embedded in this file.',
    fix: 'Store the key as a secret and mount or inject it at runtime.',
  },
  {
    id: 'insecure-http',
    level: 'security',
    pattern: /\bhttp:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i,
    message: 'A plain http:// URL is used for a remote host.',
    fix: 'Use https:// — plaintext HTTP leaks credentials and content in transit.',
  },
  {
    id: 'cors-wildcard',
    level: 'security',
    pattern: /(access-control-allow-origin\s*[:=]\s*["']?\*|add_header\s+Access-Control-Allow-Origin\s+["']?\*|allowedOrigins?\s*[:=]\s*\[?\s*["']\*["']|origins?\s*[:=]\s*\[?\s*["']\*["'])/i,
    message: 'CORS is open to every origin ("*").',
    detail: 'With credentials allowed, a wildcard origin is refused by browsers — but when credentials are off it lets any site read authenticated-by-header responses.',
    fix: 'List the exact origins that need access.',
  },
  {
    id: 'tls-verify-off',
    level: 'security',
    pattern: /(ssl_verify\s+off|insecure_skip_verify\s*[:=]?\s*true|verify\s*[:=]\s*(false|none)|rejectUnauthorized\s*[:=]\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*["']?0)/i,
    message: 'TLS certificate verification is disabled.',
    fix: 'Trust the certificate authority instead of skipping verification.',
  },
  {
    id: 'nginx-ssl-off',
    level: 'security',
    pattern: /listen\s+80\b(?!\s+default_server\s*;)/i,
    message: 'This server listens on port 80 — check that traffic is redirected to HTTPS.',
    fix: 'Add `return 301 https://$host$request_uri;` for the port-80 server block.',
  },
  {
    id: 'weak-tls',
    level: 'security',
    pattern: /(ssl_protocols[^;]*\b(?:SSLv3|TLSv1(?!\.\d)|TLSv1\.1(?!\d))\b|ssl_ciphers[^;]*(?:RC4|DES|3DES|MD5|NULL))/i,
    message: 'A weak TLS protocol or cipher is enabled.',
    fix: 'Use `ssl_protocols TLSv1.2 TLSv1.3;` and a modern cipher list.',
  },
  {
    id: 'docker-root',
    level: 'security',
    pattern: /^\s*USER\s+root\s*$/im,
    message: 'The container runs as root.',
    fix: 'Create an unprivileged user and `USER` it before CMD.',
  },
  {
    id: 'docker-privileged',
    level: 'security',
    pattern: /privileged\s*:\s*true|--privileged\b/i,
    message: 'A privileged container is requested.',
    fix: 'Drop privileged mode; add only the specific capabilities needed.',
  },
  {
    id: 'latest-tag',
    level: 'warning',
    pattern: /^\s*image\s*:\s*\S+:latest\s*$|^\s*FROM\s+\S+:latest\b/im,
    message: 'An image uses the `latest` tag.',
    fix: 'Pin a version or digest so a rebuild is reproducible.',
  },
  {
    id: 'host-network',
    level: 'warning',
    pattern: /network_mode\s*:\s*["']?host|hostNetwork\s*:\s*true/i,
    message: 'The container shares the host network namespace.',
    fix: 'Publish only the ports you need instead of using host networking.',
  },
  {
    id: 'world-open-admin',
    level: 'security',
    pattern: /(0\.0\.0\.0\/0|::\/0)[^\n]{0,80}(22|3389|5432|3306|6379|27017)\b/i,
    message: 'An administrative or database port is open to the entire internet.',
    fix: 'Restrict the source range to a bastion or a private network.',
  },
  {
    id: 'ssh-password-auth',
    level: 'warning',
    pattern: /PasswordAuthentication\s+yes/i,
    message: 'SSH password authentication is enabled.',
    fix: 'Prefer keys and set `PasswordAuthentication no`.',
  },
  {
    id: 'permit-root',
    level: 'warning',
    pattern: /PermitRootLogin\s+yes/i,
    message: 'root may log in over SSH.',
    fix: 'Use `PermitRootLogin prohibit-password`.',
  },
  {
    id: 'chmod-777',
    level: 'warning',
    pattern: /\bchmod\s+(-R\s+)?777\b/,
    message: 'A path is made world-writable (777).',
    fix: 'Grant the narrowest permissions that work (644 for files, 755 for directories that must be traversed).',
  },
  {
    id: 'no-rate-limit',
    level: 'info',
    pattern: /limit_req_zone|rate_limit|ratelimit/i,
    message: 'No rate limiting is configured.',
    fix: 'Add a limit on the login and API routes; it is the cheapest defence against credential stuffing.',
    absent: true,
  },
  {
    id: 'no-security-headers',
    level: 'info',
    pattern: /strict-transport-security|X-Frame-Options|Content-Security-Policy|add_header\s+Strict-Transport/i,
    message: 'No security headers are set.',
    fix: 'Add HSTS, X-Content-Type-Options, X-Frame-Options and a Content-Security-Policy.',
    absent: true,
    only: ['nginx', 'caddy', 'apache'],
  },
  {
    id: 'server-tokens',
    level: 'info',
    pattern: /server_tokens\s+on|ServerTokens\s+(Full|OS|Minor)/i,
    message: 'The server advertises its version.',
    fix: 'Set `server_tokens off;` (nginx) or `ServerTokens Prod` (Apache).',
  },
];

const lineOf = (text: string, index: number): number => text.slice(0, Math.max(0, index)).split('\n').length;

export type ValidationReport = {
  ok: boolean;
  format: string;
  syntax: { ok: boolean; error?: string; line?: number; warnings?: string[] };
  findings: Finding[];
  counts: Record<Level, number>;
  score: number;
  summary: string;
};

const emptyCounts = (): Record<Level, number> => ({ error: 0, warning: 0, info: 0, security: 0 });

/** Run the syntax check (for data formats) plus every security rule. */
export function validateDocument(formatId: string, text: string): ValidationReport {
  const entry = formatById(formatId);
  const findings: Finding[] = [];
  let syntax: ValidationReport['syntax'] = { ok: true, warnings: [] };

  if (!entry) {
    return {
      ok: false,
      format: formatId,
      syntax: { ok: false, error: `unknown format "${formatId}"`, warnings: [] },
      findings: [],
      counts: emptyCounts(),
      score: 0,
      summary: `Unknown format: ${formatId}`,
    };
  }

  const data = dataFormat(formatId);
  if (data) {
    const parsed = parseData(data as DataFormatId, text);
    if (parsed.ok) syntax = { ok: true, warnings: parsed.warnings ?? [] };
    else {
      syntax = { ok: false, error: parsed.error, line: parsed.line, warnings: [] };
      findings.push({ id: 'syntax', level: 'error', message: parsed.error, line: parsed.line, fix: 'Fix the syntax error above; the rest of the checks need a readable document.' });
    }
  } else if (!text.trim()) {
    syntax = { ok: false, error: 'The generated document is empty.' };
  }

  for (const secret of findSecrets(text)) {
    findings.push({
      id: `secret:${secret.kind}`,
      level: 'security',
      message: `Secret material detected (${secret.kind}): ${secret.preview}`,
      line: lineOf(text, secret.index),
      fix: 'Move the value into a secret store and reference it.',
    });
  }

  const applicability = [formatId, entry.group];
  for (const rule of RULES) {
    if (rule.only && !rule.only.includes(formatId)) continue;
    if (applicability.includes('data') && rule.absent && !RULE_APPLIES_TO_DATA.has(rule.id)) {
      // "missing rate limit" style rules only make sense for server configs, not for a JSON blob
      continue;
    }
    const match = text.match(rule.pattern);
    if (rule.absent) {
      if (!match) findings.push({ id: rule.id, level: rule.level, message: rule.message, fix: rule.fix });
      continue;
    }
    if (match) {
      const index = match.index ?? 0;
      findings.push({
        id: rule.id,
        level: rule.level,
        message: rule.message,
        detail: rule.detail,
        fix: rule.fix,
        line: lineOf(text, index),
      });
    }
  }

  const deduped = dedupe(findings);
  const counts = emptyCounts();
  for (const finding of deduped) counts[finding.level]++;

  const penalty = counts.security * 12 + counts.error * 15 + counts.warning * 4 + counts.info * 1;
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const ok = syntax.ok && counts.error === 0;

  const summary = !syntax.ok
    ? `Syntax error${syntax.line ? ` on line ${syntax.line}` : ''}`
    : counts.security
      ? `${counts.security} security issue${counts.security === 1 ? '' : 's'}`
      : counts.warning
        ? `${counts.warning} warning${counts.warning === 1 ? '' : 's'}`
        : 'Clean';

  return { ok, format: formatId, syntax, findings: deduped, counts, score, summary };
}

const RULE_APPLIES_TO_DATA = new Set(['plaintext-secret', 'private-key-block', 'insecure-http', 'cors-wildcard', 'tls-verify-off', 'chmod-777']);

function dedupe(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const finding of findings) {
    const key = `${finding.id}:${finding.line ?? 0}:${finding.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(finding);
  }
  return out.sort((a, b) => levelRank(b.level) - levelRank(a.level) || (a.line ?? 0) - (b.line ?? 0));
}

const levelRank = (level: Level): number => (level === 'error' ? 3 : level === 'security' ? 2 : level === 'warning' ? 1 : 0);

/** Validate a generator's form input before anything is written. */
export function validateInput(formatId: string, input: Record<string, unknown>) {
  const result = generateFile(formatId, input);
  if (!result.ok) {
    return {
      ok: false,
      issues: result.issues,
      findings: result.issues.map<Finding>((issue) => ({ id: 'input', level: issue.level === 'error' ? 'error' : 'warning', message: issue.message, detail: issue.path })),
      text: '',
    };
  }
  const report = validateDocument(formatId, result.text);
  return { ok: report.ok, issues: result.issues, findings: report.findings, text: result.text, report };
}
