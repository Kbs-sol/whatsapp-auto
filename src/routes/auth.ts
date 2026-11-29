import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { HttpError, type AppEnv } from '../env'
import { dbLimit } from '../lib/ratelimit'
import { jsonBody, parse } from '../lib/validate'
import { SESSION_COOKIE, requireUser } from '../middleware'
import { destroySession, login, signup } from '../services/auth'
import { audit } from '../services/audit'
import { timingSafeEqual, hashPassword } from '../lib/crypto'
import { newId } from '../lib/ids'
import { one } from '../ports/db'
import { checkPassword } from '../services/auth'

const signupSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
  businessName: z.string().trim().min(2).max(80),
  name: z.string().trim().max(80).optional(),
})
const loginSchema = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) })

const clientIp = (c: { req: { header(n: string): string | undefined } }) => c.req.header('cf-connecting-ip') ?? 'local'

function setSession(c: any, token: string, expiresAt: number) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    expires: new Date(expiresAt),
  })
}

export const authRoutes = new Hono<AppEnv>()

authRoutes.post('/signup', async (c) => {
  const db = c.get('db')
  const rl = await dbLimit(db, `signup:${clientIp(c)}`, 10, 3600_000)
  if (!rl.ok) { c.header('Retry-After', String(rl.retryAfterSec)); throw new HttpError(429, 'rate_limited', 'Too many sign-ups from this address') }
  const body = parse(signupSchema, await jsonBody(c))
  const r = await signup(db, body)
  setSession(c, r.session.token, r.session.expiresAt)
  return c.json({ tenantId: r.tenantId, slug: r.slug }, 201)
})

authRoutes.post('/login', async (c) => {
  const db = c.get('db')
  const body = parse(loginSchema, await jsonBody(c))
  const email = body.email.trim().toLowerCase()
  // Two buckets: per address (spray) and per account (targeted guessing).
  const [a, b] = [await dbLimit(db, `login:ip:${clientIp(c)}`, 30, 900_000), await dbLimit(db, `login:acct:${email}`, 10, 900_000)]
  if (!a.ok || !b.ok) { c.header('Retry-After', String(Math.max(a.retryAfterSec, b.retryAfterSec))); throw new HttpError(429, 'rate_limited', 'Too many sign-in attempts. Try again later.') }
  const r = await login(db, body.email, body.password, c.req.header('user-agent') ?? null)
  setSession(c, r.session.token, r.session.expiresAt)
  return c.json({ ok: true })
})

authRoutes.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE)
  if (token) await destroySession(c.get('db'), token)
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
  return c.json({ ok: true })
})

authRoutes.get('/me', requireUser, async (c) => {
  const user = c.get('user')!
  const memberships = (await c.get('db').query(
    `SELECT t.id, t.slug, t.name, t.status, t.plan, t.trial_ends_at, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id
     WHERE m.user_id = ? ORDER BY t.created_at`, [user.id])).rows
  return c.json({ user, tenants: memberships.map((m) => ({ id: m.id, slug: m.slug, name: m.name, status: m.status, plan: m.plan, trialEndsAt: m.trial_ends_at == null ? null : Number(m.trial_ends_at), role: m.role })) })
})

const bootstrapSchema = z.object({ token: z.string().min(1), email: z.string().email(), password: z.string().min(1).max(200), name: z.string().max(80).optional() })

/**
 * One-time creation of the first superadmin. Requires the BOOTSTRAP_TOKEN secret and is permanently
 * disabled once any superadmin exists. 404 when no token is configured, so it is invisible by default.
 */
authRoutes.post('/bootstrap', async (c) => {
  const secret = c.env?.BOOTSTRAP_TOKEN
  if (!secret) throw new HttpError(404, 'not_found', 'Not found')
  const db = c.get('db')
  const rl = await dbLimit(db, `bootstrap:${clientIp(c)}`, 5, 3600_000)
  if (!rl.ok) throw new HttpError(429, 'rate_limited', 'Too many attempts')
  const body = parse(bootstrapSchema, await jsonBody(c))
  if (!timingSafeEqual(secret, body.token)) throw new HttpError(403, 'forbidden', 'Invalid bootstrap token')
  if (await one(db, 'SELECT id FROM users WHERE is_superadmin = 1')) throw new HttpError(409, 'already_bootstrapped', 'A superadmin already exists')
  checkPassword(body.password)
  const now = Date.now()
  const id = newId('u_', now)
  const email = body.email.trim().toLowerCase()
  if (await one(db, 'SELECT id FROM users WHERE email = ?', [email])) throw new HttpError(409, 'email_taken', 'Email already registered')
  await db.batch([
    { sql: 'INSERT INTO users (id, email, name, is_superadmin, created_at) VALUES (?, ?, ?, 1, ?)', params: [id, email, body.name ?? null, now] },
    { sql: 'INSERT INTO credentials (user_id, password_hash, updated_at) VALUES (?, ?, ?)', params: [id, await hashPassword(body.password), now] },
  ])
  await audit(db, { tenantId: null, actorUserId: id, action: 'superadmin.bootstrapped', entityType: 'user', entityId: id })
  return c.json({ ok: true }, 201)
})
