import { PGlite } from '@electric-sql/pglite'
import type { Db, QueryResult, SqlValue, Statement } from '../../src/ports/db'

/** Rewrites `?` placeholders to `$1..$n`. SQL in this repo must not contain literal `?` in strings. */
export function toPg(sql: string): string {
  let i = 0
  return sql.replace(/\?/g, () => `$${++i}`)
}

// One WASM Postgres per test process: creating one per test exhausts memory in small sandboxes/CI.
let shared: PGlite | null = null

/** Postgres (WASM) implementation. Proves the SQL is portable to Neon/Supabase/any Postgres. */
export class PgliteDb implements Db {
  readonly dialect = 'postgres' as const
  private pg: PGlite
  constructor() {
    shared ??= new PGlite()
    this.pg = shared
  }
  /** Drop everything so each test starts from an empty schema. */
  async reset() {
    await this.pg.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  }
  async query(sql: string, params: SqlValue[] = []): Promise<QueryResult> {
    const r = await this.pg.query(toPg(sql), params as any[])
    return { rows: r.rows as any[], changes: r.affectedRows ?? 0 }
  }
  async batch(statements: Statement[]): Promise<QueryResult[]> {
    return this.pg.transaction(async (tx) => {
      const out: QueryResult[] = []
      for (const s of statements) {
        const r = await tx.query(toPg(s.sql), (s.params ?? []) as any[])
        out.push({ rows: r.rows as any[], changes: r.affectedRows ?? 0 })
      }
      return out
    })
  }
  async exec(sql: string) {
    await this.pg.exec(sql)
  }
}
