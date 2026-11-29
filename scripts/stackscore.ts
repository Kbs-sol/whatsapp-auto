/**
 * Reproducible stack comparison. Scores are MY JUDGEMENTS (1 = worst, 5 = best) based on the
 * sources listed in docs/architecture/free-tier-limits.md, fetched 2026-11-28. They are inputs,
 * not facts: change them and `npm run model` re-ranks. Hard gates disqualify a stack regardless
 * of score.
 */
export const CRITERIA = [
  { key: 'freeTier', label: 'Free-tier generosity', weight: 20 },
  { key: 'reliability', label: 'Cold start & webhook reliability', weight: 20 },
  { key: 'whatsappFit', label: 'WhatsApp webhook fit', weight: 10 },
  { key: 'ops', label: 'Operational simplicity', weight: 20 },
  { key: 'scaling', label: 'Scaling headroom', weight: 20 },
  { key: 'lockIn', label: 'Low lock-in', weight: 10 },
] as const
export type CriterionKey = (typeof CRITERIA)[number]['key']

export interface Candidate {
  id: string
  name: string
  scores: Record<CriterionKey, number>
  /** If set, the stack is disqualified for a commercial multi-tenant product at $0. */
  gate?: string
  notes: string
}

export const CANDIDATES: Candidate[] = [
  {
    id: 'cf-d1', name: 'Cloudflare Workers + D1 (+R2)',
    scores: { freeTier: 4, reliability: 5, whatsappFit: 5, ops: 5, scaling: 4, lockIn: 3 },
    notes: 'No cold starts; 100k req/day; D1 100k rows written/day (hard-enforced since 2026-09-01) and 500 MB/DB on Free. $5/mo Workers Paid lifts to 50M writes/mo and 10 GB/DB. Lock-in mitigated by Db port + Hono + portable SQL (tested on Postgres).',
  },
  {
    id: 'cf-neon', name: 'Cloudflare Workers + Neon Postgres (Hyperdrive)',
    scores: { freeTier: 3, reliability: 3, whatsappFit: 4, ops: 3, scaling: 5, lockIn: 4 },
    notes: 'Real Postgres from day one, but two vendors, Neon scales to zero after 5 min (resume latency on webhook path), 1 GB/project and 100 CU-h/mo free, Hyperdrive 100k queries/day free.',
  },
  {
    id: 'vercel-neon', name: 'Vercel + Neon',
    scores: { freeTier: 4, reliability: 3, whatsappFit: 4, ops: 4, scaling: 4, lockIn: 3 },
    gate: 'Vercel Hobby is personal/non-commercial use only; commercial use needs Pro ($20+/mo).',
    notes: 'Technically good fit, but the free plan cannot legally host a paid SaaS.',
  },
  {
    id: 'render', name: 'Render (free web service + free Postgres)',
    scores: { freeTier: 2, reliability: 1, whatsappFit: 2, ops: 4, scaling: 3, lockIn: 4 },
    gate: 'Free Postgres expires 30 days after creation (deleted after 14-day grace); free web services spin down after 15 min idle (~1 min wake) and Render says not for production.',
    notes: 'Paid Render is reasonable; the free tier is not viable for production.',
  },
  {
    id: 'railway', name: 'Railway (Hobby) + Postgres',
    scores: { freeTier: 1, reliability: 4, whatsappFit: 4, ops: 3, scaling: 4, lockIn: 5 },
    notes: 'Free plan is $1/mo of usage and sleeps; realistic floor is Hobby $5/mo + usage. Always-on containers, standard Postgres, low lock-in.',
  },
  {
    id: 'fly', name: 'Fly.io + Managed Postgres',
    scores: { freeTier: 2, reliability: 4, whatsappFit: 4, ops: 3, scaling: 5, lockIn: 4 },
    notes: 'Pay-as-you-go; ~$9.4/mo for a small app + Managed Postgres Developer plan per Fly\'s own example. $5/mo free usage needs a card. Strong scaling story.',
  },
  {
    id: 'firebase', name: 'Firebase (Functions + Firestore)',
    scores: { freeTier: 2, reliability: 3, whatsappFit: 3, ops: 4, scaling: 4, lockIn: 1 },
    notes: 'Cloud Functions and outbound calls to non-Google APIs (WhatsApp, Razorpay) need the Blaze plan (billing account). Firestore is not SQL: highest lock-in, worst fit for orders/reporting.',
  },
  {
    id: 'oracle', name: 'Oracle Always Free VM + Docker (Node + Postgres)',
    scores: { freeTier: 5, reliability: 3, whatsappFit: 4, ops: 1, scaling: 2, lockIn: 5 },
    notes: 'Most free compute (up to 2 OCPU / 12 GB Arm), but single VM with no HA, idle instances can be reclaimed, capacity errors on creation, and you own patching, TLS, backups and monitoring.',
  },
  {
    id: 'supabase', name: 'Supabase free (Postgres + Edge Functions)',
    scores: { freeTier: 3, reliability: 3, whatsappFit: 3, ops: 4, scaling: 4, lockIn: 4 },
    notes: '500 MB DB, 500k edge invocations; free projects pause after 1 week of inactivity (bad for a production webhook endpoint); $25/mo Pro to remove.',
  },
]

export type Weights = Record<CriterionKey, number>
export const BASE_WEIGHTS = Object.fromEntries(CRITERIA.map((c) => [c.key, c.weight])) as Weights

export function weighted(c: Candidate, w: Weights = BASE_WEIGHTS): number {
  const total = Object.values(w).reduce((a, b) => a + b, 0)
  return CRITERIA.reduce((s, k) => s + (c.scores[k.key] * w[k.key]) / total, 0)
}

export function rank(w: Weights = BASE_WEIGHTS, candidates = CANDIDATES) {
  return candidates
    .map((c) => ({ c, score: weighted(c, w), eligible: !c.gate }))
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score)
}

/** Re-rank with each criterion's weight doubled in turn; reports whether the winner ever changes. */
export function sensitivity() {
  return CRITERIA.map((k) => {
    const w = { ...BASE_WEIGHTS, [k.key]: BASE_WEIGHTS[k.key] * 2 } as Weights
    const r = rank(w).filter((x) => x.eligible)
    return { doubled: k.label, winner: r[0].c.name, margin: r[0].score - r[1].score }
  })
}
