import { one, type Db } from '../ports/db'
import { hashPassword, needsRehash, sha256Hex, verifyPassword } from '../lib/crypto'
import { newId, randomToken } from '../lib/ids'
import { HttpError, type SessionUser } from '../env'
import { auditStatement } from './audit'

export const TRIAL_DAYS = 14
export const SESSION_TTL_MS = 14 * 24 * 3600 * 1000
export const MIN_PASSWORD = 10

export function slugify(name: string): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
  return base || 'biz'
}

export function checkPassword(pw: string) {
  if (pw.length < MIN_PASSWORD) throw new HttpError(422, 'weak_password', `Password must be at least ${MIN_PASSWORD} characters`)
  if (pw.length > 200) throw new HttpError(422, 'weak_password', 'Password too long')
}

const isUnique = (e: unknown) => /unique|constraint|duplicate/i.test(String((e as Error)?.message))

export async function createSession(db: Db, userId: string, userAgent: string | null, now = Date.now()) {
  const token = randomToken(32)
  const id = await sha256Hex(token)
  await db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    [id, userId, now, now + SESSION_TTL_MS, userAgent?.slice(0, 200) ?? null])
  return { token, expiresAt: now + SESSION_TTL_MS }
}

export async function destroySession(db: Db, token: string) {
  await db.query('DELETE FROM sessions WHERE id = ?', [await sha256Hex(token)])
}

export async function sessionUser(db: Db, token: string, now = Date.now()): Promise<SessionUser | null> {
  const r = await one(
    db,
    `SELECT u.id, u.email, u.name, u.is_superadmin FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`,
    [await sha256Hex(token), now],
  )
  return r ? { id: String(r.id), email: String(r.email), name: (r.name as string | null) ?? null, isSuperadmin: Number(r.is_superadmin) === 1 } : null
}

export async function signup(
  db: Db,
  input: { email: string; password: string; businessName: string; name?: string },
  now = Date.now(),
) {
  const email = input.email.trim().toLowerCase()
  checkPassword(input.password)
  if (await one(db, 'SELECT id FROM users WHERE email = ?', [email])) throw new HttpError(409, 'email_taken', 'An account with this email already exists')
  const passwordHash = await hashPassword(input.password)
  const tenantId = newId('t_', now)
  const userId = newId('u_', now)
  let slug = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    slug = `${slugify(input.businessName)}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, 'x').slice(0, 4)}`
    try {
      await db.batch([
        { sql: 'INSERT INTO tenants (id, slug, name, status, plan, trial_ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          params: [tenantId, slug, input.businessName.trim(), 'trial', 'trial', now + TRIAL_DAYS * 86400_000, now, now] },
        { sql: 'INSERT INTO users (id, email, name, is_superadmin, created_at) VALUES (?, ?, ?, 0, ?)', params: [userId, email, input.name?.trim() || null, now] },
        { sql: 'INSERT INTO credentials (user_id, password_hash, updated_at) VALUES (?, ?, ?)', params: [userId, passwordHash, now] },
        { sql: 'INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?)', params: [tenantId, userId, 'owner', now] },
        auditStatement({ tenantId, actorUserId: userId, action: 'tenant.created', entityType: 'tenant', entityId: tenantId }, now),
      ])
      break
    } catch (e) {
      if (!isUnique(e)) throw e
      if (await one(db, 'SELECT id FROM users WHERE email = ?', [email])) throw new HttpError(409, 'email_taken', 'An account with this email already exists')
      if (attempt === 2) throw e
    }
  }
  const session = await createSession(db, userId, null, now)
  return { userId, tenantId, slug, session }
}

// Verified against this when the email is unknown, so response time does not reveal which emails exist.
let dummyHash: Promise<string> | null = null

export async function login(db: Db, emailRaw: string, password: string, userAgent: string | null, now = Date.now()) {
  const email = emailRaw.trim().toLowerCase()
  const row = await one(db, 'SELECT u.id, c.password_hash FROM users u JOIN credentials c ON c.user_id = u.id WHERE u.email = ?', [email])
  if (!row) {
    dummyHash ??= hashPassword('not-a-real-password')
    await verifyPassword(password, await dummyHash)
    throw new HttpError(401, 'invalid_credentials', 'Invalid email or password')
  }
  if (!(await verifyPassword(password, String(row.password_hash)))) throw new HttpError(401, 'invalid_credentials', 'Invalid email or password')
  if (needsRehash(String(row.password_hash))) {
    await db.query('UPDATE credentials SET password_hash = ?, updated_at = ? WHERE user_id = ?', [await hashPassword(password), now, String(row.id)])
  }
  return { userId: String(row.id), session: await createSession(db, String(row.id), userAgent, now) }
}
