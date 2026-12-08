/**
 * Secret handling for connection configurations.
 *
 * The studio never ships a private key to the browser and never logs one. Text that leaves the API is passed through
 * `redactText`, which masks key material, tokens and passwords while keeping the structure readable.
 */

export const MASK = '«redacted»';

const SENSITIVE_KEY = /(pass(word|phrase)?|secret|token|private[_-]?key|preshared|psk|api[_-]?key|auth(?:orization)?|credential|cookie|session|client[_-]?secret|access[_-]?key)/i;

const VALUE_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { label: 'cloudflare-token', pattern: /\b[A-Za-z0-9_-]{40}\b/g },
  { label: 'bearer', pattern: /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi },
  { label: 'basic-auth', pattern: /(Basic\s+)[A-Za-z0-9+/=]{8,}/gi },
  { label: 'url-userinfo', pattern: /(:\/\/[^\s:/@]+:)[^\s@/]+@/g },
  { label: 'wireguard-key', pattern: /\b(PrivateKey|PresharedKey)\s*=\s*[A-Za-z0-9+/=]{40,}/g },
  { label: 'password-flag', pattern: /(--?password[= ]+)("[^"]*"|'[^']*'|\S+)/gi },
];

/** Mask secrets in free text (a WireGuard file, an SSH config, an env blob). */
export function redactText(input: string): { text: string; redactions: number } {
  let text = String(input ?? '');
  let redactions = 0;

  for (const { pattern } of VALUE_PATTERNS) {
    text = text.replace(pattern, (match, prefix?: string) => {
      redactions++;
      if (match.includes('BEGIN') && match.includes('PRIVATE KEY')) {
        return `-----BEGIN PRIVATE KEY-----\n${MASK}\n-----END PRIVATE KEY-----`;
      }
      if (typeof prefix === 'string' && prefix) return `${prefix}${MASK}`;
      if (/^--?password[= ]/i.test(match)) return `${prefix ?? ''}${MASK}`;
      if (/:/.test(match) && match.includes('://')) return `${prefix}${MASK}@`;
      return MASK;
    });
  }

  // key = value lines whose key looks sensitive
  text = text.split('\n').map((line) => {
    const match = line.match(/^(\s*["']?)([A-Za-z0-9_.\-[\]]+)(["']?\s*[:=]\s*)(.+?)(\s*,?)$/);
    if (!match) return line;
    const [, lead, key, operator, value, tail] = match;
    if (!SENSITIVE_KEY.test(key) || !value.trim() || value.includes(MASK)) return line;
    redactions++;
    const quoted = /^["'].*["']$/.test(value.trim());
    return `${lead}${key}${operator}${quoted ? `"${MASK}"` : MASK}${tail}`;
  }).join('\n');

  return { text, redactions };
}

/** Mask secrets inside a parsed object, returning a detached copy. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return MASK;
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key) && entry !== null && entry !== '' && typeof entry !== 'object') {
        out[key] = MASK;
        continue;
      }
      out[key] = redactValue(entry, depth + 1);
    }
    return out;
  }
  return value;
}

export type Finding = { kind: string; index: number; preview: string };

/** Find secrets without changing anything — used by the security linter and the "why is this red?" panel. */
export function findSecrets(input: string): Finding[] {
  const text = String(input ?? '');
  const findings: Finding[] = [];
  for (const { label, pattern } of VALUE_PATTERNS) {
    const scanner = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = scanner.exec(text)) !== null) {
      findings.push({ kind: label, index: match.index, preview: `${match[0].slice(0, 12)}…` });
      if (match.index === scanner.lastIndex) scanner.lastIndex++;
      if (findings.length > 200) return findings;
    }
  }
  return findings.sort((a, b) => a.index - b.index);
}

export const looksSensitive = (key: string): boolean => SENSITIVE_KEY.test(key);
