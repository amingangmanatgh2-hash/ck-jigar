/**
 * D1 helpers — thin, explicit, and honest about what a Workers runtime can do.
 *
 * Everything that touches the database goes through this file so the SQL lives in one place per concern and every
 * write that matters also writes an audit row.
 */
import type { Context } from 'hono';

export type DB = D1Database;

export const now = (): number => Date.now();

export async function one<T = Record<string, unknown>>(db: DB, sql: string, ...params: unknown[]): Promise<T | null> {
  const row = await db.prepare(sql).bind(...params).first<T>();
  return (row as T | null) ?? null;
}

export async function many<T = Record<string, unknown>>(db: DB, sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await db.prepare(sql).bind(...params).all<T>();
  return results ?? [];
}

export async function exec(db: DB, sql: string, ...params: unknown[]): Promise<D1Result> {
  return db.prepare(sql).bind(...params).run();
}

/** Insert and return the new row id. */
export async function insert(db: DB, sql: string, ...params: unknown[]): Promise<number> {
  const result = await db.prepare(sql).bind(...params).run();
  const id = result.meta?.last_row_id;
  return typeof id === 'number' ? id : Number(id ?? 0);
}

export async function setting(db: DB, key: string): Promise<string | null> {
  const row = await one<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', key);
  return row?.value ?? null;
}

export async function setSetting(db: DB, key: string, value: string): Promise<void> {
  await exec(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

export async function audit(db: DB, userId: number | null, action: string, target = '', meta: unknown = {}, ip: string | null = null): Promise<void> {
  try {
    await exec(
      db,
      'INSERT INTO audit_logs (user_id, action, target, meta_json, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      userId,
      action,
      target,
      JSON.stringify(meta ?? {}),
      ip,
      now(),
    );
  } catch {
    // an audit write must never break the request that caused it
  }
}

/** Fixed-window rate limiting that survives a cold start because it lives in D1. */
export async function rateLimit(db: DB, key: string, limit: number, windowSeconds: number): Promise<{ allowed: boolean; remaining: number; resetIn: number }> {
  const stamp = now();
  const windowStart = stamp - (stamp % (windowSeconds * 1000));
  const row = await one<{ count: number; window_start: number }>(db, 'SELECT count, window_start FROM rate_limits WHERE key = ?', key);
  if (!row || row.window_start !== windowStart) {
    await exec(
      db,
      'INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, window_start = excluded.window_start',
      key,
      windowStart,
    );
    return { allowed: true, remaining: limit - 1, resetIn: Math.ceil((windowStart + windowSeconds * 1000 - stamp) / 1000) };
  }
  if (row.count >= limit) {
    return { allowed: false, remaining: 0, resetIn: Math.ceil((windowStart + windowSeconds * 1000 - stamp) / 1000) };
  }
  await exec(db, 'UPDATE rate_limits SET count = count + 1 WHERE key = ?', key);
  return { allowed: true, remaining: limit - row.count - 1, resetIn: Math.ceil((windowStart + windowSeconds * 1000 - stamp) / 1000) };
}

/** Delete expired sessions and stale rate-limit rows — called by cron and by the cleanup endpoint. */
export async function prune(db: DB, keepRuns = 200): Promise<{ sessions: number; limits: number; runs: number; audits: number }> {
  const stamp = now();
  const sessions = await exec(db, 'DELETE FROM sessions WHERE expires_at < ?', stamp);
  const limits = await exec(db, 'DELETE FROM rate_limits WHERE window_start < ?', stamp - 86_400_000);
  const runs = await exec(
    db,
    'DELETE FROM automation_runs WHERE id NOT IN (SELECT id FROM automation_runs ORDER BY id DESC LIMIT ?)',
    Math.max(1, keepRuns),
  );
  const audits = await exec(db, 'DELETE FROM audit_logs WHERE created_at < ?', stamp - 90 * 86_400_000);
  return {
    sessions: sessions.meta?.changes ?? 0,
    limits: limits.meta?.changes ?? 0,
    runs: runs.meta?.changes ?? 0,
    audits: audits.meta?.changes ?? 0,
  };
}

/** The retention job: keep the newest `keep` backups per user. */
export async function pruneBackups(db: DB, keep = 20): Promise<number> {
  const result = await exec(
    db,
    `DELETE FROM backups WHERE id NOT IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY id DESC) AS position FROM backups
       ) WHERE position <= ?
     )`,
    Math.max(1, keep),
  );
  return result.meta?.changes ?? 0;
}

export const clientIp = (c: Context): string | null => c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
