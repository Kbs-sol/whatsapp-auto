# Free-tier limits and sources

All figures fetched 2026-11-28 from the linked official pages. Limits change often (Cloudflare began hard-enforcing D1 free limits on 2026-09-01). Re-verify quarterly. Machine-readable copy: `src/lib/limits.ts`.

## Cloudflare (chosen stack)

| Resource | Free | Paid ($5/mo Workers Paid) | Source |
|---|---|---|---|
| Worker requests | 100,000/day, 10 ms CPU each | 10M/mo incl., +$0.30/M | [pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Static asset requests | unlimited, free | same | pricing |
| D1 rows read | 5M/day | 25B/mo incl. | pricing |
| D1 rows written | **100,000/day** (queries fail past the limit since 2026-09-01) | 50M/mo incl., +$1/M | pricing, [changelog](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/) |
| D1 storage | 5 GB account, **500 MB per database** | 10 GB per database, +$0.75/GB-mo beyond 5 GB | [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) |
| D1 queries per Worker invocation | 50 | 1,000 | D1 limits |
| D1 Time Travel | 7 days | 30 days | D1 limits |
| R2 storage / Class A / Class B | 10 GB / 1M / 10M per month, egress free | $0.015/GB-mo | pricing |
| Queues | 10,000 ops/day, 24 h retention | 1M ops/mo incl. | pricing (not used at launch) |
| Workers Logs | 200,000 events/day, 3 days | 20M/mo, 7 days | pricing |

D1 bills index maintenance as extra rows written. That is why the binding limit is rows written, not requests.

## Alternatives we checked (why they lost)

| Platform | Relevant limit | Source |
|---|---|---|
| Vercel Hobby | personal / non-commercial use only; 1M function invocations | [Hobby plan](https://vercel.com/docs/plans/hobby) and Vercel terms (via third-party summaries; confirm against the terms before relying on this) |
| Render free | web services sleep after 15 min idle (~1 min wake); Postgres 1 GB, **expires after 30 days**, deleted after 14-day grace; "do not use for production" | [Render free](https://render.com/docs/free) |
| Neon free | 100 CU-hours/project/mo, 1 GB/project, scale-to-zero after 5 min, 6 h restore window | [Neon plans](https://neon.com/docs/introduction/plans) |
| Supabase free | 500 MB DB, 500k edge invocations, pauses after 1 week inactivity | [Supabase pricing](https://supabase.com/pricing) |
| Railway | Free = $1/mo usage and sleeps; Hobby $5/mo incl. $5 usage | [Railway plans](https://docs.railway.com/reference/pricing/plans) |
| Fly.io | pay as you go; small app + Managed Postgres Developer about $9.39/mo (Fly's example) | [Fly pricing](https://fly.io/docs/about/pricing/) |
| Oracle Always Free | up to 2 Arm OCPU / 12 GB; idle instances may be reclaimed; capacity errors possible | [OCI Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) |
| Firebase | Cloud Functions and outbound non-Google calls need the Blaze plan | third-party summaries of firebase.google.com/pricing; **not verified against the official page** |

Not independently verified: the Vercel commercial-use clause (read through summaries) and Firebase Blaze requirement (search snippets only). Neither affects the decision, since both stacks lose on other grounds, but treat them as secondary-source claims.

## Meta (WhatsApp Business Platform)

See [meta-cost-model.md](meta-cost-model.md). Source: [Meta pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) (updated 2026-11-18) and the official INR rate card workbook linked from it.
