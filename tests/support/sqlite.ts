import { DatabaseSync } from 'node:sqlite'
import type { Db, QueryResult, SqlValue, Statement } from '../../src/ports/db'

/** node:sqlite implementation: same engine family as D1, used for tests and local dev. */
export class SqliteDb implements Db {
  readonly dialect = 'sqlite' as const
  private db = new DatabaseSync(':memory:')
  constructor() {
    this.db.exec('PRAGMA foreign_keys = ON')
  }
  private run(sql: string, params: SqlValue[] = []): QueryResult {
    const stmt = this.db.prepare(sql)
    const returnsRows = /^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql)
    if (returnsRows) {
      const rows = stmt.all(...(params as any[])) as any[]
      return { rows, changes: 0 }
    }
    const info = stmt.run(...(params as any[]))
    return { rows: [], changes: Number(info.changes) }
  }
  async query(sql: string, params?: SqlValue[]) {
    return this.run(sql, params)
  }
  async batch(statements: Statement[]) {
    this.db.exec('BEGIN')
    try {
      const out = statements.map((s) => this.run(s.sql, s.params))
      this.db.exec('COMMIT')
      return out
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  async exec(sql: string) {
    this.db.exec(sql)
  }
}
