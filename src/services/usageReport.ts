import { num, one, type Db } from '../ports/db'
import { alertLevel, FREE_TIER_LIMITS, type AlertLevel } from '../lib/limits'
import { dayOf } from './usage'

export interface UsageLine { key: string; label: string; used: number; limit: number; unit: string; period: string; pct: number; level: AlertLevel; source: string; note?: string }

/** Superadmin usage dashboard data: today's counters vs. free-tier limits, with 70%/90% alert levels. */
export async function usageReport(db: Db, now = Date.now()): Promise<{ day: string; lines: UsageLine[]; worst: AlertLevel; undercountNote: string }> {
  const day = dayOf(now)
  const today = new Map<string, number>()
  for (const r of (await db.query(`SELECT metric, value FROM usage_daily WHERE day = ? AND tenant_id = ''`, [day])).rows) today.set(String(r.metric), num(r.value))
  const bytes = await one(db, `SELECT value FROM platform_state WHERE key = 'd1_db_bytes'`)
  const used = (key: string): { v: number; note?: string } => {
    if (key === 'd1_db_bytes') return bytes ? { v: Number(bytes.value) } : { v: 0, note: 'not yet measured' }
    if (key === 'worker_requests' || key === 'd1_rows_written' || key === 'd1_rows_read') return { v: today.get(key) ?? 0 }
    return { v: 0, note: 'not tracked in-app; check the Cloudflare dashboard' }
  }
  const order: AlertLevel[] = ['ok', 'warn', 'critical', 'exceeded']
  let worst: AlertLevel = 'ok'
  const lines = FREE_TIER_LIMITS.map((l) => {
    const u = used(l.key)
    const level = alertLevel(u.v, l.limit)
    if (order.indexOf(level) > order.indexOf(worst)) worst = level
    return { key: l.key, label: l.label, used: u.v, limit: l.limit, unit: l.unit, period: l.period, pct: Math.round((u.v / l.limit) * 1000) / 10, level, source: l.source, note: u.note }
  })
  return { day, lines, worst, undercountNote: 'In-app counters are buffered per isolate and can under-count; Cloudflare analytics are authoritative.' }
}
