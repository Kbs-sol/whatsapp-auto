/**
 * Database port. All application SQL is written against this interface so the
 * storage engine (Cloudflare D1/SQLite today, Postgres later) is a configuration
 * choice, not a rewrite. See docs/adr/0001-stack-decision.md.
 *
 * SQL rules (enforced by tests/sql-portability.test.ts):
 *  - `?` positional placeholders only (Postgres adapter rewrites them to $n)
 *  - ids are app-generated TEXT; timestamps are epoch-millis BIGINT; money is integer paise
 *  - JSON is stored as TEXT; booleans as INTEGER 0/1
 *  - no AUTOINCREMENT, no engine-specific functions; ON CONFLICT / RETURNING are allowed
 */
export type SqlValue = string | number | bigint | null
export type Row = Record<string, unknown>

export interface QueryResult {
  rows: Row[]
  /** rows inserted/updated/deleted (best effort across engines) */
  changes: number
}

export interface Statement {
  sql: string
  params?: SqlValue[]
}

export interface DbStats {
  rowsRead: number
  rowsWritten: number
  /** database size in bytes as last reported by the engine (D1: meta.size_after) */
  sizeBytes: number
}

export interface Db {
  readonly dialect: 'sqlite' | 'postgres'
  /** Optional engine counters, used by the usage monitor. */
  stats?(): DbStats
  query(sql: string, params?: SqlValue[]): Promise<QueryResult>
  /** Run statements atomically (one transaction / one D1 batch). */
  batch(statements: Statement[]): Promise<QueryResult[]>
}

export async function one<T extends Row = Row>(db: Db, sql: string, params?: SqlValue[]): Promise<T | null> {
  const r = await db.query(sql, params)
  return (r.rows[0] as T | undefined) ?? null
}

/** Normalise driver-specific numeric types (bigint, numeric strings) into JS numbers. */
export function num(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v)
  throw new Error(`Expected numeric value, got ${typeof v}: ${String(v)}`)
}
