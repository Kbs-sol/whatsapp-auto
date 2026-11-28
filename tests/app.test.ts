import { describe, expect, it } from 'vitest'
import app from '../src/index'

describe('app shell', () => {
  it('GET /api/health returns ok', async () => {
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    const body = (await res.json()) as any
    expect(body.ok).toBe(true)
    expect(body.service).toBe('whatsapp-auto')
  })

  it('GET / renders an accessible html document (lang, viewport, single h1)', async () => {
    const res = await app.request('/')
    const html = await res.text()
    expect(res.status).toBe(200)
    expect(html).toContain('<html lang="en">')
    expect(html).toContain('name="viewport"')
    expect(html.match(/<h1>/g)?.length).toBe(1)
  })

  it('unknown route is 404, not a crash', async () => {
    expect((await app.request('/nope')).status).toBe(404)
  })
})
