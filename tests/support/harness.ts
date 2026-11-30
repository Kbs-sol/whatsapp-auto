import { createApp } from '../../src/app'
import type { Bindings } from '../../src/env'
import type { Db } from '../../src/ports/db'
import { hmacSha256Hex } from '../../src/lib/crypto'
import { resetMemLimits } from '../../src/lib/ratelimit'
import { migrationFiles, splitSql } from './migrations'
import { PgliteDb } from './pglite'
import { SqliteDb } from './sqlite'

export type Harness = Db & { exec(sql: string): Promise<void>; reset?(): Promise<void> }

export const engines: [string, () => Harness][] = [
  ['sqlite', () => new SqliteDb()],
  ['postgres', () => new PgliteDb()],
]

export async function migratedDb(make: () => Harness): Promise<Harness> {
  const db = make()
  await db.reset?.()
  for (const f of migrationFiles()) for (const s of splitSql(f.sql)) await db.exec(s)
  return db
}

export const TEST_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8' // 32 bytes base64url
export const APP_SECRET = 'meta-app-secret-for-tests'
export const VERIFY_TOKEN = 'verify-me'

export const testEnv = (extra: Partial<Bindings> = {}): Bindings => ({
  DB: undefined as any,
  ENCRYPTION_KEY: TEST_KEY,
  META_APP_SECRET: APP_SECRET,
  META_VERIFY_TOKEN: VERIFY_TOKEN,
  BOOTSTRAP_TOKEN: 'bootstrap-secret',
  ...extra,
})

export async function makeWorld(make: () => Harness, envExtra: Partial<Bindings> = {}) {
  resetMemLimits()
  const db = await migratedDb(make)
  const app = createApp(() => db)
  const env = testEnv(envExtra)
  const call = (path: string, init: RequestInit = {}) => app.request(path, init, env)

  /** A browser-like client with its own cookie jar. */
  const client = (ip = '203.0.113.1') => {
    let cookie = ''
    const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const h: Record<string, string> = { 'cf-connecting-ip': ip, ...headers }
      if (cookie) h.cookie = cookie
      if (body !== undefined) h['content-type'] = 'application/json'
      const res = await call(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
      const set = res.headers.get('set-cookie')
      if (set) {
        const pair = set.split(';')[0]
        cookie = pair.endsWith('=') ? '' : pair
      }
      const text = await res.text()
      let json: any = null
      try { json = JSON.parse(text) } catch { /* not json */ }
      return { status: res.status, json, text, headers: res.headers }
    }
    return {
      get: (p: string) => send('GET', p),
      post: (p: string, b?: unknown, h?: Record<string, string>) => send('POST', p, b ?? {}, h),
      put: (p: string, b?: unknown) => send('PUT', p, b ?? {}),
      patch: (p: string, b?: unknown) => send('PATCH', p, b ?? {}),
      del: (p: string) => send('DELETE', p),
      get cookie() { return cookie },
    }
  }

  const signup = async (email: string, business = 'Acme Sweets', ip?: string) => {
    const c = client(ip)
    const r = await c.post('/api/auth/signup', { email, password: 'correct-horse-battery', businessName: business })
    if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${r.text}`)
    return { c, tenantId: r.json.tenantId as string, slug: r.json.slug as string }
  }

  const signedWebhook = async (payload: unknown, secret = APP_SECRET) => {
    const raw = JSON.stringify(payload)
    return call('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + (await hmacSha256Hex(secret, raw)) },
      body: raw,
    })
  }

  return { db, app, env, call, client, signup, signedWebhook }
}

export const waPayload = (phoneNumberId: string, opts: { messages?: any[]; statuses?: any[]; contacts?: any[] } = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'waba1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '15550001111', phone_number_id: phoneNumberId },
    contacts: opts.contacts ?? [],
    messages: opts.messages,
    statuses: opts.statuses,
  } }] }],
})

export const textMsg = (id: string, from: string, body: string, ts = 1_700_000_000) => ({ id, from, timestamp: String(ts), type: 'text', text: { body } })
