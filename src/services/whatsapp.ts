/**
 * Inbound WhatsApp pipeline.
 *   ingest: parse an already signature-verified Cloudflare/Meta payload, route by phone_number_id,
 *           queue each inbound message in webhook_inbox (idempotent on wamid), apply status updates inline.
 *   drain:  process pending inbox rows (contact/conversation/message upserts, opt-in/out keywords).
 * Meta retries failed webhooks for up to 7 days, so the HTTP handler must return 2xx fast and never lose data;
 * the inbox is what makes that safe.
 */
import { one, type Db, type Statement } from '../ports/db'
import { newId } from '../lib/ids'
import { log, errFields } from '../lib/log'
import { auditStatement } from './audit'
import { usageStatement } from './usage'

export const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 9 }
export const MAX_ATTEMPTS = 5
const OPT_OUT = /^\s*(stop|stop all|unsubscribe|cancel|opt[- ]?out)\s*[.!]?\s*$/i
const OPT_IN = /^\s*(start|subscribe|unstop|opt[- ]?in)\s*[.!]?\s*$/i

export interface IngestResult { queued: number; duplicates: number; statuses: number; unroutable: number; ignored: number }

interface InboxItem { phone_number_id: string; profile_name: string | null; message: any }

export async function ingestWhatsapp(db: Db, payload: any, now = Date.now()): Promise<IngestResult> {
  const res: IngestResult = { queued: 0, duplicates: 0, statuses: 0, unroutable: 0, ignored: 0 }
  if (!payload || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return res
  const tenantByPhone = new Map<string, string | null>()
  const lookup = async (pnid: string) => {
    if (!tenantByPhone.has(pnid)) {
      const r = await one(db, 'SELECT tenant_id FROM wa_connections WHERE phone_number_id = ?', [pnid])
      tenantByPhone.set(pnid, r ? String(r.tenant_id) : null)
    }
    return tenantByPhone.get(pnid)!
  }
  const statusStmts: Statement[] = []
  for (const entry of payload.entry) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== 'messages') { res.ignored++; continue }
      const value = change.value ?? {}
      const pnid = String(value.metadata?.phone_number_id ?? '')
      const tenantId = pnid ? await lookup(pnid) : null
      const msgs: any[] = Array.isArray(value.messages) ? value.messages : []
      const sts: any[] = Array.isArray(value.statuses) ? value.statuses : []
      if (!tenantId) { res.unroutable += msgs.length + sts.length; continue }
      const names = new Map<string, string>()
      for (const c of value.contacts ?? []) if (c?.wa_id && c?.profile?.name) names.set(String(c.wa_id), String(c.profile.name))
      for (const m of msgs) {
        if (!m?.id || !m?.from) { res.ignored++; continue }
        const item: InboxItem = { phone_number_id: pnid, profile_name: names.get(String(m.from)) ?? null, message: m }
        const r = await db.query(
          `INSERT INTO webhook_inbox (id, source, tenant_id, dedupe_key, payload, received_at) VALUES (?, 'whatsapp', ?, ?, ?, ?)
           ON CONFLICT(source, dedupe_key) DO NOTHING`,
          [newId('w_', now), tenantId, String(m.id), JSON.stringify(item), now],
        )
        if (r.changes > 0) res.queued++
        else res.duplicates++
      }
      for (const s of sts) {
        const rank = STATUS_RANK[String(s?.status)]
        if (!rank || !s?.id) { res.ignored++; continue }
        const ts = Number(s.timestamp) > 0 ? Number(s.timestamp) * 1000 : now
        const e = s.errors?.[0]
        statusStmts.push({
          sql: `UPDATE messages SET status = ?, status_rank = ?, status_at = ?, error = COALESCE(?, error),
                  pricing_category = COALESCE(?, pricing_category)
                WHERE wa_message_id = ? AND tenant_id = ? AND status_rank < ?`,
          params: [String(s.status), rank, ts, e ? `${e.code ?? ''}: ${e.title ?? e.message ?? ''}`.slice(0, 300) : null,
            s.pricing?.category ? String(s.pricing.category) : null, String(s.id), tenantId, rank],
        })
        res.statuses++
      }
    }
  }
  if (statusStmts.length) await db.batch(statusStmts)
  return res
}

function describeMessage(m: any): { type: string; body: string | null; meta: Record<string, unknown> | null } {
  switch (m.type) {
    case 'text': return { type: 'text', body: String(m.text?.body ?? ''), meta: null }
    case 'button': return { type: 'button', body: String(m.button?.text ?? ''), meta: { payload: m.button?.payload ?? null } }
    case 'interactive': {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply
      const kind = m.interactive?.type
      return { type: kind === 'list_reply' ? 'list' : 'button', body: String(r?.title ?? ''), meta: { id: r?.id ?? null, kind } }
    }
    case 'image': case 'video': case 'audio': case 'document': case 'sticker': {
      const x = m[m.type] ?? {}
      return { type: m.type, body: x.caption ? String(x.caption) : null, meta: { media_id: x.id ?? null, mime: x.mime_type ?? null } }
    }
    case 'location': return { type: 'location', body: m.location?.name ?? null, meta: { lat: m.location?.latitude, lng: m.location?.longitude } }
    default: return { type: 'unsupported', body: null, meta: { original_type: m.type ?? null } }
  }
}

