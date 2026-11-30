import { num, one, type Db } from '../ports/db'

export interface LimitResult { ok: boolean; remaining: number; retryAfterSec: number }

/**
 * In-memory fixed window, per Worker isolate. Free (no D1 writes). It is a best-effort brake against
 * bursts, not a global guarantee: each isolate counts separately. Use dbLimit for security-critical paths.
 */
const mem = new Map<string, { start: number; count: number }>()

export function memLimit(key: string, limit: number, windowMs: number, now = Date.now()): LimitResult {
  if (mem.size > 5000) for (const [k, v] of mem) if (now - v.start > windowMs) mem.delete(k)
  const e = mem.get(key)
  if (!e || now - e.start >= windowMs) {
    mem.set(key, { start: now, count: 1 })
    return { ok: true, remaining: limit - 1, retryAfterSec: 0 }
  }
  e.count++
  const retryAfterSec = Math.ceil((e.start + windowMs - now) / 1000)
  return { ok: e.count <= limit, remaining: Math.max(0, limit - e.count), retryAfterSec }
}

export function resetMemLimits() { mem.clear() }

/** Globally consistent fixed window in the database (costs ~2 rows written per call). Login/signup only. */
export async function dbLimit(db: Db, key: string, limit: number, windowMs: number, now = Date.now()): Promise<LimitResult> {
  const r = await one(
    db,
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start + ? <= ? THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN rate_limits.window_start + ? <= ? THEN ? ELSE rate_limits.window_start END
     RETURNING count, window_start`,
    [key, now, windowMs, now, windowMs, now, now],
  )
  const count = num(r!.count)
  const start = num(r!.window_start)
  return {
    ok: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfterSec: Math.max(1, Math.ceil((start + windowMs - now) / 1000)),
  }
}
