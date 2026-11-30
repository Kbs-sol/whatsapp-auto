/** Structured JSON logs (Workers Logs indexes these fields). Secrets are redacted by key name. */
const SENSITIVE = /(token|secret|password|authorization|cookie|signature|api_?key|encrypt)/i

export function redact(v: unknown, depth = 0): unknown {
  if (depth > 5) return '[depth]'
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redact(x, depth + 1))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = SENSITIVE.test(k) ? '[redacted]' : redact(val, depth + 1)
    }
    return out
  }
  if (typeof v === 'string' && v.length > 500) return v.slice(0, 500) + '…'
  return v
}

export type Level = 'debug' | 'info' | 'warn' | 'error'

export const logSink: { write: (line: string) => void } = { write: (l) => console.log(l) }

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  logSink.write(JSON.stringify({ level, msg, ts: new Date().toISOString(), ...(redact(fields) as object) }))
}

export function errFields(e: unknown): Record<string, unknown> {
  if (e instanceof Error) return { error: e.message, stack: e.stack?.split('\n').slice(0, 6).join('\n') }
  return { error: String(e) }
}
