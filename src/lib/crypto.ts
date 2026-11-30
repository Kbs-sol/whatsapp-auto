/**
 * Crypto helpers built only on Web Crypto (available in Workers and Node 22), no dependencies.
 *
 *  - hmacSha256Hex / verifyHmacSha256: webhook signatures (Meta X-Hub-Signature-256, Razorpay)
 *  - encryptSecret / decryptSecret: AES-256-GCM for tenant secrets (WhatsApp tokens, payment keys).
 *    The tenant id is bound as additional authenticated data, so a ciphertext copied into another
 *    tenant's row fails to decrypt (isolation defence in depth).
 *  - hashPassword / verifyPassword: PBKDF2-SHA256. Workers cap PBKDF2 at 100,000 iterations,
 *    which is below the OWASP 600,000 recommendation; this is a documented, accepted limit
 *    (see docs/adr/0002-core-backend.md). The iteration count is stored per hash so it can be
 *    raised later (or migrated to Argon2 off-Worker) without breaking existing users.
 */
import { b64url, fromB64url } from './ids'

const enc = new TextEncoder()
const dec = new TextDecoder()

export const PBKDF2_ITERATIONS = 100_000

// Web Crypto in recent TS libs wants BufferSource backed by ArrayBuffer; normalise once here.
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (const b of u) s += b.toString(16).padStart(2, '0')
  return s
}

export async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', bs(enc.encode(data))))
}

export async function sha512Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-512', bs(enc.encode(data))))
}

export async function hmacSha256Hex(secret: string, body: string | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', bs(enc.encode(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const data = typeof body === 'string' ? enc.encode(body) : body
  return toHex(await crypto.subtle.sign('HMAC', key, bs(data)))
}

/** Constant-time string comparison (length leak only). */
export function timingSafeEqual(a: string, b: string): boolean {
  const ea = enc.encode(a)
  const eb = enc.encode(b)
  let diff = ea.length ^ eb.length
  const n = Math.max(ea.length, eb.length)
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  return diff === 0
}

/**
 * Verify a hex HMAC-SHA256 signature. `header` may carry a `sha256=` prefix (Meta style).
 * Returns false (never throws) for missing/malformed headers.
 */
export async function verifyHmacSha256(secret: string, rawBody: string, header: string | null | undefined): Promise<boolean> {
  if (!secret || !header) return false
  const given = header.startsWith('sha256=') ? header.slice(7) : header
  if (!/^[0-9a-fA-F]{64}$/.test(given)) return false
  const expected = await hmacSha256Hex(secret, rawBody)
  return timingSafeEqual(expected, given.toLowerCase())
}

async function aesKey(masterKeyB64: string): Promise<CryptoKey> {
  const raw = fromB64url(masterKeyB64)
  if (raw.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64url encoded')
  return crypto.subtle.importKey('raw', bs(raw), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** Format: v1.<iv>.<ciphertext+tag>, all base64url. `aad` should be the owning tenant id. */
export async function encryptSecret(masterKeyB64: string, plaintext: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bs(iv), additionalData: bs(enc.encode(aad)) },
    await aesKey(masterKeyB64),
    bs(enc.encode(plaintext)),
  )
  return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`
}

export async function decryptSecret(masterKeyB64: string, payload: string, aad: string): Promise<string> {
  const [v, iv, ct] = payload.split('.')
  if (v !== 'v1' || !iv || !ct) throw new Error('Unsupported ciphertext format')
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bs(fromB64url(iv)), additionalData: bs(enc.encode(aad)) },
    await aesKey(masterKeyB64),
    bs(fromB64url(ct)),
  )
  return dec.decode(pt)
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', bs(enc.encode(password)), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bs(salt), iterations }, key, 256)
  return new Uint8Array(bits)
}

export async function hashPassword(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await pbkdf2(password, salt, iterations)
  return `pbkdf2-sha256$${iterations}$${b64url(salt)}$${b64url(hash)}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, it, salt, hash] = stored.split('$')
  if (alg !== 'pbkdf2-sha256' || !it || !salt || !hash) return false
  const iterations = Number(it)
  if (!Number.isInteger(iterations) || iterations < 1000) return false
  const got = await pbkdf2(password, fromB64url(salt), iterations)
  return timingSafeEqual(b64url(got), hash)
}

/** True if a stored hash uses fewer iterations than the current target (rehash on next login). */
export function needsRehash(stored: string): boolean {
  const it = Number(stored.split('$')[1])
  return !Number.isInteger(it) || it < PBKDF2_ITERATIONS
}
