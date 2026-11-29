# whatsapp-auto

Multi-tenant WhatsApp Business ordering and automation (SaaS). Phase 2 of 7: core backend.

**Status: backend only, no UI beyond a placeholder page, no live deployment.** Built and tested: signup/login/sessions, tenant isolation, RBAC, encrypted secrets, rate limiting, audit log, the WhatsApp inbound webhook (signature check, idempotent inbox, contacts/conversations/messages, delivery statuses, STOP/START opt-out), data export and erasure, archival to R2, and the superadmin usage report with 70%/90% alerts.

**Not built yet:** sending messages, Embedded Signup, templates, flows, catalog, orders, Razorpay/EaseBuzz, billing, dashboards, onboarding wizard. Nothing calls Meta yet, so a WhatsApp connection can be stored but never reaches `connected`. Tests run on SQLite and Postgres (PGlite); nothing has run against a real D1 binding yet.

## Decision in one paragraph

Cloudflare Workers (Hono) + D1 + R2 behind a database port, chosen from nine stacks by a reproducible weighted comparison. The free tier covers the low half of the 10-tenant target (about 500 conversations per tenant per month) but **not the top half**, where D1's 100,000 rows-written-per-day limit is exceeded; the fix is the $5/month Workers Paid plan, not a rewrite. Meta's per-message fees (about Rs 312 to Rs 2,674 per tenant per month, modelled) are far larger than hosting. Details: [ADR 0001](docs/adr/0001-stack-decision.md).

## Docs

- [ADR 0001: stack decision](docs/adr/0001-stack-decision.md), including what the decision costs us
- [Stack comparison](docs/architecture/stack-comparison.md)
- [Free-tier limits and sources](docs/architecture/free-tier-limits.md)
- [Meta cost model (India, INR)](docs/architecture/meta-cost-model.md)
- [Scaling playbook](docs/architecture/scaling-playbook.md)
- [Generated model output](docs/data/model-output.md)
- [ADR 0002: core backend design](docs/adr/0002-core-backend.md), including accepted risks (PBKDF2 at 100k iterations)
- [API reference](docs/api/reference.md)
- [Manual steps that need you](docs/manual-steps.md)

## Develop

```bash
npm ci
npm run check        # typecheck + tests + build
npm run model        # regenerate capacity / cost / ranking tables
```

Node 22+ (tests use the built-in `node:sqlite`).

## Layout

- `src/app.tsx`: app factory (`createApp(makeDb)`), the seam tests use to run the same app on SQLite or Postgres
- `src/routes/`, `src/services/`, `src/middleware.ts`: HTTP layer, business logic, auth/tenant/rate-limit middleware
- `src/ports/db.ts`: the database interface all app SQL is written against
- `src/adapters/d1.ts`: Cloudflare D1 adapter (counts rows read/written for the usage monitor)
- `migrations/`: portable SQL, run unchanged on SQLite and Postgres
- `tests/`: contract tests run on SQLite and Postgres (PGlite); model tests; app shell tests
- `src/lib/{limits,capacity,metacost}.ts` and `scripts/stackscore.ts`: the models behind the docs
