import { describe, expect, it, vi } from 'vitest';
import {
  parseCron,
  cronValid,
  nextRuns,
  describeCron,
  hmacHex,
  verifyWebhook,
  evaluateConditions,
  executeActions,
  webhookSecret,
} from '../api/src/lib/automation';

describe('cron', () => {
  it('parses the five fields, including ranges, steps and names', () => {
    expect(parseCron('*/15 * * * *').minute).toEqual([0, 15, 30, 45]);
    expect(parseCron('0 9-17 * * 1-5').hour).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(parseCron('0 0 1 JAN *').month).toEqual([1]);
    expect(parseCron('30 2 * * SUN').dayOfWeek).toEqual([0]);
    expect(parseCron('5,10,20 * * * *').minute).toEqual([5, 10, 20]);
  });

  it('rejects what it does not understand', () => {
    expect(cronValid('* * * *')).toBe(false);
    expect(cronValid('60 * * * *')).toBe(false);
    expect(cronValid('* 24 * * *')).toBe(false);
    expect(cronValid('*/0 * * * *')).toBe(false);
    expect(cronValid('5-1 * * * *')).toBe(false);
    expect(cronValid('0 0 * * * *,')).toBe(false);
    expect(() => parseCron('nope')).toThrow();
  });

  it('computes the next runs in UTC', () => {
    const from = new Date('2026-01-01T00:00:30Z');
    expect(nextRuns('*/15 * * * *', from, 3)).toEqual(['2026-01-01T00:15:00.000Z', '2026-01-01T00:30:00.000Z', '2026-01-01T00:45:00.000Z']);
    expect(nextRuns('0 3 * * *', from, 1)).toEqual(['2026-01-01T03:00:00.000Z']);
    // 2026-01-01 is a Thursday: the next Sunday is the 4th
    expect(nextRuns('0 12 * * 0', from, 1)).toEqual(['2026-01-04T12:00:00.000Z']);
  });

  it('describes a schedule in words', () => {
    expect(describeCron('0 3 * * *')).toMatch(/every day at 03:00 UTC/);
    expect(describeCron('*/5 * * * *')).toMatch(/minutes/);
    expect(describeCron('bad')).toMatch(/expected 5 cron fields/);
  });
});

describe('webhook signatures', () => {
  it('accepts a correct HMAC and rejects a wrong one', async () => {
    const secret = 'shhh-this-is-the-secret';
    const body = JSON.stringify({ hello: 'world' });
    const signature = await hmacHex(secret, body);
    expect(await verifyWebhook(secret, body, `sha256=${signature}`, null)).toEqual({ ok: true });
    expect((await verifyWebhook(secret, body, signature, null)).ok).toBe(true);
    const wrong = await verifyWebhook(secret, `${body} `, signature, null);
    expect(wrong.ok).toBe(false);
    expect(wrong.reason).toMatch(/signature/);
    expect((await verifyWebhook(secret, body, null, null)).ok).toBe(false);
  });

  it('enforces the replay window when a timestamp is signed', async () => {
    const secret = 'secret';
    const body = '{"a":1}';
    const now = String(Math.floor(Date.now() / 1000));
    const good = await hmacHex(secret, `${now}.${body}`);
    expect((await verifyWebhook(secret, body, good, now)).ok).toBe(true);
    const old = String(Math.floor(Date.now() / 1000) - 3600);
    const stale = await hmacHex(secret, `${old}.${body}`);
    const result = await verifyWebhook(secret, body, stale, old);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/replay/);
  });

  it('generates a random webhook secret', () => {
    const a = webhookSecret();
    expect(a).toMatch(/^[0-9a-f]{48}$/);
    expect(a).not.toBe(webhookSecret());
  });
});

describe('conditions', () => {
  const payload = { status: 'failed', metrics: { errors: 12, ok: true }, tags: ['edge'] };

  it('reads nested paths and applies every operator', () => {
    expect(evaluateConditions([{ path: 'status', op: 'eq', value: 'failed' }], 'all', payload).pass).toBe(true);
    expect(evaluateConditions([{ path: 'status', op: 'neq', value: 'ok' }], 'all', payload).pass).toBe(true);
    expect(evaluateConditions([{ path: 'metrics.errors', op: 'gt', value: 10 }], 'all', payload).pass).toBe(true);
    expect(evaluateConditions([{ path: 'metrics.errors', op: 'lt', value: 10 }], 'all', payload).pass).toBe(false);
    expect(evaluateConditions([{ path: 'tags', op: 'contains', value: 'edge' }], 'all', payload).pass).toBe(true);
    expect(evaluateConditions([{ path: 'metrics.ok', op: 'exists' }], 'all', payload).pass).toBe(true);
    expect(evaluateConditions([{ path: 'missing', op: 'exists' }], 'all', payload).pass).toBe(false);
  });

  it('honours all vs any and passes when there is nothing to check', () => {
    const conditions = [
      { path: 'status', op: 'eq' as const, value: 'failed' },
      { path: 'metrics.errors', op: 'gt' as const, value: 100 },
    ];
    expect(evaluateConditions(conditions, 'all', payload).pass).toBe(false);
    expect(evaluateConditions(conditions, 'any', payload).pass).toBe(true);
    expect(evaluateConditions([], 'all', payload).pass).toBe(true);
  });
});

describe('actions', () => {
  it('runs in order and stops at the first failure', async () => {
    const order: string[] = [];
    const handlers = {
      validate: vi.fn(async () => {
        order.push('validate');
        return { ok: true, summary: 'clean' };
      }),
      snapshot: vi.fn(async () => {
        order.push('snapshot');
        return { id: '7' };
      }),
      cleanup: vi.fn(async () => {
        order.push('cleanup');
        return { removed: 3 };
      }),
    };
    const results = await executeActions(
      [
        { type: 'validate', format: 'json', text: '{}' },
        { type: 'snapshot', label: 'nightly' },
        { type: 'webhook', url: 'ftp://nope' },
        { type: 'cleanup', keepRuns: 10 },
      ],
      handlers,
      { payload: {}, allowNetwork: true },
    );
    expect(order).toEqual(['validate', 'snapshot']);
    expect(results.map((result) => result.ok)).toEqual([true, true, false]);
    expect(results[2].detail).toMatch(/http/);
    expect(handlers.cleanup).not.toHaveBeenCalled();
  });

  it('refuses outbound calls when the workspace disables them', async () => {
    const results = await executeActions(
      [{ type: 'webhook', url: 'https://example.com/hook' }],
      { validate: async () => ({ ok: true, summary: '' }), snapshot: async () => ({ id: '1' }), cleanup: async () => ({ removed: 0 }) },
      { payload: {}, allowNetwork: false },
    );
    expect(results[0].ok).toBe(false);
    expect(results[0].detail).toMatch(/disabled/);
  });

  it('records a notify action without any side effect', async () => {
    const results = await executeActions(
      [{ type: 'notify', message: 'backup finished' }],
      { validate: async () => ({ ok: true, summary: '' }), snapshot: async () => ({ id: '1' }), cleanup: async () => ({ removed: 0 }) },
      { payload: {}, allowNetwork: true },
    );
    expect(results).toEqual([{ type: 'notify', ok: true, detail: 'backup finished' }]);
  });
});
