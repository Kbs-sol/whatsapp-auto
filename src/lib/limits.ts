/**
 * Free-tier limits we depend on, with source + date verified. Used by the capacity model (docs)
 * and, from Phase 4, by the superadmin usage monitor (alerts at 70% / 90%).
 * Re-verify before each quarter: Meta/Cloudflare change limits often.
 */
export interface Limit {
  key: string
  label: string
  limit: number
  unit: string
  period: 'day' | 'month' | 'total'
  source: string
  verified: string
}

export const FREE_TIER_LIMITS: Limit[] = [
  { key: 'worker_requests', label: 'Worker requests', limit: 100_000, unit: 'requests', period: 'day',
    source: 'https://developers.cloudflare.com/workers/platform/pricing/', verified: '2026-11-28' },
  { key: 'd1_rows_written', label: 'D1 rows written', limit: 100_000, unit: 'rows', period: 'day',
    source: 'https://developers.cloudflare.com/workers/platform/pricing/ (enforced as query failures from 2026-09-01)', verified: '2026-11-28' },
  { key: 'd1_rows_read', label: 'D1 rows read', limit: 5_000_000, unit: 'rows', period: 'day',
    source: 'https://developers.cloudflare.com/workers/platform/pricing/', verified: '2026-11-28' },
  { key: 'd1_storage_bytes', label: 'D1 storage (account)', limit: 5_000_000_000, unit: 'bytes', period: 'total',
    source: 'https://developers.cloudflare.com/d1/platform/limits/ (single DB max 500 MB on Free)', verified: '2026-11-28' },
  { key: 'd1_db_bytes', label: 'D1 single-database size', limit: 500_000_000, unit: 'bytes', period: 'total',
    source: 'https://developers.cloudflare.com/d1/platform/limits/', verified: '2026-11-28' },
  { key: 'r2_storage_bytes', label: 'R2 storage', limit: 10_000_000_000, unit: 'bytes', period: 'total',
    source: 'https://developers.cloudflare.com/workers/platform/pricing/', verified: '2026-11-28' },
  { key: 'r2_class_a_ops', label: 'R2 Class A operations', limit: 1_000_000, unit: 'ops', period: 'month',
    source: 'https://developers.cloudflare.com/workers/platform/pricing/', verified: '2026-11-28' },
  { key: 'workers_logs_events', label: 'Workers Logs events', limit: 200_000, unit: 'events', period: 'day',
    source: 'https://developers.cloudflare.com/workers/platform/pricing/', verified: '2026-11-28' },
]

export type AlertLevel = 'ok' | 'warn' | 'critical' | 'exceeded'

/** Alert thresholds requested in the brief: 70% warn, 90% critical. */
export function alertLevel(used: number, limit: number): AlertLevel {
  if (limit <= 0) return 'ok'
  const pct = used / limit
  if (pct >= 1) return 'exceeded'
  if (pct >= 0.9) return 'critical'
  if (pct >= 0.7) return 'warn'
  return 'ok'
}
