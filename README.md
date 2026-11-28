# whatsapp-auto

Multi-tenant WhatsApp Business ordering and automation (SaaS). Phase 1 of 7: research and architecture decision.

**Status: nothing tenant-facing is built yet.** This repository currently contains the architecture decision, the cost and capacity models behind it, the database port with its adapters, and the first migration. No WhatsApp or payment integration exists yet, and there is no live deployment.

## Decision in one paragraph

Cloudflare Workers (Hono) + D1 + R2 behind a database port, chosen from nine stacks by a reproducible weighted comparison. The free tier covers the low half of the 10-tenant target (about 500 conversations per tenant per month) but **not the top half**, where D1's 100,000 rows-written-per-day limit is exceeded; the fix is the $5/month Workers Paid plan, not a rewrite. Meta's per-message fees (about Rs 312 to Rs 2,674 per tenant per month, modelled) are far larger than hosting. Details: [ADR 0001](docs/adr/0001-stack-decision.md).

## Docs

- [ADR 0001: stack decision](docs/adr/0001-stack-decision.md), including what the decision costs us
- [Stack comparison](docs/architecture/stack-comparison.md)
- [Free-tier limits and sources](docs/architecture/free-tier-limits.md)
- [Meta cost model (India, INR)](docs/architecture/meta-cost-model.md)
- [Scaling playbook](docs/architecture/scaling-playbook.md)
- [Generated model output](docs/data/model-output.md)
- [Manual steps that need you](docs/manual-steps.md)

## Develop

```bash
npm ci
npm run check        # typecheck + tests + build
npm run model        # regenerate capacity / cost / ranking tables
```

Node 22+ (tests use the built-in `node:sqlite`).

## Layout

- `src/ports/db.ts`: the database interface all app SQL is written against
- `src/adapters/d1.ts`: Cloudflare D1 adapter (counts rows read/written for the usage monitor)
- `migrations/`: portable SQL, run unchanged on SQLite and Postgres
- `tests/`: contract tests run on SQLite and Postgres (PGlite); model tests; app shell tests
- `src/lib/{limits,capacity,metacost}.ts` and `scripts/stackscore.ts`: the models behind the docs
