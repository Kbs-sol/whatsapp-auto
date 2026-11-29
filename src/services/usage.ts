import type { Db, Statement } from '../ports/db'

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Upsert-add to usage_daily. tenantId '' = platform-wide. */
export function usageStatement(metric: string, tenantId: string, by: number, now: number): Statement {
  return {
    sql: `INSERT INTO usage_daily (day, metric, tenant_id, value) VALUES (?, ?, ?, ?)
          ON CONFLICT(day, metric, tenant_id) DO UPDATE SET value = usage_daily.value + excluded.value`,
    params: [dayOf(now), metric, tenantId, by],
  }
}

export async function incrUsage(db: Db, metric: string, tenantId: string, by = 1, now = Date.now()) {
  const s = usageStatement(metric, tenantId, by, now)
  await db.query(s.sql, s.params)
}

/**
 * Platform request/row counters are buffered in memory and flushed in batches, so metering does not
 * itself burn the D1 write budget. Counters are lost if an isolate dies between flushes, so these
 * figures UNDER-count; Cloudflare's own analytics are authoritative (docs/runbook).
 */
export class UsageBuffer {
  private counts = new Map<string, number>()
  private n = 0
  private lastFlush = Date.now()
  constructor(private everyN = 25, private everyMs = 60_000) {}
  note(metric: string, by = 1) {
    this.counts.set(metric, (this.counts.get(metric) ?? 0) + by)
  }
  tick() { this.n++ }
  due(now = Date.now()) {
    return this.counts.size > 0 && (this.n >= this.everyN || now - this.lastFlush >= this.everyMs)
  }
  async flush(db: Db, now = Date.now()) {
    if (this.counts.size === 0) return
    const entries = [...this.counts.entries()]
    this.counts.clear()
    this.n = 0
    this.lastFlush = now
    await db.batch(entries.map(([m, v]) => usageStatement(m, '', v, now)))
  }
}
