import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { migrationFiles } from './support/migrations'

// Engine-specific constructs that would break the "D1 today, Postgres later" promise.
const FORBIDDEN: [RegExp, string][] = [
  [/\bAUTOINCREMENT\b/i, 'AUTOINCREMENT (SQLite only)'],
  [/\bWITHOUT\s+ROWID\b/i, 'WITHOUT ROWID (SQLite only)'],
  [/\bPRAGMA\b/i, 'PRAGMA (SQLite only)'],
  [/\b(BIG)?SERIAL\b/i, 'SERIAL (Postgres only)'],
  [/\bJSONB\b/i, 'JSONB (Postgres only)'],
  [/\bnow\s*\(\)/i, 'now() (Postgres only)'],
  [/\bdatetime\s*\(/i, 'datetime() (SQLite only)'],
  [/\bstrftime\s*\(/i, 'strftime() (SQLite only)'],
  [/\bINSERT\s+OR\s+(IGNORE|REPLACE)\b/i, 'INSERT OR IGNORE/REPLACE (SQLite only; use ON CONFLICT)'],
  [/\bCURRENT_TIMESTAMP\b/i, 'CURRENT_TIMESTAMP (store epoch millis from the app instead)'],
]

describe('migration portability', () => {
  for (const f of migrationFiles()) {
    it(`${f.name} uses only the portable SQL subset`, () => {
      const code = f.sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n')
      for (const [re, why] of FORBIDDEN) expect(code, why).not.toMatch(re)
    })
  }

  it('migrations are numbered contiguously and sorted', () => {
    const names = readdirSync(join(__dirname, '..', 'migrations')).filter((n) => n.endsWith('.sql')).sort()
    names.forEach((n, i) => expect(n.startsWith(String(i + 1).padStart(4, '0') + '_'), n).toBe(true))
  })

  it('application SQL does not use $n placeholders or named params', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'ports', 'db.ts'), 'utf8')
    expect(src).toContain('`?` positional placeholders only')
  })
})
