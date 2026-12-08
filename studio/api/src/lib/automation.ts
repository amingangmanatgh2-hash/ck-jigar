/**
 * The automation engine.
 *
 * Triggers: cron, incoming webhook (HMAC-signed), manual, and "config saved". Conditions are a tiny, explicit
 * predicate list evaluated against the run payload. Actions are a fixed vocabulary, resolved by the route layer —
 * nothing here can be made to run arbitrary code.
 */

export type CronSpec = { minute: number[]; hour: number[]; dayOfMonth: number[]; month: number[]; dayOfWeek: number[]; source: string };

const FIELDS: Array<{ name: keyof Omit<CronSpec, 'source'>; min: number; max: number }> = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dayOfWeek', min: 0, max: 6 },
];

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const substitute = (token: string, index: number): string => {
  const upper = token.toUpperCase();
  if (index === 3 && MONTHS.includes(upper)) return String(MONTHS.indexOf(upper) + 1);
  if (index === 4 && DAYS.includes(upper)) return String(DAYS.indexOf(upper));
  return token;
};

const expandField = (raw: string, min: number, max: number, index: number): number[] => {
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    const token = substitute(part.trim(), index);
    if (!token) throw new Error('empty cron field');
    const stepMatch = token.match(/^(\*|\d+(?:-\d+)?)\/(\d+)$/);
    if (stepMatch) {
      const step = Number(stepMatch[2]);
      if (step < 1) throw new Error(`bad step "${token}"`);
      const [start, end] = stepMatch[1] === '*'
        ? [min, max]
        : stepMatch[1].includes('-')
          ? stepMatch[1].split('-').map(Number)
          : [Number(stepMatch[1]), max];
      for (let value = start; value <= end; value += step) values.add(value);
      continue;
    }
    if (token === '*') {
      for (let value = min; value <= max; value++) values.add(value);
      continue;
    }
    const rangeMatch = token.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start > end) throw new Error(`reversed range "${token}"`);
      for (let value = start; value <= end; value++) values.add(value);
      continue;
    }
    if (!/^\d+$/.test(token)) throw new Error(`unsupported cron token "${token}"`);
    values.add(Number(token));
  }
  const list = [...values].sort((a, b) => a - b);
  if (list.some((value) => value < min || value > max)) throw new Error(`cron value out of range in "${raw}"`);
  return list;
};

export function parseCron(expression: string): CronSpec {
  const source = String(expression ?? '').trim().replace(/\s+/g, ' ');
  if (!source) throw new Error('cron expression is empty');
  const parts = source.split(' ');
  if (parts.length === 5) {
    const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
    return {
      minute: expandField(minute, 0, 59, 0),
      hour: expandField(hour, 0, 23, 1),
      dayOfMonth: expandField(dayOfMonth, 1, 31, 2),
      month: expandField(month, 1, 12, 3),
      dayOfWeek: expandField(dayOfWeek, 0, 6, 4),
      source,
    };
  }
  if (parts.length === 6) {
    // Cloudflare-style: "0 3 * * *" plus seconds is not supported; accept a leading second only when it is 0
    if (parts[0] !== '0') throw new Error('6-field cron is only supported when seconds are 0');
    return parseCron(parts.slice(1).join(' '));
  }
  throw new Error(`expected 5 cron fields, got ${parts.length}`);
}

export const cronValid = (expression: string): boolean => {
  try {
    parseCron(expression);
    return true;
  } catch {
    return false;
  }
};

const matchesCron = (spec: CronSpec, date: Date): boolean =>
  spec.minute.includes(date.getUTCMinutes()) &&
  spec.hour.includes(date.getUTCHours()) &&
  spec.month.includes(date.getUTCMonth() + 1) &&
  spec.dayOfMonth.includes(date.getUTCDate()) &&
  spec.dayOfWeek.includes(date.getUTCDay());

