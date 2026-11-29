import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret, hashPassword, hmacSha256Hex, needsRehash, verifyHmacSha256, verifyPassword, timingSafeEqual } from '../src/lib/crypto'
import { newId, randomToken } from '../src/lib/ids'
import { TEST_KEY } from './support/harness'

describe('crypto', () => {
  it('HMAC-SHA256 matches a known vector (RFC 4231 case 2)', async () => {
    expect(await hmacSha256Hex('Jefe', 'what do ya want for nothing?')).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
  })

  it('verifyHmacSha256 accepts sha256= prefix, rejects tampering, bad hex and missing header', async () => {
    const body = '{"a":1}'
    const sig = await hmacSha256Hex('s3cret', body)
    expect(await verifyHmacSha256('s3cret', body, 'sha256=' + sig)).toBe(true)
    expect(await verifyHmacSha256('s3cret', body, sig)).toBe(true)
    expect(await verifyHmacSha256('s3cret', body + ' ', 'sha256=' + sig)).toBe(false)
    expect(await verifyHmacSha256('other', body, 'sha256=' + sig)).toBe(false)
    expect(await verifyHmacSha256('s3cret', body, 'sha256=zz')).toBe(false)
    expect(await verifyHmacSha256('s3cret', body, null)).toBe(false)
    expect(await verifyHmacSha256('', body, sig)).toBe(false)
  })

  it('AES-GCM round-trips and binds ciphertext to the tenant (AAD)', async () => {
    const ct = await encryptSecret(TEST_KEY, 'EAAG-token', 't_1')
    expect(ct.startsWith('v1.')).toBe(true)
    expect(ct).not.toContain('EAAG')
    expect(await decryptSecret(TEST_KEY, ct, 't_1')).toBe('EAAG-token')
    await expect(decryptSecret(TEST_KEY, ct, 't_2')).rejects.toBeTruthy()
    const [v, iv, body] = ct.split('.')
    const flipped = `${v}.${iv}.${body.slice(0, -2)}${body.endsWith('A') ? 'B' : 'A'}`
    await expect(decryptSecret(TEST_KEY, flipped, 't_1')).rejects.toBeTruthy()
  })

  it('uses a fresh IV per encryption', async () => {
    expect(await encryptSecret(TEST_KEY, 'x', 't')).not.toBe(await encryptSecret(TEST_KEY, 'x', 't'))
  })

  it('rejects a master key of the wrong length', async () => {
    await expect(encryptSecret('c2hvcnQ', 'x', 't')).rejects.toThrow(/32 bytes/)
  })

  it('PBKDF2 hashes verify, salt differs, wrong password fails, old iteration counts flagged', async () => {
    const h1 = await hashPassword('hunter2hunter2')
    const h2 = await hashPassword('hunter2hunter2')
    expect(h1).not.toBe(h2)
    expect(await verifyPassword('hunter2hunter2', h1)).toBe(true)
    expect(await verifyPassword('hunter3hunter3', h1)).toBe(false)
    expect(await verifyPassword('x', 'garbage')).toBe(false)
    expect(needsRehash(h1)).toBe(false)
    expect(needsRehash(await hashPassword('pw-pw-pw-pw', 5000))).toBe(true)
  })

  it('timingSafeEqual', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true)
    expect(timingSafeEqual('abc', 'abd')).toBe(false)
    expect(timingSafeEqual('abc', 'abcd')).toBe(false)
  })

  it('ids are unique and time-ordered', () => {
    const a = newId('x_', 1_000_000)
    const b = newId('x_', 2_000_000)
    expect(a < b).toBe(true)
    expect(new Set(Array.from({ length: 200 }, () => newId())).size).toBe(200)
    expect(randomToken().length).toBeGreaterThanOrEqual(43)
  })
})
