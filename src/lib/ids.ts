/** Sortable-ish random ids: 48-bit time prefix + 80 random bits, base32 (Crockford-like). No deps. */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

export function newId(prefix = '', now = Date.now()): string {
  const rand = crypto.getRandomValues(new Uint8Array(10))
  let t = ''
  let n = now
  for (let i = 0; i < 9; i++) { t = ALPHABET[n % 32] + t; n = Math.floor(n / 32) }
  let r = ''
  for (const b of rand) r += ALPHABET[b % 32]
  return `${prefix}${t}${r}`
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export function b64url(buf: Uint8Array): string {
  let s = ''
  for (const b of buf) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromB64url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad)
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
