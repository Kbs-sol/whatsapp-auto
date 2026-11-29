/**
 * Data export and erasure (tenant-level and contact-level).
 * Exports never include secrets (access_token_enc, password hashes, payment keys).
 */
import { one, type Db, type Statement } from '../ports/db'
import { auditStatement } from './audit'

export const EXPORT_MESSAGE_CAP = 50_000

const jsonSafe = (_k: string, v: unknown) => (typeof v === 'bigint' ? Number(v) : v)

export async function exportTenant(db: Db, tenantId: string, now = Date.now()) {
  const q = async (sql: string, params: (string | number)[]) => (await db.query(sql, params)).rows
  const tenant = await one(db, 'SELECT id, slug, name, status, plan, trial_ends_at, created_at FROM tenants WHERE id = ?', [tenantId])
  if (!tenant) return null
  const messages = await q(
    `SELECT id, conversation_id, wa_message_id, direction, type, body, meta, status, error, pricing_category, created_at
     FROM messages WHERE tenant_id = ? ORDER BY created_at LIMIT ?`, [tenantId, EXPORT_MESSAGE_CAP + 1])
  const truncated = messages.length > EXPORT_MESSAGE_CAP
  const data = {
    exportedAt: new Date(now).toISOString(),
    format: 'whatsapp-auto.tenant-export.v1',
    tenant,
    members: await q(`SELECT u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ?`, [tenantId]),
    whatsappConnections: await q('SELECT phone_number_id, waba_id, display_phone, status, created_at FROM wa_connections WHERE tenant_id = ?', [tenantId]),
    contacts: await q('SELECT id, wa_id, name, opt_in_status, opt_in_source, opt_in_at, opt_out_at, created_at FROM contacts WHERE tenant_id = ?', [tenantId]),
    conversations: await q('SELECT id, contact_id, status, last_message_at, created_at FROM conversations WHERE tenant_id = ?', [tenantId]),
    messages: truncated ? messages.slice(0, EXPORT_MESSAGE_CAP) : messages,
    messagesTruncated: truncated,
    note: 'Messages older than 90 days are archived to object storage and are not included here; request them from the platform operator.',
    auditLog: await q('SELECT action, entity_type, entity_id, created_at FROM audit_log WHERE tenant_id = ? ORDER BY created_at', [tenantId]),
  }
  return JSON.parse(JSON.stringify(data, jsonSafe))
}

/** Erase one contact and everything hung off it. Opted-out contacts are kept (minimised) as a suppression record. */
export async function eraseContact(db: Db, tenantId: string, contactId: string, actorUserId: string | null, now = Date.now()) {
  const c = await one(db, 'SELECT id, opt_in_status FROM contacts WHERE id = ? AND tenant_id = ?', [contactId, tenantId])
  if (!c) return null
  const keep = String(c.opt_in_status) === 'opted_out'
  const stmts: Statement[] = [
    { sql: `DELETE FROM messages WHERE tenant_id = ? AND conversation_id IN (SELECT id FROM conversations WHERE tenant_id = ? AND contact_id = ?)`, params: [tenantId, tenantId, contactId] },
    { sql: 'DELETE FROM conversations WHERE tenant_id = ? AND contact_id = ?', params: [tenantId, contactId] },
    keep
      ? { sql: 'UPDATE contacts SET name = NULL, updated_at = ? WHERE id = ? AND tenant_id = ?', params: [now, contactId, tenantId] }
      : { sql: 'DELETE FROM contacts WHERE id = ? AND tenant_id = ?', params: [contactId, tenantId] },
    auditStatement({ tenantId, actorUserId, action: 'contact.erased', entityType: 'contact', entityId: contactId, meta: { retainedForSuppression: keep } }, now),
  ]
  await db.batch(stmts)
  return { erased: true, retainedForSuppression: keep }
}

/**
 * Erase a tenant: all tenant-scoped rows, memberships, and users who belong to no other tenant.
 * The tenants row is kept, anonymised and closed, so billing/audit references stay valid.
 * Messages already archived to R2 are NOT deleted here (returned as a prefix for the operator to purge).
 */
export async function eraseTenant(db: Db, tenantId: string, actorUserId: string, now = Date.now()) {
  const t = await one(db, 'SELECT id FROM tenants WHERE id = ?', [tenantId])
  if (!t) return null
  const orphanUsers = (await db.query(
    `SELECT m.user_id FROM memberships m
     JOIN users u ON u.id = m.user_id AND u.is_superadmin = 0
     WHERE m.tenant_id = ? AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.user_id = m.user_id AND o.tenant_id <> ?)`,
    [tenantId, tenantId])).rows.map((r) => String(r.user_id))
  const stmts: Statement[] = [
    { sql: 'DELETE FROM messages WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM conversations WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM contacts WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM wa_connections WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM webhook_inbox WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM usage_daily WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM audit_log WHERE tenant_id = ?', params: [tenantId] },
    { sql: 'DELETE FROM memberships WHERE tenant_id = ?', params: [tenantId] },
  ]
  for (const uid of orphanUsers) {
    stmts.push({ sql: 'DELETE FROM sessions WHERE user_id = ?', params: [uid] })
    stmts.push({ sql: 'DELETE FROM credentials WHERE user_id = ?', params: [uid] })
    stmts.push({ sql: 'DELETE FROM users WHERE id = ?', params: [uid] })
  }
  stmts.push({ sql: `UPDATE tenants SET name = 'erased', slug = ?, status = 'closed', updated_at = ? WHERE id = ?`, params: [`erased-${tenantId}`, now, tenantId] })
  stmts.push(auditStatement({ tenantId: null, actorUserId, action: 'tenant.erased', entityType: 'tenant', entityId: tenantId, meta: { usersRemoved: orphanUsers.length } }, now))
  await db.batch(stmts)
  return { erased: true, usersRemoved: orphanUsers.length, archivePrefix: `archive/${tenantId}/` }
}
