import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { WRITE_COST } from '../src/lib/capacity'
import { hmacSha256Hex } from '../src/lib/crypto'
import { resetMemLimits } from '../src/lib/ratelimit'
import { WriteMeter } from './support/writemeter'
import { APP_SECRET, migratedDb, testEnv, textMsg, waPayload } from './support/harness'
import { SqliteDb } from './support/sqlite'

/** ADR-0001 revisit trigger: if measured write cost exceeds 1.5x the planning estimate, re-open the stack decision. */
const THRESHOLD = 1.5

async function setup() {
  resetMemLimits()
  const meter = new WriteMeter(await migratedDb(() => new SqliteDb()))
  const app = createApp(() => meter)
  const env = testEnv()
  const call = (p: string, init: RequestInit = {}) => app.request(p, init, env)
  const su = await call('/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.1.1.1' }, body: JSON.stringify({ email: 'a@example.com', password: 'correct-horse-battery', businessName: 'Cost Co' }) })
  const { tenantId } = (await su.json()) as any
  const cookie = su.headers.get('set-cookie')!.split(';')[0]
  await call(`/api/tenants/${tenantId}/whatsapp`, { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ phoneNumberId: '555000111', accessToken: 'EAAGtoken-long-enough' }) })
  const hook = async (payload: unknown) => {
    const raw = JSON.stringify(payload)
    return call('/api/webhooks/whatsapp', { method: 'POST', headers: { 'x-hub-signature-256': 'sha256=' + (await hmacSha256Hex(APP_SECRET, raw)) }, body: raw })
  }
  return { meter, hook, tenantId }
}

describe('D1 rows-written cost model vs the planning constants in src/lib/capacity.ts', () => {
  it('inbound message from a NEW contact (worst case) and from a KNOWN contact', async () => {
    const { meter, hook } = await setup()
    meter.reset()
    await hook(waPayload('555000111', { messages: [textMsg('wamid.1', '9198', 'hi')] }))
    const first = meter.rows
    const firstBreakdown = { ...meter.byTable }
    meter.reset()
    await hook(waPayload('555000111', { messages: [textMsg('wamid.2', '9198', 'menu')] }))
    const known = meter.rows
    const knownBreakdown = { ...meter.byTable }
    console.log('inbound NEW contact rows written:', first, firstBreakdown)
    console.log('inbound KNOWN contact rows written:', known, knownBreakdown)
    // The planning constant is a steady-state average (mostly known contacts); judge it against the known-contact path.
    expect(known / WRITE_COST.inboundMessage).toBeLessThanOrEqual(THRESHOLD)
    expect(first).toBeGreaterThanOrEqual(known)
  })

  it('status webhook (monotonic UPDATE) stays within the estimate', async () => {
    const { meter, hook, tenantId } = await setup()
    await meter.batch([
      { sql: `INSERT INTO contacts (id, tenant_id, wa_id, created_at, updated_at) VALUES ('c1', ?, '9198', 1, 1)`, params: [tenantId] },
      { sql: `INSERT INTO conversations (id, tenant_id, contact_id, last_message_at, created_at) VALUES ('v1', ?, 'c1', 1, 1)`, params: [tenantId] },
      { sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, status, status_rank, created_at) VALUES ('m1', ?, 'v1', 'wamid.o', 'out', 'text', 'queued', 0, 1)`, params: [tenantId] },
    ])
    const per: number[] = []
    for (const s of ['sent', 'delivered', 'read']) {
      meter.reset()
      await hook(waPayload('555000111', { statuses: [{ id: 'wamid.o', status: s, timestamp: '1700000000' }] }))
      per.push(meter.rows)
    }
    console.log('status event rows written (sent, delivered, read):', per)
    for (const n of per) expect(n / WRITE_COST.statusEvent).toBeLessThanOrEqual(THRESHOLD)
  })
})
