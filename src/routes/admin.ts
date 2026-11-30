import { Hono } from 'hono'
import { z } from 'zod'
import { HttpError, type AppEnv } from '../env'
import { jsonBody, parse } from '../lib/validate'
import { requireSuperadmin, usageBuffer } from '../middleware'
import { num, one } from '../ports/db'
import { audit } from '../services/audit'
import { runMaintenance } from '../services/maintenance'
import { usageReport } from '../services/usageReport'

export const adminRoutes = new Hono<AppEnv>()
adminRoutes.use('*', requireSuperadmin)

adminRoutes.get('/usage', async (c) => {
  await usageBuffer.flush(c.get('db'))
  return c.json(await usageReport(c.get('db')))
})

adminRoutes.get('/tenants', async (c) => {
  const rows = (await c.get('db').query(
    `SELECT t.id, t.slug, t.name, t.status, t.plan, t.trial_ends_at, t.created_at,
            (SELECT COUNT(*) FROM memberships m WHERE m.tenant_id = t.id) AS members,
            (SELECT COALESCE(SUM(value), 0) FROM usage_daily u WHERE u.tenant_id = t.id AND u.metric = 'inbound_messages') AS inbound_messages
     FROM tenants t ORDER BY t.created_at DESC LIMIT 200`)).rows
  return c.json({ tenants: rows.map((r) => ({ ...r, members: num(r.members), inbound_messages: num(r.inbound_messages) })) })
})

const statusSchema = z.object({ status: z.enum(['trial', 'active', 'suspended', 'closed']), reason: z.string().max(200).optional() })
adminRoutes.patch('/tenants/:tenantId', async (c) => {
  const body = parse(statusSchema, await jsonBody(c))
  const id = c.req.param('tenantId')!
  const r = await c.get('db').query('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?', [body.status, Date.now(), id])
  if (r.changes !== 1) throw new HttpError(404, 'not_found', 'Tenant not found')
  await audit(c.get('db'), { tenantId: id, actorUserId: c.get('user')!.id, action: 'tenant.status_changed', entityType: 'tenant', entityId: id, meta: { status: body.status, reason: body.reason } })
  return c.json({ ok: true })
})

adminRoutes.post('/maintenance', async (c) => {
  const r = await runMaintenance(c.get('db'), c.env?.FILES, Date.now(), true)
  return c.json(r)
})

adminRoutes.get('/inbox-health', async (c) => {
  const rows = (await c.get('db').query(`SELECT status, COUNT(*) AS n FROM webhook_inbox GROUP BY status`)).rows
  const oldest = await one(c.get('db'), `SELECT MIN(received_at) AS t FROM webhook_inbox WHERE status = 'pending'`)
  return c.json({ byStatus: Object.fromEntries(rows.map((r) => [String(r.status), num(r.n)])), oldestPendingAt: oldest?.t == null ? null : num(oldest.t) })
})
