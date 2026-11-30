# ADR 0001: Hosting stack and data architecture

- Status: accepted (Phase 1), to be re-validated in Phase 2 once real write costs are measured
- Date: 2026-11-28
- Deciders: build agent (autonomy granted by the brief). Owner may overrule via PR review.

## Context

Multi-tenant WhatsApp ordering/automation SaaS. Launch: 10 tenants, 500-2,000 conversations per tenant per month. Constraints from the brief: ~$0 infrastructure at launch, every paid component needs a documented free tier and upgrade trigger, scaling must be configuration not rewrite, and Cloudflare is allowed only if it wins a comparison.

Workload shape that drives the decision: WhatsApp webhooks must be acknowledged quickly and reliably (Meta retries failed deliveries, Razorpay allows 5 s and retries for 24 h), traffic is bursty and small, and data is relational (orders, catalog, payments).

## Decision

**Cloudflare Workers (Hono) + D1 (SQLite) + R2**, behind a database port so the SQL can move to Postgres without rewriting application code.

1. App code talks to `Db` (`src/ports/db.ts`), never to D1 directly. `D1Db` is the production adapter.
2. All SQL is a portable subset. This is **tested, not asserted**: `tests/db-contract.test.ts` applies the same migrations and runs the same contract on SQLite and on Postgres (PGlite), and `tests/sql-portability.test.ts` rejects engine-specific constructs.
3. Webhooks land in a durable `webhook_inbox` table (signature verified, idempotent via `UNIQUE(source, dedupe_key)`), return 200 immediately, and are drained after the response. This is the "queue" at launch.
4. No KV and no cron triggers. Both are unsupported by the platform one-click hosted deploy, and we do not need them: periodic work runs lazily on incoming requests.

## Why this stack wins

Weighted score (judgement inputs in `scripts/stackscore.ts`, re-rankable with `npm run model`): Cloudflare + D1 4.40 / 5, next best eligible stack 3.60. Doubling any single criterion's weight does not change the winner (asserted in `tests/stackscore.test.ts`), so the result does not hinge on one subjective score. Full table: [stack-comparison.md](../architecture/stack-comparison.md).

The decisive facts, each sourced in [free-tier-limits.md](../architecture/free-tier-limits.md):
- No cold starts on Workers; Render free services sleep after 15 min and take about a minute to wake, Neon free computes suspend after 5 min, Supabase free projects pause after a week idle. A webhook endpoint that wakes slowly is the main reliability risk for this product.
- Vercel Hobby is non-commercial only, Render free Postgres is deleted after 30 days, Firebase Functions need a billing account for outbound calls. These are **disqualified at $0**, not just scored down.
- Upgrade is one step and cheap: Workers Paid is $5/month.

## What this decision costs us (read this)

1. **The free tier does not cover the top of the target range.** The binding limit is D1 *rows written*, 100,000/day, hard-enforced as failing queries since 2026-09-01, not Worker requests. Modelled at 10 tenants and a 2x peak day:
   - 500 conv/tenant/month: about 53% of the daily write limit. Fits.
   - 2,000 conv/tenant/month: about 211%. **Does not fit.** The free tier supports roughly 950 conv/tenant/month at that peak factor.
   (These figures were revised in Phase 2 after measuring the real schema: 158 rows written per conversation, up from the 140 estimated in Phase 1. See the addendum below.)
   So "$0 at launch" is true for the low half of the range only. Above it the cost is $5/month (Workers Paid), not a re-architecture.
2. **Storage.** Free D1 caps a single database at 500 MB. At the low end that is about 9 months without archival; at the high end about 2 months, and even 90-day retention (about 660 MB) exceeds it. Phase 2 therefore builds message archival to R2 with a configurable retention window.
3. **The write-cost constants were estimates** in Phase 1. Phase 2 measured the inbound and status paths against the real schema; see the addendum. Outbound-send and order costs are still estimates until Phases 3 and 4 build them.
4. **Lock-in is reduced, not removed.** Workers runtime APIs, R2, and D1 batch semantics are Cloudflare-specific. Postgres portability is proven for SQL only; moving off Workers entirely would still need an HTTP-server entrypoint (Hono makes that small).

## Alternatives considered

| Option | Verdict |
|---|---|
| Workers + Neon Postgres via Hyperdrive | Best long-term data engine, but two vendors, 5 min scale-to-zero resume on the webhook path, and no advantage at 10 tenants. This is the planned **upgrade path** behind the same `Db` port. |
| Fly.io + Managed Postgres | Strong scaling, about $9/month realistic floor. Good second choice if we outgrow Workers. |
| Railway Hobby | $5/month plus usage, always-on, standard Postgres. Reasonable, not free. |
| Oracle Always Free VM + Docker | Most free compute, but single VM, reclaim risk for idle instances, capacity errors, and we own patching, backups and TLS. Rejected on operational cost for a paid product. |
| Firebase | Blaze billing account required for the calls we make, and Firestore is a poor fit for orders and reporting. Highest lock-in. |
| Vercel + Neon / Render free | Disqualified at $0 (terms of use / data expiry). |

## Consequences and follow-ups

- Phase 2: schema, auth, RBAC, tenant scoping, HMAC-verified webhook ingest, secret encryption, archival job, usage counters. Re-measure write cost.
- Phase 4: superadmin usage monitor reads `usage_daily`, `D1Db` counters and the Cloudflare GraphQL analytics API where a token is supplied; alerts at 70% / 90% (`src/lib/limits.ts`).
- Revisit this ADR when any trigger in [scaling-playbook.md](../architecture/scaling-playbook.md) fires.


## Addendum (Phase 2): write-cost re-measurement

The 1.5x revisit trigger was checked in Phase 2 with `tests/write-cost.test.ts`, which counts rows written per statement the way D1 bills them (one row plus one per index entry maintained).

| Path | Phase 1 estimate | Measured | Ratio |
|---|---|---|---|
| Inbound message, known contact | 12 | 15 | 1.25x |
| Inbound message, first-time contact | not modelled | 22 | extra 7 rows, now modelled via `newContactShare` |
| Status webhook (sent / delivered / read) | 2 | 3 / 1 / 1 | within estimate |

Result: **under the 1.5x trigger, so the stack decision stands.** The per-conversation cost rose from 140 to 158 rows (the `newContactShare` assumption of 0.5 is the largest single term and is itself an assumption). The ceiling is about 633 conversations per day platform-wide at the free tier, which is the binding constraint, not Worker requests.

Caveats, stated plainly:
- This is a model of D1's billing rule applied to SQLite, not Cloudflare's own meter. The authoritative number comes from `D1Db.rowsWritten`, now surfaced on the superadmin usage report.
- The biggest single cost is the `webhook_inbox` row (7 of 15 rows). It buys durability and idempotency. If the write budget gets tight before Workers Paid, the first lever is to skip the inbox for single-message payloads and process inline, accepting weaker retry guarantees. That trade-off is recorded in ADR-0002.
