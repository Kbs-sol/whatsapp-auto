import type { Db, QueryResult, SqlValue, Statement } from '../../src/ports/db'

/**
 * Estimates D1 "rows written" for a statement stream. D1 bills one row per table row written PLUS one per
 * index entry maintained (including the implicit index behind a TEXT PRIMARY KEY). The Db used for tests is
 * plain SQLite, which does not expose that counter, so this wrapper derives it from the real schema:
 *   INSERT  -> changes * (1 + all indexes on the table)
 *   DELETE  -> changes * (1 + all indexes on the table)
 *   UPDATE  -> changes * (1 + indexes containing a column assigned in SET)
 * It is a model, not a measurement of Cloudflare's meter; the real figure comes from D1Db.rowsWritten in production.
 */
export class WriteMeter implements Db {
  readonly dialect = 'sqlite' as const
  rows = 0
  byTable: Record<string, number> = {}
  private idx = new Map<string, string[][]>()
  constructor(private inner: Db) {}

  private async indexesOf(table: string): Promise<string[][]> {
    if (this.idx.has(table)) return this.idx.get(table)!
    const out: string[][] = []
    const list = (await this.inner.query(`SELECT name, origin FROM pragma_index_list('${table}')`)).rows
    for (const i of list) {
      const cols = (await this.inner.query(`SELECT name FROM pragma_index_info('${String(i.name)}')`)).rows.map((r) => String(r.name))
      out.push(cols)
    }
    this.idx.set(table, out)
    return out
  }

  private async account(sql: string, changes: number) {
    if (changes <= 0) return
    const s = sql.replace(/\s+/g, ' ').trim()
    let m = /^INSERT INTO (\w+)/i.exec(s)
    let cost = 0
    let table = ''
    if (m) {
      table = m[1]
      cost = changes * (1 + (await this.indexesOf(table)).length)
    } else if ((m = /^DELETE FROM (\w+)/i.exec(s))) {
      table = m[1]
      cost = changes * (1 + (await this.indexesOf(table)).length)
    } else if ((m = /^UPDATE (\w+) SET (.*?)( WHERE |$)/i.exec(s))) {
      table = m[1]
      const assigned = [...m[2].matchAll(/(?:^|,)\s*(\w+)\s*=/g)].map((x) => x[1])
      const touched = (await this.indexesOf(table)).filter((cols) => cols.some((c) => assigned.includes(c))).length
      cost = changes * (1 + touched)
    } else return
    this.rows += cost
    this.byTable[table] = (this.byTable[table] ?? 0) + cost
  }

  async query(sql: string, params?: SqlValue[]): Promise<QueryResult> {
    const r = await this.inner.query(sql, params)
    const changes = r.changes || (/\breturning\b/i.test(sql) ? r.rows.length : 0)
    await this.account(sql, changes)
    return r
  }
  async batch(statements: Statement[]): Promise<QueryResult[]> {
    const rs = await this.inner.batch(statements)
    for (let i = 0; i < rs.length; i++) await this.account(statements[i].sql, rs[i].changes || (/\breturning\b/i.test(statements[i].sql) ? rs[i].rows.length : 0))
    return rs
  }
  reset() { this.rows = 0; this.byTable = {} }
}
