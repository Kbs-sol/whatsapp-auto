import { Hono } from 'hono'
import { z } from 'zod'
import { HttpError, type AppEnv } from '../env'
import { encryptSecret } from '../lib/crypto'
import { newId } from '../lib/ids'
import { jsonBody, parse } from '../lib/validate'
import { tenantScope } from '../middleware'
import { num, one } from '../ports/db'
import { audit, auditStatement } from '../services/audit'
import { eraseContact, eraseTenant, exportTenant } from '../services/dataRights'

export const tenantRoutes = new Hono<AppEnv>()

const tid = (c: any) => c.get('tenant')!.id as string
const uid = (c: any) => c.get('user')!.id as string

tenantRoutes.get('/:tenantId', tenantScope('tenant.read'), async (c) => {
  const t = await one(c.get('db'), 'SELECT id, slug, name, status, plan, trial_ends_at, created_at FROM tenants WHERE id = ?', [tid(c)])
  const wa = await c.get('db').query('SELECT id, phone_number_id, waba_id, display_phone, status, status_detail FROM wa_connections WHERE tenant_id = ?', [tid(c)])
  return c.json({ tenant: t, role: c.get('tenant')!.role, whatsapp: wa.rows })
})

// ---- Shared inbox (read side). Reply/send arrives with Phase 3 (needs the Cloud API client). ----
tenantRoutes.get('/:tenantId/conversations', tenantScope('inbox.read'), async (c) => {
  const status = c.req.query('status')
  const limit = Math.min(Number(c.req.query('limit') ?? 50) || 50, 100)
  const params: (string | number)[] = [tid(c)]
  let where = 'v.tenant_id = ?'
  if (status && ['open', 'handoff', 'closed'].includes(status)) { where += ' AND v.status = ?'; params.push(status) }
  params.push(limit)
  const rows = (await c.get('db').query(
    `SELECT v.id, v.status, v.assigned_user_id, v.last_message_at, v.last_inbound_at, v.unread_count,
            k.id AS contact_id, k.wa_id, k.name, k.opt_in_status
     FROM conversations v JOIN contacts k ON k.id = v.contact_id AND k.tenant_id = v.tenant_id
     WHERE ${where} ORDER BY v.last_message_at DESC LIMIT ?`, params)).rows
  return c.json({ conversations: rows })
})

tenantRoutes.get('/:tenantId/conversations/:convId/messages', tenantScope('inbox.read'), async (c) => {
  const conv = await one(c.get('db'), 'SELECT id FROM conversations WHERE id = ? AND tenant_id = ?', [c.req.param('convId'), tid(c)])
  if (!conv) throw new HttpError(404, 'not_found', 'Conversation not found')
  const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 200)
  const rows = (await c.get('db').query(
    `SELECT id, direction, type, body, meta, status, error, created_at FROM messages
     WHERE conversation_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT ?`, [conv.id as string, tid(c), limit])).rows
  return c.json({ messages: rows.reverse() })
})

const convPatch = z.object({ status: z.enum(['open', 'handoff', 'closed']).optional(), assignedUserId: z.string().nullable().optional(), markRead: z.boolean().optional() })
tenantRoutes.patch('/:tenantId/conversations/:convId', tenantScope('inbox.reply'), async (c) => {
  const body = parse(convPatch, await jsonBody(c))
  const db = c.get('db')
  if (body.assignedUserId) {
    const m = await one(db, 'SELECT user_id FROM memberships WHERE tenant_id = ? AND user_id = ?', [tid(c), body.assignedUserId])
    if (!m) throw new HttpError(422, 'invalid_assignee', 'Assignee is not a member of this tenant')
  }
  const r = await db.query(
    `UPDATE conversations SET status = COALESCE(?, status),
       assigned_user_id = CASE WHEN ? = 1 THEN ? ELSE assigned_user_id END,
       unread_count = CASE WHEN ? = 1 THEN 0 ELSE unread_count END
     WHERE id = ? AND tenant_id = ?`,
    [body.status ?? null, body.assignedUserId !== undefined ? 1 : 0, body.assignedUserId ?? null, body.markRead ? 1 : 0, c.req.param('convId')!, tid(c)])
  if (r.changes !== 1) throw new HttpError(404, 'not_found', 'Conversation not found')
  return c.json({ ok: true })
})

// ---- Contacts and consent ----
tenantRoutes.get('/:tenantId/contacts', tenantScope('inbox.read'), async (c) => {
  const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 500)
  const rows = (await c.get('db').query(
    'SELECT id, wa_id, name, opt_in_status, opt_in_source, opt_in_at, opt_out_at, created_at FROM contacts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?', [tid(c), limit])).rows
  return c.json({ contacts: rows })
})

