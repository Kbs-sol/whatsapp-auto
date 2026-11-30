/**
 * Lazy maintenance. Hosted deploy and the free tier have no cron, so this runs opportunistically after
 * webhook/API traffic, at most once per MIN_INTERVAL (claimed atomically through platform_state).
 */
import { one, type Db } from '../ports/db'
import { log, errFields } from '../lib/log'

export const MIN_INTERVAL_MS = 6 * 3600_000
export const ARCHIVE_AFTER_DAYS = 90
export const INBOX_KEEP_DAYS = 3

export interface FileStore { put(key: string, value: string): Promise<unknown> }

export interface MaintenanceResult { ran: boolean; sessions: number; inbox: number; rateLimits: number; archivedMessages: number }

async function claim(db: Db, now: number): Promise<boolean> {
  const cutoff = now - MIN_INTERVAL_MS
  const r = await db.query(`UPDATE platform_state SET value = ?, updated_at = ? WHERE key = 'maintenance_last' AND updated_at <= ?`, [String(now), now, cutoff])
  if (r.changes === 1) return true
  const ins = await db.query(`INSERT INTO platform_state (key, value, updated_at) VALUES ('maintenance_last', ?, ?) ON CONFLICT(key) DO NOTHING`, [String(now), now])
  return ins.changes === 1
}

export async function runMaintenance(db: Db, files: FileStore | undefined, now = Date.now(), force = false): Promise<MaintenanceResult> {
  const out: MaintenanceResult = { ran: false, sessions: 0, inbox: 0, rateLimits: 0, archivedMessages: 0 }
  if (!force && !(await claim(db, now))) return out
  out.ran = true
  try {
    out.sessions = (await db.query('DELETE FROM sessions WHERE expires_at <= ?', [now])).changes
    out.inbox = (await db.query(`DELETE FROM webhook_inbox WHERE status = 'done' AND processed_at <= ?`, [now - INBOX_KEEP_DAYS * 86400_000])).changes
    out.rateLimits = (await db.query('DELETE FROM rate_limits WHERE window_start <= ?', [now - 86400_000])).changes
    if (files) out.archivedMessages = await archiveOldMessages(db, files, now)
  } catch (e) {
    log('error', 'maintenance.failed', errFields(e))
  }
  return out
}

/**
 * Moves messages older than ARCHIVE_AFTER_DAYS to R2 as NDJSON (one object per tenant per run), then deletes them from D1.
 * Upload happens BEFORE delete, so a crash can only duplicate data in R2, never lose it. Keeps the D1 database
 * far below the 500 MB free-tier cap (see docs/architecture/scaling-playbook.md).
 */
export async function archiveOldMessages(db: Db, files: FileStore, now: number, batch = 500): Promise<number> {
  const cutoff = now - ARCHIVE_AFTER_DAYS * 86400_000
  const rows = (await db.query(
    `SELECT id, tenant_id, conversation_id, wa_message_id, direction, type, body, meta, status, error, pricing_category, created_at
     FROM messages WHERE created_at <= ? ORDER BY created_at LIMIT ?`, [cutoff, batch])).rows
  if (!rows.length) return 0
  const byTenant = new Map<string, typeof rows>()
  for (const r of rows) {
    const k = String(r.tenant_id)
    if (!byTenant.has(k)) byTenant.set(k, [])
    byTenant.get(k)!.push(r)
  }
  let n = 0
  for (const [tenantId, list] of byTenant) {
    const key = `archive/${tenantId}/${new Date(now).toISOString().slice(0, 7)}/${now}.ndjson`
    await files.put(key, list.map((r) => JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? Number(v) : v))).join('\n'))
    const ids = list.map((r) => String(r.id))
    await db.query(`DELETE FROM messages WHERE tenant_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [tenantId, ...ids])
    n += ids.length
  }
  return n
}

export async function lastMaintenance(db: Db): Promise<number | null> {
  const r = await one(db, `SELECT updated_at FROM platform_state WHERE key = 'maintenance_last'`)
  return r ? Number(r.updated_at) : null
}
