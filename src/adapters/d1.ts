import type { Db, DbStats, QueryResult, SqlValue, Statement } from '../ports/db'

/** Cloudflare D1 implementation of the Db port. */
export class D1Db implements Db {
  readonly dialect = 'sqlite' as const
  /** rows read/written as reported by D1 for this isolate; feeds the free-tier usage monitor. */
  public rowsRead = 0
  public rowsWritten = 0
  public sizeBytes = 0

  constructor(private readonly d1: D1Database) {}

  stats(): DbStats {
    return { rowsRead: this.rowsRead, rowsWritten: this.rowsWritten, sizeBytes: this.sizeBytes }
  }

  private track(meta: { rows_read?: number; rows_written?: number; size_after?: number } | undefined) {
    if (!meta) return
    if (meta.size_after) this.sizeBytes = meta.size_after
    this.rowsRead += meta.rows_read ?? 0
    this.rowsWritten += meta.rows_written ?? 0
  }

  async query(sql: string, params: SqlValue[] = []): Promise<QueryResult> {
    const r = await this.d1.prepare(sql).bind(...params).all()
    this.track(r.meta as any)
    return { rows: (r.results ?? []) as any[], changes: (r.meta as any)?.changes ?? 0 }
  }

  async batch(statements: Statement[]): Promise<QueryResult[]> {
    const prepared = statements.map((s) => this.d1.prepare(s.sql).bind(...(s.params ?? [])))
    const res = await this.d1.batch(prepared)
    return res.map((r: any) => {
      this.track(r.meta as any)
      return { rows: (r.results ?? []) as any[], changes: (r.meta as any)?.changes ?? 0 }
    })
  }
}
