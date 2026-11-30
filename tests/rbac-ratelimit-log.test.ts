import { describe, expect, it, beforeEach } from 'vitest'
import { can, PERMISSIONS } from '../src/lib/rbac'
import { dbLimit, memLimit, resetMemLimits } from '../src/lib/ratelimit'
import { log, logSink, redact } from '../src/lib/log'
import { engines, migratedDb } from './support/harness'

describe('rbac', () => {
  it('roles are strictly ordered viewer < agent < manager < owner', () => {
    expect(can('viewer', 'inbox.read')).toBe(true)
    expect(can('viewer', 'inbox.reply')).toBe(false)
    expect(can('agent', 'inbox.reply')).toBe(true)
    expect(can('agent', 'catalog.write')).toBe(false)
    expect(can('manager', 'catalog.write')).toBe(true)
    expect(can('manager', 'payments.write')).toBe(false)
    expect(can('owner', 'data.erase')).toBe(true)
  })
  it('money, secrets and destructive actions are owner-only', () => {
    for (const p of ['payments.write', 'whatsapp.connect', 'billing.manage', 'members.manage', 'data.erase', 'data.export'] as const) expect(PERMISSIONS[p]).toBe('owner')
  })
})

describe('memLimit', () => {
  beforeEach(() => resetMemLimits())
  it('allows up to the limit then blocks, and resets after the window', () => {
    for (let i = 0; i < 3; i++) expect(memLimit('k', 3, 1000, 0).ok).toBe(true)
    const blocked = memLimit('k', 3, 1000, 10)
    expect(blocked.ok).toBe(false)
    expect(blocked.retryAfterSec).toBe(1)
    expect(memLimit('k', 3, 1000, 1500).ok).toBe(true)
  })
  it('keys are independent', () => {
    memLimit('a', 1, 1000, 0)
    expect(memLimit('a', 1, 1000, 1).ok).toBe(false)
    expect(memLimit('b', 1, 1000, 1).ok).toBe(true)
  })
})

describe.each(engines)('dbLimit on %s', (_n, make) => {
  it('counts, blocks over the limit, and starts a new window', async () => {
    const db = await migratedDb(make)
    const r = []
    for (let i = 0; i < 4; i++) r.push((await dbLimit(db, 'login:x', 3, 1000, 5000)).ok)
    expect(r).toEqual([true, true, true, false])
    expect((await dbLimit(db, 'login:x', 3, 1000, 7000)).ok).toBe(true)
    expect((await dbLimit(db, 'login:y', 3, 1000, 5000)).ok).toBe(true)
  })
})

describe('log redaction', () => {
  it('redacts secret-looking keys recursively and truncates long strings', () => {
    const out = redact({ user: 'a', access_token: 'EAAG', nested: { Authorization: 'Bearer x', ok: 1 }, list: [{ password: 'p' }], big: 'x'.repeat(900) }) as any
    expect(out.access_token).toBe('[redacted]')
    expect(out.nested.Authorization).toBe('[redacted]')
    expect(out.nested.ok).toBe(1)
    expect(out.list[0].password).toBe('[redacted]')
    expect(out.big.length).toBeLessThan(600)
  })
  it('emits one JSON line per call', () => {
    const lines: string[] = []
    const old = logSink.write
    logSink.write = (l) => lines.push(l)
    log('info', 'hello', { token: 'abc', n: 1 })
    logSink.write = old
    const j = JSON.parse(lines[0])
    expect(j).toMatchObject({ level: 'info', msg: 'hello', token: '[redacted]', n: 1 })
  })
})
