# Stack comparison

Scores are 1 (worst) to 5 (best). They are **my judgements**, informed by the limits in [free-tier-limits.md](free-tier-limits.md). Treat them as editable inputs: `scripts/stackscore.ts` holds them and `npm run model` re-ranks. Hard gates disqualify a stack at $0 regardless of score.

Weights: free-tier generosity 20, cold-start and webhook reliability 20, WhatsApp webhook fit 10, operational simplicity 20, scaling headroom 20, low lock-in 10.

| Stack | Free tier | Reliability | WA fit | Ops | Scaling | Lock-in (5 = low) | Weighted | Eligible at $0, commercial |
|---|---|---|---|---|---|---|---|---|
| **Cloudflare Workers + D1 + R2** | 4 | 5 | 5 | 5 | 4 | 3 | **4.40** | yes |
| Cloudflare Workers + Neon (Hyperdrive) | 3 | 3 | 4 | 3 | 5 | 4 | 3.60 | yes |
| Fly.io + Managed Postgres | 2 | 4 | 4 | 3 | 5 | 4 | 3.60 | yes (about $9/mo) |
| Supabase free | 3 | 3 | 3 | 4 | 4 | 4 | 3.50 | yes, but pauses when idle |
| Railway Hobby + Postgres | 1 | 4 | 4 | 3 | 4 | 5 | 3.30 | $5/mo floor |
| Oracle Always Free VM + Docker | 5 | 3 | 4 | 1 | 2 | 5 | 3.10 | yes, high ops burden |
| Firebase Functions + Firestore | 2 | 3 | 3 | 4 | 4 | 1 | 3.00 | needs Blaze billing |
| Vercel + Neon | 4 | 3 | 4 | 4 | 4 | 3 | 3.70 | **NO**: Hobby is non-commercial |
| Render free web + Postgres | 2 | 1 | 2 | 4 | 3 | 4 | 2.60 | **NO**: Postgres expires in 30 days, sleeps when idle |

Sensitivity: doubling any one weight leaves Cloudflare + D1 first (margins 0.50 to 0.92). The closest call is when scaling headroom is doubled (0.50), which is the criterion where Postgres-based stacks are strongest. That is why the Postgres escape hatch is built in Phase 1 rather than deferred.

## What would change the decision

- Real write cost per conversation is more than about 1.5x the estimate and traffic is near the top of the range: move to Workers Paid immediately (still Cloudflare) and reassess at the next trigger.
- A tenant needs relational reporting that D1's single-writer model cannot serve: switch the adapter to Postgres.
- Cloudflare changes free-tier enforcement again (it did on 2026-09-01): the usage monitor and quarterly re-verification exist for this.

Per-stack notes and sources are in the `notes` field of each candidate in `scripts/stackscore.ts`.
