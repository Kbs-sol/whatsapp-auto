# Scaling playbook

Each row is a trigger observable in the superadmin usage monitor (Phase 4), the action, and the cost. Free-tier limit sources: [free-tier-limits.md](free-tier-limits.md). Capacity arithmetic: [model-output.md](../data/model-output.md). Estimates marked (est.) come from the planned schema and must be re-measured in Phase 2.

| # | Trigger | What happens at the limit | Action | Cost after |
|---|---|---|---|---|
| 1 | D1 rows written above **70,000/day** on 3 days in a week (70%) | At 100,000/day D1 queries fail until 00:00 UTC: webhooks would be rejected and Meta retries them | Subscribe to **Workers Paid** (no code change) | **$5/month**, includes 50M rows written/month |
| 2 | Tenants above ~**15** or conversations above ~**21,500/month** platform-wide (est., no peak) | same as #1 | same as #1 | $5/month |
| 3 | D1 database above **350 MB** (70% of the 500 MB free cap), or 3 months before projected full | Writes fail at 500 MB | Enable message archival to R2 (built in Phase 2); if still growing, Workers Paid lifts the cap to 10 GB | $5/month + $0.75/GB-month beyond 5 GB |
| 4 | Worker requests above **70,000/day** | Worker returns errors until 00:00 UTC | Workers Paid; also raise inbox poll interval (20 s to 45 s) | $5/month; 10M requests/month included |
| 5 | Workers Logs above 140,000 events/day | Logs dropped (not an outage) | Lower log level; Workers Paid for 20M/mo | $5/month |
| 6 | R2 above 7 GB or 700k Class A ops/month | Writes fail | Pay as you go ($0.015/GB-month) or shorten retention | cents |
| 7 | D1 database above **8 GB** on Workers Paid (80% of 10 GB) or query latency p95 above 200 ms | single database is single-threaded | **Switch `Db` adapter to Postgres (Neon via Hyperdrive, or Fly Managed Postgres).** Same migrations, tested on PGlite in CI | Neon Launch is usage-based ($0.106/CU-h, $0.35/GB-mo) with no monthly minimum; Fly about $9 to $44/mo |
| 8 | Webhook inbox `pending` backlog older than 5 minutes, repeatedly | Delays, then Meta retry storms | Move draining to Cloudflare Queues | included in Workers Paid (1M ops/month, +$0.40/M) |
| 9 | More than ~**100 tenants** | per-tenant analytics queries contend on one DB | Shard: one D1 per tenant group (100,000 DBs included on Paid) or move to Postgres per #7 | $5 to $50/month (est.) |
| 10 | Meta spend (not hosting) | Message delivery stops without a payment method; costs scale with usage | See [meta-cost-model.md](meta-cost-model.md): tenant WABA billed by Meta directly | Rs 312 to Rs 2,674 per tenant per month (modelled) |

## Order of upgrades (expected)

1. Workers Paid ($5/mo): first trigger, expected well before 20 tenants at the high end of the range.
2. Archival to R2 (code, free).
3. Queues (included in Paid).
4. Postgres: only when a single D1 database is the bottleneck. This is a configuration change in the `Db` adapter, not a rewrite, but it is **untested in production**; do a rehearsal restore on Neon before relying on it.

## What is NOT scaled by this playbook

- Meta rate limits and per-number messaging tiers (Meta controls these; see provider guide in Phase 6).
- Payment gateway limits (Razorpay and EaseBuzz per merchant).
- Human agent capacity.
