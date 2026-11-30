# Manual steps that need you (credentials, legal, Meta approval)

Maintained across phases. Status: `todo` = needs you, `later` = not needed until the named phase.

| # | Step | Needs | When | Status |
|---|---|---|---|---|
| M1 | Revoke the GitHub PAT you shared after the task. It was pasted in plain text into the chat; treat it as exposed. | GitHub account | after Phase 7 | todo |
| M2 | ~~Choose the deployment path.~~ **Decided (PR #1, Q1): your own Cloudflare account, `wrangler pages deploy` to `*.pages.dev`.** | done | done | done |
| M3 | Enter a Cloudflare API token in the project's Deploy panel (permissions: Account > Cloudflare Pages Edit, D1 Edit, Workers R2 Storage Edit). Required because BYOK was chosen. Note: sites deployed this way do not inherit Genspark hosted access rules. | Cloudflare | before Phase 7 | todo |
| M9 | Generate and set production secrets (commands in docs/operations when written; summary in README): `ENCRYPTION_KEY` (32 random bytes, base64url), `META_APP_SECRET`, `META_VERIFY_TOKEN` (any string you choose, also typed into Meta's webhook screen), `BOOTSTRAP_TOKEN` (used once to create the first superadmin, then delete it). Losing `ENCRYPTION_KEY` makes stored WhatsApp tokens unrecoverable; back it up in a password manager. | you | Phase 7 | later |
| M4 | Meta Business portfolio and business verification. | legal entity docs | Phase 3 | later |
| M5 | Meta app with WhatsApp product, Embedded Signup configuration, system user token, app review for `whatsapp_business_management` and `whatsapp_business_messaging`. Tech Provider status is required to onboard other businesses via Embedded Signup. | Meta, can take days to weeks | Phase 3 | later |
| M6 | Razorpay and/or EaseBuzz merchant accounts and KYC (each tenant uses their own; platform needs one only for its own SaaS billing, which starts manual). | per tenant | Phase 3 | later |
| M7 | Privacy policy and terms of service, GST registration if applicable. | legal | before go-live | later |
| M8 | Each tenant adds a payment method in Meta Billing Hub, otherwise Meta stops delivering service messages beyond the free 1,000/month (from 2026-10-01). | each tenant | tenant onboarding | later |

Phase 2 added no new credential requirements beyond M3 and M9, which apply at deployment.
