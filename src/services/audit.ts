import type { Db, Statement } from '../ports/db'
import { newId } from '../lib/ids'
import { redact } from '../lib/log'

export interface AuditEntry {
  tenantId: string | null
  actorUserId: string | null
  action: string
  entityType?: string
  entityId?: string
  meta?: Record<string, unknown>
}

export function auditStatement(e: AuditEntry, now = Date.now()): Statement {
  return {
    sql: `INSERT INTO audit_log (id, tenant_id, actor_user_id, action, entity_type, entity_id, meta, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [newId('a_', now), e.tenantId, e.actorUserId, e.action, e.entityType ?? null, e.entityId ?? null,
      e.meta ? JSON.stringify(redact(e.meta)) : null, now],
  }
}

export async function audit(db: Db, e: AuditEntry, now = Date.now()) {
  const s = auditStatement(e, now)
  await db.query(s.sql, s.params)
}