/** The next `count` UTC instants this expression fires (minute resolution). */
export function nextRuns(expression: string, from: Date = new Date(), count = 5): string[] {
  let spec: CronSpec;
  try {
    spec = parseCron(expression);
  } catch {
    return [];
  }
  const out: string[] = [];
  const cursor = new Date(from.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  const limit = 366 * 24 * 60 * 4; // four years of minutes
  for (let step = 0; step < limit && out.length < count; step++) {
    if (matchesCron(spec, cursor)) out.push(cursor.toISOString());
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  return out;
}

export function describeCron(expression: string): string {
  let spec: CronSpec;
  try {
    spec = parseCron(expression);
  } catch (error) {
    return (error as Error).message;
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  if (spec.minute.length === 1 && spec.hour.length === 1 && spec.dayOfMonth.length === 31 && spec.month.length === 12) {
    return `every day at ${pad(spec.hour[0])}:${pad(spec.minute[0])} UTC`;
  }
  if (spec.minute.length === 1 && spec.hour.length > 1 && spec.hour.length < 24) {
    return `at minute ${pad(spec.minute[0])} past hours ${spec.hour.join(', ')} UTC`;
  }
  if (spec.minute.length === 1) return `hourly at minute ${pad(spec.minute[0])} UTC`;
  if (spec.minute.length === 60) return 'every minute';
  return `minutes ${spec.minute.join(', ')} of the hour (UTC)`;
}

/* ------------------------------------------------------------------ signature + conditions */

const encoder = new TextEncoder();

const hex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

export async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
}

/** `X-Studio-Signature: sha256=<hex>` over the raw body, with a 5-minute replay window when a timestamp is sent. */
export async function verifyWebhook(secret: string, body: string, signature: string | null, timestamp: string | null, toleranceSeconds = 300): Promise<{ ok: boolean; reason?: string }> {
  if (!signature) return { ok: false, reason: 'missing signature header' };
  const provided = signature.replace(/^sha256=/i, '').trim().toLowerCase();
  const expected = await hmacHex(secret, timestamp ? `${timestamp}.${body}` : body);
  let diff = provided.length === expected.length ? 0 : 1;
  for (let index = 0; index < Math.max(provided.length, expected.length); index++) {
    diff |= (provided.charCodeAt(index) || 0) ^ (expected.charCodeAt(index) || 0);
  }
  if (diff !== 0) return { ok: false, reason: 'signature mismatch' };
  if (timestamp) {
    const when = Number(timestamp);
    if (!Number.isFinite(when)) return { ok: false, reason: 'bad timestamp' };
    const seconds = when > 1e12 ? when / 1000 : when;
    if (Math.abs(Date.now() / 1000 - seconds) > toleranceSeconds) return { ok: false, reason: 'timestamp outside the replay window' };
  }
  return { ok: true };
}

export type Condition = { path: string; op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'exists'; value?: unknown };

const readPath = (payload: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined), payload);

const compare = (left: unknown, condition: Condition): boolean => {
  switch (condition.op) {
    case 'exists':
      return left !== undefined && left !== null && left !== '';
    case 'eq':
      return JSON.stringify(left) === JSON.stringify(condition.value);
    case 'neq':
      return JSON.stringify(left) !== JSON.stringify(condition.value);
    case 'contains':
      return typeof left === 'string' ? left.includes(String(condition.value)) : Array.isArray(left) ? left.includes(condition.value) : false;
    case 'gt':
      return Number(left) > Number(condition.value);
    case 'lt':
      return Number(left) < Number(condition.value);
    default:
      return false;
  }
};

export function evaluateConditions(conditions: Condition[], mode: 'all' | 'any', payload: unknown): { pass: boolean; results: Array<{ path: string; op: string; left: unknown; pass: boolean }> } {
  const list = Array.isArray(conditions) ? conditions.filter((entry) => entry && typeof entry.path === 'string') : [];
  if (!list.length) return { pass: true, results: [] };
  const results = list.map((condition) => {
    const left = readPath(payload, condition.path);
    return { path: condition.path, op: condition.op, left, pass: compare(left, condition) };
  });
  const pass = mode === 'any' ? results.some((entry) => entry.pass) : results.every((entry) => entry.pass);
  return { pass, results };
}

export type Action =
  | { type: 'validate'; format?: string; text?: string }
  | { type: 'snapshot'; label?: string }
  | { type: 'webhook'; url: string; method?: 'POST' | 'PUT'; body?: unknown }
  | { type: 'cleanup'; keepRuns?: number }
  | { type: 'notify'; message: string };

export type ActionResult = { type: Action['type']; ok: boolean; detail: string };

/** Run the actions in order, stopping at the first failure so a run log tells the truth about what happened. */
export async function executeActions(actions: Action[], handlers: {
  validate: (formatId: string, text: string) => Promise<{ ok: boolean; summary: string }>;
  snapshot: (label: string) => Promise<{ id: string }>;
  cleanup: (keep: number) => Promise<{ removed: number }>;
}, context: { payload: unknown; allowNetwork: boolean }): Promise<ActionResult[]> {
  const results: ActionResult[] = [];
  for (const action of actions) {
    try {
      switch (action.type) {
        case 'validate': {
          const outcome = await handlers.validate(String(action.format ?? 'json'), String(action.text ?? ''));
          results.push({ type: 'validate', ok: outcome.ok, detail: outcome.summary });
          break;
        }
        case 'snapshot': {
          const outcome = await handlers.snapshot(String(action.label ?? 'automation'));
          results.push({ type: 'snapshot', ok: true, detail: `snapshot ${outcome.id}` });
          break;
        }
        case 'cleanup': {
          const outcome = await handlers.cleanup(Math.min(Math.max(Number(action.keepRuns ?? 50), 1), 5000));
          results.push({ type: 'cleanup', ok: true, detail: `${outcome.removed} old runs removed` });
          break;
        }
        case 'webhook': {
          if (!context.allowNetwork) {
            results.push({ type: 'webhook', ok: false, detail: 'outbound webhooks are disabled for this workspace' });
            break;
          }
          const url = new URL(String(action.url));
          if (!/^https?:$/.test(url.protocol)) throw new Error('webhook url must be http(s)');
          const response = await fetch(url.toString(), {
            method: action.method ?? 'POST',
            headers: { 'content-type': 'application/json', 'user-agent': 'amin-config-studio/1.0' },
            body: JSON.stringify(action.body ?? context.payload ?? {}),
          });
          results.push({ type: 'webhook', ok: response.ok, detail: `${response.status} ${response.statusText}`.trim() });
          break;
        }
        case 'notify':
          results.push({ type: 'notify', ok: true, detail: String(action.message).slice(0, 500) });
          break;
        default:
          results.push({ type: 'notify', ok: false, detail: `unknown action type "${(action as { type: string }).type}"` });
      }
    } catch (error) {
      results.push({ type: action.type, ok: false, detail: (error as Error).message });
    }
    if (results[results.length - 1] && !results[results.length - 1].ok) break;
  }
  return results;
}

/** A cryptographically random webhook secret, shown once when the automation is created. */
export const webhookSecret = (): string =>
  [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
