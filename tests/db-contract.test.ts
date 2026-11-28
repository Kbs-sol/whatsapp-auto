import { describe, expect, it } from 'vitest'
import { num, one, type Db } from '../src/ports/db'
import { migrationFiles, splitSql } from './support/migrations'
import { PgliteDb } from './support/pglite'
import { SqliteDb } from './support/sqlite'

type Harness = Db & { exec(sql: string): Promise<void>; reset?(): Promise<void> }

async function migrated(make: () => Harness): Promise<Harness> {
  const db = make()
  await db.reset?.()
  for (const f of migrationFiles()) for (const stmt of splitSql(f.sql)) await db.exec(stmt)
  return db
}

const engines: [string, () => Harness][] = [
  ['sqlite (same family as D1)', () => new SqliteDb()],
  ['postgres (PGlite)', () => new PgliteDb()],
]

describe.each(engines)('Db port contract on %s', (_name, make) => {
  const now = 1_700_000_000_000

  it('applies all migrations unchanged', async () => {
    const db = await migrated(make)
    const r = await one(db, 'SELECT COUNT(*) AS n FROM tenants')
    expect(num(r!.n)).toBe(0)
  })

  it('round-trips rows with ? placeholders and BIGINT timestamps', async () => {
    const db = await migrated(make)
    await db.query('INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['t1', 'acme', 'Acme', now, now])
    const row = await one(db, 'SELECT * FROM tenants WHERE id = ?', ['t1'])
    expect(row!.slug).toBe('acme')
    expect(num(row!.created_at)).toBe(now)
    expect(row!.status).toBe('trial')
  })

  it('enforces unique constraints', async () => {
    const db = await migrated(make)
    const ins = () => db.query('INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [crypto.randomUUID(), 'dup', 'X', now, now])
    await ins()
    await expect(ins()).rejects.toThrow()
  })

  it('enforces foreign keys', async () => {
    const db = await migrated(make)
    await expect(
      db.query('INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?)', ['nope', 'nope', 'owner', now]),
    ).rejects.toThrow()
  })

  it('batch() is atomic: a failing statement rolls back the whole batch', async () => {
    const db = await migrated(make)
    const ins = (id: string, slug: string) => ({
      sql: 'INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      params: [id, slug, 'N', now, now],
    })
    await expect(db.batch([ins('a', 's1'), ins('b', 's1')])).rejects.toThrow()
    const r = await one(db, 'SELECT COUNT(*) AS n FROM tenants')
    expect(num(r!.n)).toBe(0)
  })

  it('webhook inbox dedupes redelivered events (idempotent ingest)', async () => {
    const db = await migrated(make)
    const sql = `INSERT INTO webhook_inbox (id, source, dedupe_key, payload, received_at)
                 VALUES (?, ?, ?, ?, ?) ON CONFLICT (source, dedupe_key) DO NOTHING`
    await db.query(sql, ['1', 'razorpay', 'evt_1', '{}', now])
    await db.query(sql, ['2', 'razorpay', 'evt_1', '{}', now]) // Razorpay retries (at-least-once)
    await db.query(sql, ['3', 'whatsapp', 'evt_1', '{}', now]) // same key, different source: allowed
    const r = await one(db, 'SELECT COUNT(*) AS n FROM webhook_inbox')
    expect(num(r!.n)).toBe(2)
  })

  it('usage counters upsert and accumulate', async () => {
    const db = await migrated(make)
    const sql = `INSERT INTO usage_daily (day, metric, tenant_id, value) VALUES (?, ?, ?, ?)
                 ON CONFLICT (day, metric, tenant_id) DO UPDATE SET value = usage_daily.value + excluded.value`
    for (let i = 0; i < 3; i++) await db.query(sql, ['2026-11-28', 'messages_in', 't1', 5])
    const r = await one(db, 'SELECT value FROM usage_daily WHERE day = ? AND metric = ? AND tenant_id = ?', ['2026-11-28', 'messages_in', 't1'])
    expect(num(r!.value)).toBe(15)
  })

  it('supports INSERT ... RETURNING', async () => {
    const db = await migrated(make)
    const r = await db.query('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?) RETURNING id', ['u1', 'a@b.co', now])
    expect(r.rows[0].id).toBe('u1')
  })
})
