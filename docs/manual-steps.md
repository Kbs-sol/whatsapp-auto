# Manual steps that need you (credentials, legal, Meta approval)

Maintained across phases. Status: `todo` = needs you, `later` = not needed until the named phase.

| # | Step | Needs | When | Status |
|---|---|---|---|---|
| M1 | Revoke the GitHub PAT you shared after the task. It was pasted in plain text into the chat; treat it as exposed. | GitHub account | after Phase 7 | todo |
| M2 | Choose the deployment path: your own Cloudflare account (`wrangler pages deploy`, `*.pages.dev`) **or** the platform-hosted deploy (`*.vip.gensparksite.com`). The two behave differently (hosted deploy rejects KV and cron triggers, which this design already avoids). | decision | before Phase 7 | todo |
| M3 | Cloudflare account + API token if BYOK path is chosen (Workers, D1, R2 edit permissions). | Cloudflare | Phase 7 | later |
| M4 | Meta Business portfolio and business verification. | legal entity docs | Phase 3 | later |
| M5 | Meta app with WhatsApp product, Embedded Signup configuration, system user token, app review for `whatsapp_business_management` and `whatsapp_business_messaging`. Tech Provider status is required to onboard other businesses via Embedded Signup. | Meta, can take days to weeks | Phase 3 | later |
| M6 | Razorpay and/or EaseBuzz merchant accounts and KYC (each tenant uses their own; platform needs one only for its own SaaS billing, which starts manual). | per tenant | Phase 3 | later |
| M7 | Privacy policy and terms of service, GST registration if applicable. | legal | before go-live | later |
| M8 | Each tenant adds a payment method in Meta Billing Hub, otherwise Meta stops delivering service messages beyond the free 1,000/month (from 2026-10-01). | each tenant | tenant onboarding | later |

Nothing in this phase needs credentials.