const consentSchema = z.object({ status: z.enum(['opted_in', 'opted_out']), source: z.enum(['manual', 'import']).default('manual') })
tenantRoutes.put('/:tenantId/contacts/:contactId/consent', tenantScope('contacts.write'), async (c) => {
  const body = parse(consentSchema, await jsonBody(c))
  const now = Date.now()
  const id = c.req.param('contactId')!
  const r = await c.get('db').batch([
    body.status === 'opted_in'
      ? { sql: `UPDATE contacts SET opt_in_status = 'opted_in', opt_in_source = ?, opt_in_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`, params: [body.source, now, now, id, tid(c)] }
      : { sql: `UPDATE contacts SET opt_in_status = 'opted_out', opt_out_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`, params: [now, now, id, tid(c)] },
  ])
  if (r[0].changes !== 1) throw new HttpError(404, 'not_found', 'Contact not found')
  await audit(c.get('db'), { tenantId: tid(c), actorUserId: uid(c), action: `contact.${body.status}`, entityType: 'contact', entityId: id, meta: { source: body.source } }, now)
  return c.json({ ok: true })
})

tenantRoutes.delete('/:tenantId/contacts/:contactId', tenantScope('contacts.erase'), async (c) => {
  const r = await eraseContact(c.get('db'), tid(c), c.req.param('contactId')!, uid(c))
  if (!r) throw new HttpError(404, 'not_found', 'Contact not found')
  return c.json(r)
})

// ---- WhatsApp connection (manual registration; Embedded Signup lands in Phase 3 on top of this) ----
const connSchema = z.object({
  phoneNumberId: z.string().regex(/^\d{5,20}$/, 'phone_number_id must be digits'),
  wabaId: z.string().regex(/^\d{5,20}$/).optional(),
  displayPhone: z.string().max(30).optional(),
  accessToken: z.string().min(10).max(2000),
})
tenantRoutes.put('/:tenantId/whatsapp', tenantScope('whatsapp.connect'), async (c) => {
  const key = c.env?.ENCRYPTION_KEY
  if (!key) throw new HttpError(503, 'not_configured', 'ENCRYPTION_KEY is not set; refusing to store secrets')
  const body = parse(connSchema, await jsonBody(c))
  const db = c.get('db')
  const now = Date.now()
  const owner = await one(db, 'SELECT tenant_id FROM wa_connections WHERE phone_number_id = ?', [body.phoneNumberId])
  if (owner && String(owner.tenant_id) !== tid(c)) throw new HttpError(409, 'phone_in_use', 'This phone number is already connected to another account')
  const enc = await encryptSecret(key, body.accessToken, tid(c))
  const existing = await one(db, 'SELECT id FROM wa_connections WHERE tenant_id = ?', [tid(c)])
  if (existing) {
    await db.batch([
      { sql: `UPDATE wa_connections SET phone_number_id = ?, waba_id = ?, display_phone = ?, access_token_enc = ?, status = 'pending', status_detail = 'Awaiting verification', updated_at = ? WHERE id = ? AND tenant_id = ?`,
        params: [body.phoneNumberId, body.wabaId ?? null, body.displayPhone ?? null, enc, now, String(existing.id), tid(c)] },
      auditStatement({ tenantId: tid(c), actorUserId: uid(c), action: 'whatsapp.updated', entityType: 'wa_connection', entityId: String(existing.id) }, now),
    ])
    return c.json({ id: existing.id, status: 'pending' })
  }
  const id = newId('wc_', now)
  await db.batch([
    { sql: `INSERT INTO wa_connections (id, tenant_id, phone_number_id, waba_id, display_phone, status, status_detail, access_token_enc, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'pending', 'Awaiting verification', ?, ?, ?)`,
      params: [id, tid(c), body.phoneNumberId, body.wabaId ?? null, body.displayPhone ?? null, enc, now, now] },
    auditStatement({ tenantId: tid(c), actorUserId: uid(c), action: 'whatsapp.connected', entityType: 'wa_connection', entityId: id }, now),
  ])
  return c.json({ id, status: 'pending' }, 201)
})

// ---- Audit log, export, erasure ----
tenantRoutes.get('/:tenantId/audit', tenantScope('audit.read'), async (c) => {
  const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 500)
  const rows = (await c.get('db').query(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.meta, a.created_at, u.email AS actor_email
     FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.tenant_id = ? ORDER BY a.created_at DESC LIMIT ?`, [tid(c), limit])).rows
  return c.json({ entries: rows })
})

tenantRoutes.get('/:tenantId/export', tenantScope('data.export'), async (c) => {
  const data = await exportTenant(c.get('db'), tid(c))
  await audit(c.get('db'), { tenantId: tid(c), actorUserId: uid(c), action: 'data.exported', entityType: 'tenant', entityId: tid(c) })
  c.header('Content-Disposition', `attachment; filename="tenant-${tid(c)}-export.json"`)
  return c.json(data)
})

const eraseSchema = z.object({ confirm: z.string() })
tenantRoutes.post('/:tenantId/erase', tenantScope('data.erase'), async (c) => {
  const body = parse(eraseSchema, await jsonBody(c))
  const t = await one(c.get('db'), 'SELECT slug FROM tenants WHERE id = ?', [tid(c)])
  if (!t || body.confirm !== String(t.slug)) throw new HttpError(422, 'confirmation_mismatch', 'Type the tenant slug to confirm erasure')
  const r = await eraseTenant(c.get('db'), tid(c), uid(c))
  return c.json(r)
})

void num
