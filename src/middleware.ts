import type { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { D1Db } from './adapters/d1'
import { HttpError, type AppEnv, type Bindings, type TenantCtx } from './env'
import { can, type Permission, type Role } from './lib/rbac'
import { memLimit } from './lib/ratelimit'
import { newId } from './lib/ids'
import { one, type Db } from './ports/db'
import { sessionUser } from './services/auth'
import { UsageBuffer } from './services/usage'

export const SESSION_COOKIE = 'sid'

let cached: { d1: unknown; db: D1Db } | null = null
export function d1For(env: Bindings): Db {
  if (!cached || cached.d1 !== env.DB) cached = { d1: env.DB, db: new D1Db(env.DB) }
  return cached.db
}

/** Run background work after the response when possible; in tests (no ExecutionContext) await it. */
export async function defer(c: Context<AppEnv>, work: Promise<unknown>) {
  const safe = work.catch(() => undefined)
  try {
    c.executionCtx.waitUntil(safe)
  } catch {
    await safe
  }
}

export const usageBuffer = new UsageBuffer(200, 300_000)

export function baseMiddleware(makeDb: (env: Bindings) => Db): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set('requestId', c.req.header('cf-ray') ?? newId('r_'))
    c.set('db', makeDb(c.env ?? ({} as Bindings)))
    await next()
    c.header('X-Request-Id', c.get('requestId'))
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('X-Frame-Options', 'DENY')
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
}

/** CSRF defence for cookie-authenticated writes: same-origin only. Webhooks are exempt (signature-verified). */
export const originCheck: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS' || c.req.path.startsWith('/api/webhooks/')) return next()
  const origin = c.req.header('origin')
  const allowed = new Set([new URL(c.req.url).origin])
  if (c.env?.APP_ORIGIN) allowed.add(c.env.APP_ORIGIN.replace(/\/$/, ''))
  if (origin) {
    if (!allowed.has(origin)) throw new HttpError(403, 'bad_origin', 'Cross-origin request blocked')
  } else if (c.req.header('sec-fetch-site') === 'cross-site') {
    throw new HttpError(403, 'bad_origin', 'Cross-origin request blocked')
  }
  return next()
}

/** Cheap per-isolate burst limiter for the whole API (no D1 writes). */
export const apiBurstLimit = (limit = 300, windowMs = 60_000): MiddlewareHandler<AppEnv> => async (c, next) => {
  const ip = c.req.header('cf-connecting-ip') ?? 'local'
  const r = memLimit(`api:${ip}`, limit, windowMs)
  if (!r.ok) {
    c.header('Retry-After', String(r.retryAfterSec))
    throw new HttpError(429, 'rate_limited', 'Too many requests')
  }
  return next()
}

export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE)
  if (token) {
    const u = await sessionUser(c.get('db'), token)
    if (u) c.set('user', u)
  }
  return next()
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')) throw new HttpError(401, 'unauthenticated', 'Sign in required')
  return next()
}

export const requireSuperadmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const u = c.get('user')
  if (!u) throw new HttpError(401, 'unauthenticated', 'Sign in required')
  if (!u.isSuperadmin) throw new HttpError(403, 'forbidden', 'Superadmin only')
  return next()
}

/**
 * Resolves :tenantId and the caller's role. Non-members get 404 (not 403) so tenant ids cannot be probed.
 * Superadmins act as `manager` for support; billing/payments/erase stay owner-only by design.
 * Suspended or closed tenants are read-only.
 */
export function tenantScope(perm: Permission): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user')
    if (!user) throw new HttpError(401, 'unauthenticated', 'Sign in required')
    const tenantId = c.req.param('tenantId')!
    const r = await one(
      c.get('db'),
      `SELECT t.id, t.status, t.plan, m.role FROM tenants t
       LEFT JOIN memberships m ON m.tenant_id = t.id AND m.user_id = ? WHERE t.id = ?`,
      [user.id, tenantId],
    )
    if (!r || (!r.role && !user.isSuperadmin)) throw new HttpError(404, 'not_found', 'Tenant not found')
    const viaSuperadmin = !r.role
    const role = ((r.role as Role | null) ?? 'manager') as Role
    if (!can(role, perm)) throw new HttpError(403, 'forbidden', `Requires permission ${perm}`)
    const method = c.req.method
    if ((String(r.status) === 'suspended' || String(r.status) === 'closed') && method !== 'GET' && method !== 'HEAD') {
      throw new HttpError(403, 'tenant_inactive', `Tenant is ${r.status}; read-only`)
    }
    const ctx: TenantCtx = { id: String(r.id), role, status: String(r.status), plan: String(r.plan), viaSuperadmin }
    c.set('tenant', ctx)
    return next()
  }
}

/** Counts requests and D1 row usage into the in-memory buffer; flushes in batches off the hot path. */
export const meter: MiddlewareHandler<AppEnv> = async (c, next) => {
  const db = c.get('db')
  const before = db.stats?.()
  await next()
  usageBuffer.note('worker_requests')
  usageBuffer.tick()
  const after = db.stats?.()
  if (before && after) {
    usageBuffer.note('d1_rows_read', after.rowsRead - before.rowsRead)
    usageBuffer.note('d1_rows_written', after.rowsWritten - before.rowsWritten)
  }
  if (usageBuffer.due()) {
    const size = after?.sizeBytes ?? 0
    await defer(c, (async () => {
      await usageBuffer.flush(db)
      if (size > 0) {
        await db.query(
          `INSERT INTO platform_state (key, value, updated_at) VALUES ('d1_db_bytes', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          [String(size), Date.now()],
        )
      }
    })())
  }
}
