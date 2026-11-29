import { describe, expect, it } from 'vitest'
import { decryptSecret } from '../src/lib/crypto'
import { num, one } from '../src/ports/db'
import { engines, makeWorld, TEST_KEY, textMsg, waPayload } from './support/harness'

describe.each(engines)('API on %s', (_name, make) => {
  describe('auth', () => {
    it('signup creates tenant+owner+session; /me works; logout kills the session', async () => {
      const w = await makeWorld(make)
      const { c, tenantId } = await w.signup('Owner@Example.com')
      const me = await c.get('/api/auth/me')
      expect(me.status).toBe(200)
      expect(me.json.user.email).toBe('owner@example.com')
      expect(me.json.tenants[0]).toMatchObject({ id: tenantId, role: 'owner', status: 'trial', plan: 'trial' })
      expect(me.json.tenants[0].trialEndsAt).toBeGreaterThan(Date.now())
      const out = await c.post('/api/auth/logout')
      expect(out.status).toBe(200)
      expect((await c.get('/api/auth/me')).status).toBe(401)
    })

    it('stores only a hash of the session token and a PBKDF2 password hash', async () => {
      const w = await makeWorld(make)
      const { c } = await w.signup('a@example.com')
      const token = c.cookie.split('=')[1]
      const rows = (await w.db.query('SELECT id FROM sessions')).rows
      expect(rows).toHaveLength(1)
      expect(String(rows[0].id)).not.toBe(token)
      const cred = await one(w.db, 'SELECT password_hash FROM credentials')
      expect(String(cred!.password_hash)).toMatch(/^pbkdf2-sha256\$\d+\$/)
      expect(String(cred!.password_hash)).not.toContain('correct-horse')
    })

    it('rejects duplicate email, weak password and invalid input', async () => {
      const w = await makeWorld(make)
      await w.signup('dup@example.com')
      const c = w.client('203.0.113.9')
      expect((await c.post('/api/auth/signup', { email: 'dup@example.com', password: 'correct-horse-battery', businessName: 'X Co' })).json.error.code).toBe('email_taken')
      expect((await c.post('/api/auth/signup', { email: 'new@example.com', password: 'short', businessName: 'X Co' })).json.error.code).toBe('weak_password')
      expect((await c.post('/api/auth/signup', { email: 'nope', password: 'correct-horse-battery', businessName: 'X Co' })).status).toBe(422)
    })

    it('login: wrong password and unknown email give the same 401; success sets a cookie', async () => {
      const w = await makeWorld(make)
      await w.signup('u@example.com')
      const c = w.client('203.0.113.50')
      const bad = await c.post('/api/auth/login', { email: 'u@example.com', password: 'wrong-password-1' })
      const unknown = await c.post('/api/auth/login', { email: 'ghost@example.com', password: 'wrong-password-1' })
      expect(bad.status).toBe(401)
      expect(unknown.status).toBe(401)
      expect(bad.json.error.message).toBe(unknown.json.error.message)
      const ok = await c.post('/api/auth/login', { email: 'u@example.com', password: 'correct-horse-battery' })
      expect(ok.status).toBe(200)
      expect((await c.get('/api/auth/me')).status).toBe(200)
    })

    it('login is rate limited per account (10 / 15 min) with Retry-After', async () => {
      const w = await makeWorld(make)
      await w.signup('victim@example.com')
      const c = w.client('203.0.113.60')
      let last: any
      for (let i = 0; i < 11; i++) last = await c.post('/api/auth/login', { email: 'victim@example.com', password: 'guess-guess-guess' })
      expect(last.status).toBe(429)
      expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(0)
      // even the right password is refused while locked
      expect((await c.post('/api/auth/login', { email: 'victim@example.com', password: 'correct-horse-battery' })).status).toBe(429)
    })

    it('signup is rate limited per IP', async () => {
      const w = await makeWorld(make)
      let last = 0
      for (let i = 0; i < 11; i++) {
        const r = await w.client('198.51.100.7').post('/api/auth/signup', { email: `s${i}@example.com`, password: 'correct-horse-battery', businessName: 'Rate Co' })
        last = r.status
      }
      expect(last).toBe(429)
    })

    it('blocks cross-origin writes (CSRF) but allows same-origin and webhooks', async () => {
      const w = await makeWorld(make)
      const c = w.client()
      const evil = await c.post('/api/auth/login', { email: 'a@example.com', password: 'x' }, { origin: 'https://evil.example' })
      expect(evil.status).toBe(403)
      expect(evil.json.error.code).toBe('bad_origin')
      const same = await c.post('/api/auth/login', { email: 'a@example.com', password: 'x' }, { origin: 'http://localhost' })
      expect(same.status).toBe(401)
    })

    it('bootstrap: 404 without token secret, works once with it, then locks', async () => {
      const off = await makeWorld(make, { BOOTSTRAP_TOKEN: undefined })
      expect((await off.client().post('/api/auth/bootstrap', { token: 'x', email: 'root@example.com', password: 'long-enough-password' })).status).toBe(404)
      const w = await makeWorld(make)
      const c = w.client()
      expect((await c.post('/api/auth/bootstrap', { token: 'wrong', email: 'root@example.com', password: 'long-enough-password' })).status).toBe(403)
      expect((await c.post('/api/auth/bootstrap', { token: 'bootstrap-secret', email: 'root@example.com', password: 'long-enough-password' })).status).toBe(201)
      expect((await c.post('/api/auth/bootstrap', { token: 'bootstrap-secret', email: 'root2@example.com', password: 'long-enough-password' })).json.error.code).toBe('already_bootstrapped')
      expect((await c.post('/api/auth/login', { email: 'root@example.com', password: 'long-enough-password' })).status).toBe(200)
      expect((await c.get('/api/admin/usage')).status).toBe(200)
    })
  })

  describe('tenant isolation and RBAC', () => {
    it('a user cannot see or touch another tenant (404, never 403)', async () => {
      const w = await makeWorld(make)
      const a = await w.signup('a@example.com', 'Alpha Foods', '203.0.113.11')
      const b = await w.signup('b@example.com', 'Beta Bakes', '203.0.113.12')
      for (const path of ['', '/conversations', '/contacts', '/audit', '/export']) {
        const r = await b.c.get(`/api/tenants/${a.tenantId}${path}`)
        expect(r.status, path).toBe(404)
      }
      expect((await b.c.put(`/api/tenants/${a.tenantId}/whatsapp`, { phoneNumberId: '1234567890', accessToken: 'EAAGtoken-long-enough' })).status).toBe(404)
      expect((await b.c.post(`/api/tenants/${a.tenantId}/erase`, { confirm: a.slug })).status).toBe(404)
      expect((await a.c.get(`/api/tenants/${a.tenantId}`)).status).toBe(200)
    })

    it('unauthenticated requests are 401', async () => {
      const w = await makeWorld(make)
      const a = await w.signup('a@example.com')
      expect((await w.client().get(`/api/tenants/${a.tenantId}`)).status).toBe(401)
      expect((await w.client().get('/api/admin/usage')).status).toBe(401)
    })

    it('non-superadmins are forbidden from admin routes', async () => {
      const w = await makeWorld(make)
      const a = await w.signup('a@example.com')
      expect((await a.c.get('/api/admin/usage')).status).toBe(403)
      expect((await a.c.get('/api/admin/tenants')).status).toBe(403)
    })

    it('role limits: viewer reads only, agent replies but cannot connect WhatsApp, manager cannot erase', async () => {
      const w = await makeWorld(make)
      const o = await w.signup('owner@example.com', 'Role Co')
      const mk = async (email: string, role: string) => {
        const u = await w.signup(email, `${role} personal`, `203.0.113.${20 + Math.floor(Math.random() * 200)}`)
        await w.db.query('INSERT INTO memberships (tenant_id, user_id, role, created_at) SELECT ?, id, ?, ? FROM users WHERE email = ?', [o.tenantId, role, Date.now(), email])
        return u.c
      }
      const viewer = await mk('viewer@example.com', 'viewer')
      const agent = await mk('agent@example.com', 'agent')
      const manager = await mk('manager@example.com', 'manager')
      const conn = { phoneNumberId: '1234567890', accessToken: 'EAAGtoken-long-enough' }
      expect((await viewer.get(`/api/tenants/${o.tenantId}/conversations`)).status).toBe(200)
      expect((await viewer.get(`/api/tenants/${o.tenantId}/audit`)).status).toBe(403)
      expect((await viewer.patch(`/api/tenants/${o.tenantId}/conversations/x`, { markRead: true })).status).toBe(403)
      expect((await agent.patch(`/api/tenants/${o.tenantId}/conversations/x`, { markRead: true })).status).toBe(404) // allowed, conversation just does not exist
      expect((await agent.put(`/api/tenants/${o.tenantId}/whatsapp`, conn)).status).toBe(403)
      expect((await manager.get(`/api/tenants/${o.tenantId}/audit`)).status).toBe(200)
      expect((await manager.put(`/api/tenants/${o.tenantId}/whatsapp`, conn)).status).toBe(403)
      expect((await manager.post(`/api/tenants/${o.tenantId}/erase`, { confirm: o.slug })).status).toBe(403)
      expect((await manager.get(`/api/tenants/${o.tenantId}/export`)).status).toBe(403)
    })

    it('suspended tenant is read-only; superadmin can act on any tenant as manager but not as owner', async () => {
      const w = await makeWorld(make)
      const o = await w.signup('owner@example.com', 'Susp Co')
      const root = w.client('203.0.113.99')
      await root.post('/api/auth/bootstrap', { token: 'bootstrap-secret', email: 'root@example.com', password: 'long-enough-password' })
      await root.post('/api/auth/login', { email: 'root@example.com', password: 'long-enough-password' })
      expect((await root.get(`/api/tenants/${o.tenantId}/audit`)).status).toBe(200)
      expect((await root.get(`/api/tenants/${o.tenantId}/export`)).status).toBe(403)
      expect((await root.patch(`/api/admin/tenants/${o.tenantId}`, { status: 'suspended', reason: 'unpaid' })).status).toBe(200)
      const conn = { phoneNumberId: '1234567890', accessToken: 'EAAGtoken-long-enough' }
      const blocked = await o.c.put(`/api/tenants/${o.tenantId}/whatsapp`, conn)
      expect(blocked.status).toBe(403)
      expect(blocked.json.error.code).toBe('tenant_inactive')
      expect((await o.c.get(`/api/tenants/${o.tenantId}`)).status).toBe(200)
      const log = (await o.c.get(`/api/tenants/${o.tenantId}/audit`)).json.entries.map((e: any) => e.action)
      expect(log).toContain('tenant.status_changed')
    })

    it('WhatsApp token is stored encrypted, bound to the tenant, and one phone number maps to one tenant', async () => {
      const w = await makeWorld(make)
      const a = await w.signup('a@example.com', 'Alpha', '203.0.113.31')
      const b = await w.signup('b@example.com', 'Beta', '203.0.113.32')
      const conn = { phoneNumberId: '1234567890', wabaId: '99887766', displayPhone: '+91 90000 00000', accessToken: 'EAAGtoken-long-enough' }
      const r = await a.c.put(`/api/tenants/${a.tenantId}/whatsapp`, conn)
      expect(r.status).toBe(201)
      expect(r.json.status).toBe('pending')
      const row = await one(w.db, 'SELECT access_token_enc FROM wa_connections WHERE tenant_id = ?', [a.tenantId])
      const enc = String(row!.access_token_enc)
      expect(enc).not.toContain('EAAG')
      expect(await decryptSecret(TEST_KEY, enc, a.tenantId)).toBe(conn.accessToken)
      await expect(decryptSecret(TEST_KEY, enc, b.tenantId)).rejects.toBeTruthy()
      const clash = await b.c.put(`/api/tenants/${b.tenantId}/whatsapp`, conn)
      expect(clash.status).toBe(409)
      const view = await a.c.get(`/api/tenants/${a.tenantId}`)
      expect(JSON.stringify(view.json)).not.toContain('access_token')
      expect(JSON.stringify(view.json)).not.toContain('EAAG')
    })

    it('refuses to store secrets when ENCRYPTION_KEY is missing', async () => {
      const w = await makeWorld(make, { ENCRYPTION_KEY: undefined })
      const a = await w.signup('a@example.com')
      const r = await a.c.put(`/api/tenants/${a.tenantId}/whatsapp`, { phoneNumberId: '1234567890', accessToken: 'EAAGtoken-long-enough' })
      expect(r.status).toBe(503)
    })
  })

  describe('WhatsApp webhook', () => {
    const PNID = '555000111'
    async function connected(w: Awaited<ReturnType<typeof makeWorld>>, email = 'a@example.com', biz = 'Alpha', pnid = PNID) {
      const t = await w.signup(email, biz, `203.0.113.${Math.floor(Math.random() * 200) + 1}`)
      await t.c.put(`/api/tenants/${t.tenantId}/whatsapp`, { phoneNumberId: pnid, accessToken: 'EAAGtoken-long-enough' })
      return t
    }

    it('GET handshake echoes the challenge only with the right verify token', async () => {
      const w = await makeWorld(make)
      const ok = await w.call('/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345')
      expect(ok.status).toBe(200)
      expect(await ok.text()).toBe('12345')
      expect((await w.call('/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1')).status).toBe(403)
      expect((await w.call('/api/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=1')).status).toBe(403)
      const unconfigured = await makeWorld(make, { META_VERIFY_TOKEN: undefined })
      expect((await unconfigured.call('/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=&hub.challenge=1')).status).toBe(503)
    })

    it('POST rejects missing/forged/stale-body signatures and stores nothing', async () => {
      const w = await makeWorld(make)
      await connected(w)
      const raw = JSON.stringify(waPayload(PNID, { messages: [textMsg('wamid.1', '919800000001', 'hi')] }))
      const none = await w.call('/api/webhooks/whatsapp', { method: 'POST', body: raw })
      expect(none.status).toBe(401)
      const forged = await w.signedWebhook(JSON.parse(raw), 'wrong-secret')
      expect(forged.status).toBe(401)
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM webhook_inbox'))!.n)).toBe(0)
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages'))!.n)).toBe(0)
      const nosecret = await makeWorld(make, { META_APP_SECRET: undefined })
      expect((await nosecret.signedWebhook(JSON.parse(raw))).status).toBe(503)
    })

    it('valid inbound message creates contact, conversation, message; second delivery is a duplicate', async () => {
      const w = await makeWorld(make)
      const t = await connected(w)
      const payload = waPayload(PNID, { contacts: [{ wa_id: '919800000001', profile: { name: 'Priya' } }], messages: [textMsg('wamid.A', '919800000001', 'Hello!')] })
      const r1 = await w.signedWebhook(payload)
      expect(r1.status).toBe(200)
      expect(((await r1.json()) as any).queued).toBe(1)
      const r2 = await w.signedWebhook(payload)
      expect(((await r2.json()) as any)).toMatchObject({ queued: 0, duplicates: 1 })
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages'))!.n)).toBe(1)
      const convs = await t.c.get(`/api/tenants/${t.tenantId}/conversations`)
      expect(convs.json.conversations).toHaveLength(1)
      expect(convs.json.conversations[0]).toMatchObject({ wa_id: '919800000001', name: 'Priya', status: 'open' })
      expect(num(convs.json.conversations[0].unread_count)).toBe(1)
      const msgs = await t.c.get(`/api/tenants/${t.tenantId}/conversations/${convs.json.conversations[0].id}/messages`)
      expect(msgs.json.messages[0]).toMatchObject({ direction: 'in', type: 'text', body: 'Hello!' })
      const inbox = await one(w.db, 'SELECT status, payload FROM webhook_inbox')
      expect(inbox).toMatchObject({ status: 'done', payload: '' })
    })

    it('routes by phone_number_id: messages for unknown numbers are dropped, tenants never mix', async () => {
      const w = await makeWorld(make)
      const a = await connected(w, 'a@example.com', 'Alpha', '111111111')
      const b = await connected(w, 'b@example.com', 'Beta', '222222222')
      await w.signedWebhook(waPayload('111111111', { messages: [textMsg('wamid.a1', '919800000001', 'for alpha')] }))
      await w.signedWebhook(waPayload('222222222', { messages: [textMsg('wamid.b1', '919800000001', 'for beta')] }))
      const unknown = await w.signedWebhook(waPayload('999999999', { messages: [textMsg('wamid.z1', '919800000001', 'lost')] }))
      expect(((await unknown.json()) as any).unroutable).toBe(1)
      const ca = (await a.c.get(`/api/tenants/${a.tenantId}/conversations`)).json.conversations
      const cb = (await b.c.get(`/api/tenants/${b.tenantId}/conversations`)).json.conversations
      expect(ca).toHaveLength(1)
      expect(cb).toHaveLength(1)
      expect(ca[0].id).not.toBe(cb[0].id)
      expect(ca[0].contact_id).not.toBe(cb[0].contact_id) // same phone, two tenants, two separate contacts
      const ma = (await a.c.get(`/api/tenants/${a.tenantId}/conversations/${ca[0].id}/messages`)).json.messages
      expect(ma.map((m: any) => m.body)).toEqual(['for alpha'])
      expect((await a.c.get(`/api/tenants/${a.tenantId}/conversations/${cb[0].id}/messages`)).status).toBe(404)
    })

    it('status updates are monotonic: read is never downgraded by a late delivered', async () => {
      const w = await makeWorld(make)
      const t = await connected(w)
      const conv = 'v_test'
      await w.db.batch([
        { sql: `INSERT INTO contacts (id, tenant_id, wa_id, created_at, updated_at) VALUES ('c1', ?, '919800000001', 1, 1)`, params: [t.tenantId] },
        { sql: `INSERT INTO conversations (id, tenant_id, contact_id, last_message_at, created_at) VALUES (?, ?, 'c1', 1, 1)`, params: [conv, t.tenantId] },
        { sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, body, status, status_rank, created_at) VALUES ('m1', ?, ?, 'wamid.out1', 'out', 'text', 'hi', 'sent', 1, 1)`, params: [t.tenantId, conv] },
      ])
      const st = (status: string, ts: number) => waPayload(PNID, { statuses: [{ id: 'wamid.out1', status, timestamp: String(ts), recipient_id: '919800000001', pricing: { category: 'utility' } }] })
      await w.signedWebhook(st('read', 1_700_000_300))
      await w.signedWebhook(st('delivered', 1_700_000_200))
      const m = await one(w.db, `SELECT status, status_rank, pricing_category FROM messages WHERE id = 'm1'`)
      expect(m).toMatchObject({ status: 'read', pricing_category: 'utility' })
      expect(num(m!.status_rank)).toBe(3)
      await w.signedWebhook(waPayload(PNID, { statuses: [{ id: 'wamid.out1', status: 'failed', timestamp: '1700000400', errors: [{ code: 131047, title: 'Re-engagement message' }] }] }))
      const f = await one(w.db, `SELECT status, error FROM messages WHERE id = 'm1'`)
      expect(f!.status).toBe('failed')
      expect(String(f!.error)).toContain('131047')
    })

    it("a status from one tenant's number cannot alter another tenant's message", async () => {
      const w = await makeWorld(make)
      const a = await connected(w, 'a@example.com', 'Alpha', '111111111')
      await connected(w, 'b@example.com', 'Beta', '222222222')
      await w.db.batch([
        { sql: `INSERT INTO contacts (id, tenant_id, wa_id, created_at, updated_at) VALUES ('c1', ?, '9198', 1, 1)`, params: [a.tenantId] },
        { sql: `INSERT INTO conversations (id, tenant_id, contact_id, last_message_at, created_at) VALUES ('v1', ?, 'c1', 1, 1)`, params: [a.tenantId] },
        { sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, status, status_rank, created_at) VALUES ('m1', ?, 'v1', 'wamid.alpha', 'out', 'text', 'sent', 1, 1)`, params: [a.tenantId] },
      ])
      await w.signedWebhook(waPayload('222222222', { statuses: [{ id: 'wamid.alpha', status: 'read', timestamp: '1700000000' }] }))
      expect((await one(w.db, `SELECT status FROM messages WHERE id = 'm1'`))!.status).toBe('sent')
    })

    it('STOP opts the contact out, START opts back in, both audited', async () => {
      const w = await makeWorld(make)
      const t = await connected(w)
      await w.signedWebhook(waPayload(PNID, { messages: [textMsg('wamid.1', '919800000001', 'hello')] }))
      expect((await one(w.db, 'SELECT opt_in_status FROM contacts'))!.opt_in_status).toBe('unknown')
      await w.signedWebhook(waPayload(PNID, { messages: [textMsg('wamid.2', '919800000001', ' STOP ')] }))
      const c1 = await one(w.db, 'SELECT opt_in_status, opt_out_at FROM contacts')
      expect(c1!.opt_in_status).toBe('opted_out')
      expect(c1!.opt_out_at).not.toBeNull()
      await w.signedWebhook(waPayload(PNID, { messages: [textMsg('wamid.3', '919800000001', 'start')] }))
      expect((await one(w.db, 'SELECT opt_in_status, opt_in_source FROM contacts'))).toMatchObject({ opt_in_status: 'opted_in', opt_in_source: 'keyword' })
      await w.signedWebhook(waPayload(PNID, { messages: [textMsg('wamid.4', '919800000001', 'please stop the delivery at noon')] }))
      expect((await one(w.db, 'SELECT opt_in_status FROM contacts'))!.opt_in_status).toBe('opted_in') // sentence containing "stop" is not an opt-out
      const actions = (await t.c.get(`/api/tenants/${t.tenantId}/audit`)).json.entries.map((e: any) => e.action)
      expect(actions).toEqual(expect.arrayContaining(['contact.opted_out', 'contact.opted_in']))
    })

    it('handles buttons, lists, media and unknown message types without crashing', async () => {
      const w = await makeWorld(make)
      const t = await connected(w)
      const ts = '1700000000'
      await w.signedWebhook(waPayload(PNID, { messages: [
        { id: 'w1', from: '9198', timestamp: ts, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'btn_menu', title: 'Menu' } } },
        { id: 'w2', from: '9198', timestamp: ts, type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'row_1', title: 'Laddu' } } },
        { id: 'w3', from: '9198', timestamp: ts, type: 'image', image: { id: 'media1', mime_type: 'image/jpeg', caption: 'look' } },
        { id: 'w4', from: '9198', timestamp: ts, type: 'reaction', reaction: { emoji: 'x' } },
      ] }))
      const conv = (await t.c.get(`/api/tenants/${t.tenantId}/conversations`)).json.conversations[0]
      const msgs = (await t.c.get(`/api/tenants/${t.tenantId}/conversations/${conv.id}/messages`)).json.messages
      expect(msgs.map((m: any) => m.type).sort()).toEqual(['button', 'image', 'list', 'unsupported'])
    })

    it('a poison message is retried then parked as failed, and does not block others', async () => {
      const w = await makeWorld(make)
      const t = await connected(w)
      await w.db.query(`INSERT INTO webhook_inbox (id, source, tenant_id, dedupe_key, payload, received_at) VALUES ('p1', 'whatsapp', ?, 'bad', 'not json', 1)`, [t.tenantId])
      const { drainInbox } = await import('../src/services/whatsapp')
      for (let i = 0; i < 5; i++) await drainInbox(w.db)
      const p = await one(w.db, `SELECT status, attempts, last_error FROM webhook_inbox WHERE id = 'p1'`)
      expect(p!.status).toBe('failed')
      expect(num(p!.attempts)).toBe(5)
      await w.signedWebhook(waPayload(PNID, { messages: [textMsg('wamid.ok', '9198', 'fine')] }))
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages'))!.n)).toBe(1)
    })

    it('rejects oversized payloads and malformed JSON (after a valid signature)', async () => {
      const w = await makeWorld(make)
      const big = 'x'.repeat(1_100_000)
      const r = await w.call('/api/webhooks/whatsapp', { method: 'POST', body: big, headers: { 'content-type': 'application/json' } })
      expect(r.status).toBe(413)
      const { hmacSha256Hex } = await import('../src/lib/crypto')
      const raw = '{not json'
      const bad = await w.call('/api/webhooks/whatsapp', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': 'sha256=' + (await hmacSha256Hex('meta-app-secret-for-tests', raw)) } })
      expect(bad.status).toBe(400)
    })
  })

  describe('data rights, archival and operations', () => {
    it('contact erasure removes messages/conversation/contact but keeps an opted-out suppression stub', async () => {
      const w = await makeWorld(make)
      const t = await w.signup('a@example.com')
      await t.c.put(`/api/tenants/${t.tenantId}/whatsapp`, { phoneNumberId: '555000111', accessToken: 'EAAGtoken-long-enough' })
      await w.signedWebhook(waPayload('555000111', { contacts: [{ wa_id: '9198', profile: { name: 'Ravi' } }], messages: [textMsg('wamid.1', '9198', 'hi'), textMsg('wamid.2', '9198', 'stop')] }))
      await w.signedWebhook(waPayload('555000111', { messages: [textMsg('wamid.3', '9197', 'hello')] }))
      const contacts = (await t.c.get(`/api/tenants/${t.tenantId}/contacts`)).json.contacts
      const optedOut = contacts.find((c: any) => c.wa_id === '9198')
      const normal = contacts.find((c: any) => c.wa_id === '9197')
      const r1 = await t.c.del(`/api/tenants/${t.tenantId}/contacts/${optedOut.id}`)
      expect(r1.json).toMatchObject({ erased: true, retainedForSuppression: true })
      const stub = await one(w.db, 'SELECT name, opt_in_status FROM contacts WHERE id = ?', [optedOut.id])
      expect(stub).toMatchObject({ name: null, opt_in_status: 'opted_out' })
      const r2 = await t.c.del(`/api/tenants/${t.tenantId}/contacts/${normal.id}`)
      expect(r2.json).toMatchObject({ erased: true, retainedForSuppression: false })
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages'))!.n)).toBe(0)
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM conversations'))!.n)).toBe(0)
      expect(await one(w.db, 'SELECT id FROM contacts WHERE id = ?', [normal.id])).toBeNull()
    })

    it('export contains tenant data and never secrets', async () => {
      const w = await makeWorld(make)
      const t = await w.signup('a@example.com')
      await t.c.put(`/api/tenants/${t.tenantId}/whatsapp`, { phoneNumberId: '555000111', accessToken: 'EAAGtoken-long-enough' })
      await w.signedWebhook(waPayload('555000111', { messages: [textMsg('wamid.1', '9198', 'hi')] }))
      const r = await t.c.get(`/api/tenants/${t.tenantId}/export`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-disposition')).toContain('attachment')
      expect(r.json.format).toBe('whatsapp-auto.tenant-export.v1')
      expect(r.json.messages).toHaveLength(1)
      expect(r.json.contacts).toHaveLength(1)
      expect(r.json.members[0].email).toBe('a@example.com')
      expect(r.text).not.toMatch(/access_token|password_hash|EAAG|pbkdf2/)
    })

    it('tenant erase needs the slug, wipes only that tenant, removes orphan users, keeps other tenants intact', async () => {
      const w = await makeWorld(make)
      const a = await w.signup('a@example.com', 'Alpha', '203.0.113.41')
      const b = await w.signup('b@example.com', 'Beta', '203.0.113.42')
      for (const [t, p] of [[a, '111111111'], [b, '222222222']] as const) await t.c.put(`/api/tenants/${t.tenantId}/whatsapp`, { phoneNumberId: p, accessToken: 'EAAGtoken-long-enough' })
      await w.signedWebhook(waPayload('111111111', { messages: [textMsg('wamid.a', '9198', 'alpha')] }))
      await w.signedWebhook(waPayload('222222222', { messages: [textMsg('wamid.b', '9198', 'beta')] }))
      expect((await a.c.post(`/api/tenants/${a.tenantId}/erase`, { confirm: 'wrong' })).status).toBe(422)
      const r = await a.c.post(`/api/tenants/${a.tenantId}/erase`, { confirm: a.slug })
      expect(r.status).toBe(200)
      expect(r.json).toMatchObject({ erased: true, usersRemoved: 1 })
      expect(await one(w.db, 'SELECT id FROM users WHERE email = ?', ['a@example.com'])).toBeNull()
      expect(await one(w.db, 'SELECT id FROM wa_connections WHERE tenant_id = ?', [a.tenantId])).toBeNull()
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages WHERE tenant_id = ?', [a.tenantId]))!.n)).toBe(0)
      const stub = await one(w.db, 'SELECT name, status FROM tenants WHERE id = ?', [a.tenantId])
      expect(stub).toMatchObject({ name: 'erased', status: 'closed' })
      expect((await a.c.get(`/api/tenants/${a.tenantId}`)).status).toBe(401) // session deleted with the user
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages WHERE tenant_id = ?', [b.tenantId]))!.n)).toBe(1)
      expect((await b.c.get(`/api/tenants/${b.tenantId}/conversations`)).json.conversations).toHaveLength(1)
    })

    it('maintenance archives old messages to the file store BEFORE deleting, prunes sessions/inbox, and is claimed once per interval', async () => {
      const { runMaintenance, ARCHIVE_AFTER_DAYS, MIN_INTERVAL_MS } = await import('../src/services/maintenance')
      const w = await makeWorld(make)
      const t = await w.signup('a@example.com')
      const now = 1_800_000_000_000
      const old = now - (ARCHIVE_AFTER_DAYS + 1) * 86400_000
      await w.db.batch([
        { sql: `INSERT INTO contacts (id, tenant_id, wa_id, created_at, updated_at) VALUES ('c1', ?, '9198', 1, 1)`, params: [t.tenantId] },
        { sql: `INSERT INTO conversations (id, tenant_id, contact_id, last_message_at, created_at) VALUES ('v1', ?, 'c1', 1, 1)`, params: [t.tenantId] },
        { sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, body, status, created_at) VALUES ('old', ?, 'v1', 'w.old', 'in', 'text', 'ancient', 'received', ?)`, params: [t.tenantId, old] },
        { sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, body, status, created_at) VALUES ('new', ?, 'v1', 'w.new', 'in', 'text', 'fresh', 'received', ?)`, params: [t.tenantId, now - 1000] },
        { sql: `INSERT INTO sessions (id, user_id, created_at, expires_at) SELECT 'expired', id, 1, 2 FROM users`, params: [] },
        { sql: `INSERT INTO webhook_inbox (id, source, dedupe_key, payload, status, received_at, processed_at) VALUES ('i1', 'whatsapp', 'k', '', 'done', 1, 1)`, params: [] },
      ])
      const puts: Record<string, string> = {}
      const order: string[] = []
      const files = { put: async (k: string, v: string) => { puts[k] = v; order.push('put') } }
      const origQuery = w.db.query.bind(w.db)
      w.db.query = (async (sql: string, p?: any) => { if (/DELETE FROM messages/.test(sql)) order.push('delete'); return origQuery(sql, p) }) as any
      const r = await runMaintenance(w.db, files, now)
      w.db.query = origQuery
      expect(r).toMatchObject({ ran: true, archivedMessages: 1, inbox: 1 })
      expect(r.sessions).toBeGreaterThanOrEqual(1)
      expect(order).toEqual(['put', 'delete'])
      const [key, body] = Object.entries(puts)[0]
      expect(key.startsWith(`archive/${t.tenantId}/`)).toBe(true)
      expect(body).toContain('ancient')
      expect(body).not.toContain('fresh')
      expect((await w.db.query('SELECT id FROM messages')).rows.map((x) => x.id)).toEqual(['new'])
      expect((await runMaintenance(w.db, files, now + 1000)).ran).toBe(false)
      expect((await runMaintenance(w.db, files, now + MIN_INTERVAL_MS + 1)).ran).toBe(true)
    })

    it('if the file store fails, nothing is deleted from the database', async () => {
      const { archiveOldMessages, ARCHIVE_AFTER_DAYS } = await import('../src/services/maintenance')
      const w = await makeWorld(make)
      const t = await w.signup('a@example.com')
      const now = 1_800_000_000_000
      await w.db.batch([
        { sql: `INSERT INTO contacts (id, tenant_id, wa_id, created_at, updated_at) VALUES ('c1', ?, '9198', 1, 1)`, params: [t.tenantId] },
        { sql: `INSERT INTO conversations (id, tenant_id, contact_id, last_message_at, created_at) VALUES ('v1', ?, 'c1', 1, 1)`, params: [t.tenantId] },
        { sql: `INSERT INTO messages (id, tenant_id, conversation_id, wa_message_id, direction, type, status, created_at) VALUES ('old', ?, 'v1', 'w.old', 'in', 'text', 'received', ?)`, params: [t.tenantId, now - (ARCHIVE_AFTER_DAYS + 5) * 86400_000] },
      ])
      await expect(archiveOldMessages(w.db, { put: async () => { throw new Error('R2 down') } }, now)).rejects.toThrow('R2 down')
      expect(num((await one(w.db, 'SELECT COUNT(*) AS n FROM messages'))!.n)).toBe(1)
    })

    it('admin usage report shows free-tier lines with 70% / 90% alert levels', async () => {
      const w = await makeWorld(make)
      const root = w.client('203.0.113.77')
      await root.post('/api/auth/bootstrap', { token: 'bootstrap-secret', email: 'root@example.com', password: 'long-enough-password' })
      await root.post('/api/auth/login', { email: 'root@example.com', password: 'long-enough-password' })
      const today = new Date().toISOString().slice(0, 10)
      await w.db.batch([
        { sql: `INSERT INTO usage_daily (day, metric, tenant_id, value) VALUES (?, 'd1_rows_written', '', 75000)`, params: [today] },
        { sql: `INSERT INTO usage_daily (day, metric, tenant_id, value) VALUES (?, 'worker_requests', '', 95000)`, params: [today] },
        { sql: `INSERT INTO platform_state (key, value, updated_at) VALUES ('d1_db_bytes', '10000000', 1)`, params: [] },
      ])
      const r = await root.get('/api/admin/usage')
      expect(r.status).toBe(200)
      const by = Object.fromEntries(r.json.lines.map((l: any) => [l.key, l]))
      expect(by.d1_rows_written).toMatchObject({ used: 75000, limit: 100000, level: 'warn', pct: 75 })
      expect(by.worker_requests.level).toBe('critical')
      expect(by.d1_db_bytes.level).toBe('ok')
      expect(r.json.worst).toBe('critical')
      expect(r.json.undercountNote).toMatch(/under-count/)
    })

    it('adds security headers and request ids, and never leaks internals on 500', async () => {
      const w = await makeWorld(make)
      const r = await w.call('/api/health')
      expect(r.headers.get('x-content-type-options')).toBe('nosniff')
      expect(r.headers.get('x-frame-options')).toBe('DENY')
      expect(r.headers.get('x-request-id')).toBeTruthy()
      const a = await w.signup('a@example.com')
      await w.db.query('DROP TABLE audit_log') // force an internal failure
      const bad = await a.c.get(`/api/tenants/${a.tenantId}/audit`)
      expect(bad.status).toBe(500)
      expect(bad.json.error.code).toBe('internal')
      expect(bad.text).not.toMatch(/audit_log|SQL|stack/i)
    })
  })
})
