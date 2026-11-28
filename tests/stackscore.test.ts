import { describe, expect, it } from 'vitest'
import { BASE_WEIGHTS, CANDIDATES, rank, sensitivity } from '../scripts/stackscore'

describe('stack comparison', () => {
  it('weights sum to 100', () => {
    expect(Object.values(BASE_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100)
  })
  it('every score is within 1..5', () => {
    for (const c of CANDIDATES) for (const v of Object.values(c.scores)) expect(v >= 1 && v <= 5).toBe(true)
  })
  it('gated stacks never outrank eligible ones, even with a higher raw score', () => {
    const r = rank()
    const firstIneligible = r.findIndex((x) => !x.eligible)
    expect(r.slice(firstIneligible).every((x) => !x.eligible)).toBe(true)
    const vercel = r.find((x) => x.c.id === 'vercel-neon')!
    expect(vercel.eligible).toBe(false)
  })
  it('winner is robust: no single doubled weight changes it (so the pick does not hinge on one judgement call)', () => {
    const base = rank().find((x) => x.eligible)!.c.id
    for (const s of sensitivity()) expect(s.winner).toBe(CANDIDATES.find((c) => c.id === base)!.name)
  })
})
