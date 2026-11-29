import { describe, expect, it } from 'vitest'
import { estimate, LAUNCH_HIGH, LAUNCH_LOW, rowsWrittenPerConversation } from '../src/lib/capacity'
import { alertLevel } from '../src/lib/limits'
import { META_INR_RATES, metaMonthlyCostInr, SCENARIOS } from '../src/lib/metacost'

describe('alertLevel (70% / 90% thresholds from the brief)', () => {
  it.each([
    [0, 'ok'], [69_999, 'ok'], [70_000, 'warn'], [89_999, 'warn'], [90_000, 'critical'], [99_999, 'critical'], [100_000, 'exceeded'], [250_000, 'exceeded'],
  ])('%i of 100000 -> %s', (used, level) => {
    expect(alertLevel(used, 100_000)).toBe(level)
  })
  it('never alerts on a zero limit', () => expect(alertLevel(5, 0)).toBe('ok'))
})

describe('capacity model', () => {
  it('low end of the target range fits the Cloudflare free tier', () => {
    const e = estimate(LAUNCH_LOW)
    expect(e.d1WritesLevel).toBe('ok')
    expect(e.requestsLevel).toBe('ok')
  })

  it('high end (2000 conv/tenant/mo) EXCEEDS free D1 writes: documented upgrade trigger, not a surprise', () => {
    const e = estimate(LAUNCH_HIGH)
    expect(e.d1WritesLevel).toBe('exceeded')
    // Worker requests are NOT the bottleneck.
    expect(e.requestsLevel).toBe('ok')
  })

  it('writes scale linearly with conversations', () => {
    const a = estimate(LAUNCH_LOW).rowsWrittenPerDayPeak
    const b = estimate(LAUNCH_HIGH).rowsWrittenPerDayPeak
    expect(b / a).toBeCloseTo(4, 5)
  })

  it('per-conversation write cost is what the docs say (158 rows: 5*15 + 6*(6+3*2) + 0.3*25 + 0.5*7 = 158)', () => {
    expect(rowsWrittenPerConversation(LAUNCH_LOW)).toBe(158)
  })
})

describe('Meta cost model (India, INR rate card effective 2026-10-01)', () => {
  it('uses the rates published in Meta\'s official workbook', () => {
    expect(META_INR_RATES.marketing).toBe(0.8631)
    expect(META_INR_RATES.utility).toBe(0.115)
    expect(META_INR_RATES.service).toBe(0.115)
  })

  it('applies the 1,000 free service messages per business phone number', () => {
    const c = metaMonthlyCostInr({ ...SCENARIOS.small, conversationsPerMonth: 100, ordersPerMonth: 0 }) // 600 service msgs
    expect(c.serviceMessagesBilled).toBe(0)
    expect(c.totalInr).toBe(0)
  })

  it('small tenant: 3000 service msgs -> 2000 billed', () => {
    const c = metaMonthlyCostInr(SCENARIOS.small)
    expect(c.serviceMessagesBilled).toBe(2000)
    expect(c.serviceInr).toBe(230)
    expect(c.utilityInr).toBe(34.5)
    expect(c.totalInr).toBe(312.11) // incl. 18% GST
  })

  it('marketing broadcast dominates cost', () => {
    const base = metaMonthlyCostInr(SCENARIOS.large)
    const withMkt = metaMonthlyCostInr(SCENARIOS.largeWithBroadcast)
    expect(withMkt.marketingInr).toBeCloseTo(863.1, 2)
    expect(withMkt.totalInr).toBeGreaterThan(base.totalInr)
  })

  it('click-to-WhatsApp free entry point windows reduce the bill', () => {
    expect(metaMonthlyCostInr(SCENARIOS.largeFromAds).totalInr).toBeLessThan(metaMonthlyCostInr(SCENARIOS.large).totalInr)
  })
})
