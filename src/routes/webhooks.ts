import { Hono } from 'hono'
import { HttpError, type AppEnv } from '../env'
import { verifyHmacSha256, timingSafeEqual } from '../lib/crypto'
import { errFields, log } from '../lib/log'
import { defer, usageBuffer } from '../middleware'
import { drainInbox, ingestWhatsapp } from '../services/whatsapp'
import { runMaintenance } from '../services/maintenance'

export const MAX_WEBHOOK_BYTES = 1_000_000

export const webhookRoutes = new Hono<AppEnv>()

/** Meta subscription handshake: echo hub.challenge when the verify token matches. */
webhookRoutes.get('/whatsapp', (c) => {
  const expected = c.env?.META_VERIFY_TOKEN
  if (!expected) throw new HttpError(503, 'not_configured', 'META_VERIFY_TOKEN is not set')
  const mode = c.req.query('hub.mode')
  const token = c.req.query('hub.verify_token') ?? ''
  const challenge = c.req.query('hub.challenge') ?? ''
  if (mode === 'subscribe' && timingSafeEqual(expected, token)) return c.text(challenge, 200)
  throw new HttpError(403, 'forbidden', 'Verification failed')
})

/**
 * Order matters: size check -> signature over the RAW body -> parse -> durable insert -> 200.
 * Heavy work (draining the inbox) happens after the response. If it fails, rows stay 'pending' and the
 * next webhook/maintenance pass retries them; Meta's own retries are deduplicated by wamid.
 */
webhookRoutes.post('/whatsapp', async (c) => {
  const secret = c.env?.META_APP_SECRET
  if (!secret) throw new HttpError(503, 'not_configured', 'META_APP_SECRET is not set')
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > MAX_WEBHOOK_BYTES) throw new HttpError(413, 'too_large', 'Payload too large')
  const raw = await c.req.text()
  if (raw.length > MAX_WEBHOOK_BYTES) throw new HttpError(413, 'too_large', 'Payload too large')
  if (!(await verifyHmacSha256(secret, raw, c.req.header('x-hub-signature-256')))) {
    log('warn', 'webhook.bad_signature', { source: 'whatsapp', requestId: c.get('requestId') })
    throw new HttpError(401, 'bad_signature', 'Invalid signature')
  }
  let payload: unknown
  try { payload = JSON.parse(raw) } catch { throw new HttpError(400, 'bad_json', 'Invalid JSON') }
  const db = c.get('db')
  const r = await ingestWhatsapp(db, payload)
  usageBuffer.note('webhook_events', r.queued + r.statuses)
  await defer(c, (async () => {
    try {
      if (r.queued > 0) await drainInbox(db, { limit: Math.max(20, r.queued) })
      await runMaintenance(db, c.env?.FILES)
    } catch (e) {
      log('error', 'webhook.background_failed', errFields(e))
    }
  })())
  return c.json({ ok: true, ...r })
})