async function processItem(db: Db, inboxId: string, tenantId: string, item: InboxItem, now: number) {
  const t = await one(db, 'SELECT status FROM tenants WHERE id = ?', [tenantId])
  if (!t || String(t.status) === 'closed') throw new Error('tenant_closed')
  const m = item.message
  const waId = String(m.from)
  const msgTs = Number(m.timestamp) > 0 ? Number(m.timestamp) * 1000 : now
  const d = describeMessage(m)
  const stmts: Statement[] = []

  const contact = await one(db, 'SELECT id FROM contacts WHERE tenant_id = ? AND wa_id = ?', [tenantId, waId])
  const contactId = contact ? String(contact.id) : newId('c_', now)
  if (!contact) {
    stmts.push({ sql: `INSERT INTO contacts (id, tenant_id, wa_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      params: [contactId, tenantId, waId, item.profile_name, now, now] })
  }
  const conv = contact ? await one(db, 'SELECT id FROM conversations WHERE tenant_id = ? AND contact_id = ?', [tenantId, contactId]) : null
  const convId = conv ? String(conv.id) : newId('v_', now)
  if (!conv) {
    stmts.push({ sql: `INSERT INTO conversations (id, tenant_id, contact_id, status, last_message_at, last_inbound_at, unread_count, created_at)
                       VALUES (?, ?, ?, 'open', ?, ?, 1, ?)`, params: [convId, tenantId, contactId, msgTs, msgTs, now] })
  } else {
    stmts.push({ sql: `UPDATE conversations SET last_message_at = ?, last_inbound_at = ?, unread_count = unread_count + 1,
                         status = CASE WHEN status = 'closed' THEN 'open' ELSE status END
                       WHERE id = ? AND tenant_id = ?`, params: [msgTs, msgTs, convId, tenantId] })
  }
  stmts.push({
    sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, body, meta, status, status_rank, created_at)
          VALUES (?, ?, ?, ?, 'in', ?, ?, ?, 'received', 0, ?) ON CONFLICT(wa_message_id) DO NOTHING`,
    params: [newId('m_', now), tenantId, convId, String(m.id), d.type, d.body, d.meta ? JSON.stringify(d.meta) : null, msgTs],
  })
  if (d.type === 'text' && d.body) {
    if (OPT_OUT.test(d.body)) {
      stmts.push({ sql: `UPDATE contacts SET opt_in_status = 'opted_out', opt_out_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`, params: [now, now, contactId, tenantId] })
      stmts.push(auditStatement({ tenantId, actorUserId: null, action: 'contact.opted_out', entityType: 'contact', entityId: contactId, meta: { source: 'keyword' } }, now))
    } else if (OPT_IN.test(d.body)) {
      stmts.push({ sql: `UPDATE contacts SET opt_in_status = 'opted_in', opt_in_source = 'keyword', opt_in_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`, params: [now, now, contactId, tenantId] })
      stmts.push(auditStatement({ tenantId, actorUserId: null, action: 'contact.opted_in', entityType: 'contact', entityId: contactId, meta: { source: 'keyword' } }, now))
    }
  }
  stmts.push(usageStatement('inbound_messages', tenantId, 1, now))
  // payload cleared on success: the message row now holds the content, and inbox rows must not accumulate PII/bytes.
  stmts.push({ sql: `UPDATE webhook_inbox SET status = 'done', processed_at = ?, payload = '', last_error = NULL WHERE id = ?`, params: [now, inboxId] })
  await db.batch(stmts)
}

export interface DrainResult { processed: number; failed: number; skipped: number }

export async function drainInbox(db: Db, opts: { limit?: number; now?: number } = {}): Promise<DrainResult> {
  const now = opts.now ?? Date.now()
  const rows = (await db.query(
    `SELECT id, tenant_id, payload, attempts FROM webhook_inbox WHERE status = 'pending' ORDER BY received_at LIMIT ?`,
    [opts.limit ?? 20],
  )).rows
  const out: DrainResult = { processed: 0, failed: 0, skipped: 0 }
  for (const r of rows) {
    const id = String(r.id)
    const attempts = Number(r.attempts)
    const claim = await db.query(`UPDATE webhook_inbox SET attempts = attempts + 1 WHERE id = ? AND status = 'pending' AND attempts = ?`, [id, attempts])
    if (claim.changes !== 1) { out.skipped++; continue }
    try {
      await processItem(db, id, String(r.tenant_id), JSON.parse(String(r.payload)) as InboxItem, now)
      out.processed++
    } catch (e) {
      out.failed++
      const final = attempts + 1 >= MAX_ATTEMPTS
      log(final ? 'error' : 'warn', 'inbox.process_failed', { inboxId: id, attempts: attempts + 1, ...errFields(e) })
      await db.query(`UPDATE webhook_inbox SET status = ?, last_error = ? WHERE id = ?`, [final ? 'failed' : 'pending', String((e as Error).message).slice(0, 300), id])
    }
  }
  return out
}
