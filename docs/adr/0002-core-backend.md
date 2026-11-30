# ADR 0002: Core backend design (Phase 2)

Status: accepted. Date: 2026-11-29. Builds on [ADR 0001](0001-stack-decision.md).

## Decisions and why

| # | Decision | Why | Cost / risk |
|---|---|---|---|
| 1 | **Durable `webhook_inbox`, then 200, then drain after the response.** Signature check on the raw body, idempotent insert on `(source, dedupe_key)`. | Meta retries failed deliveries for up to 7 days and Razorpay for 24 h, so we must acknowledge fast and never lose a payload. No queue product is free and reliable enough at $0. | 7 of the 15 rows written per inbound message. Lever if the write budget gets tight: process single-message payloads inline (weaker retry guarantees). |
| 2 | **Status webhooks are applied inline**, with a monotonic guard (`status_rank < new rank`). | They arrive 3x per outbound message and out of order. An inbox row for each would triple write cost. | A crash mid-update loses one status; Meta's retry repairs it. |
| 3 | **Tenant scoping in one middleware (`tenantScope`)**, every tenant-table query also carries `tenant_id = ?`. Non-members get **404, not 403**. | Isolation must not depend on each route remembering a check. 404 stops tenant-id probing. | Two layers to keep in sync; tests cover cross-tenant reads, writes, status updates and erasure. |
| 4 | **AES-256-GCM with the tenant id as AAD** for stored secrets. | A ciphertext copied into another tenant's row fails to decrypt. | Losing `ENCRYPTION_KEY` loses all stored tokens. Manual step M9. |
| 5 | **PBKDF2-SHA256 at 100,000 iterations.** | Web Crypto on Workers caps PBKDF2 at 100,000. OWASP recommends 600,000 for PBKDF2-SHA256. | **Below current OWASP guidance.** Mitigations: per-login rate limits (10 per account and 30 per IP per 15 min, stored in the DB so they hold across isolates), hash stores its iteration count so it can be upgraded, 10-character minimum. Moving to Argon2 needs off-Worker compute. Recorded as an accepted risk. |
| 6 | **Sessions: random 256-bit token in an HttpOnly, SameSite=Lax cookie; DB stores only SHA-256(token).** A DB leak does not leak usable sessions. | Standard, no JWT revocation problem. | One D1 read per authenticated request. |
| 7 | **CSRF: same-origin check on non-GET `/api/*`** (Origin header, `Sec-Fetch-Site` fallback), plus SameSite=Lax. Webhooks are exempt because they are signature-verified. | No tokens to thread through a server-rendered UI. | Requests with neither Origin nor Sec-Fetch-Site are allowed (non-browser clients). That is fine because they carry no ambient cookie. |
| 8 | **Two rate limiters.** In-memory per isolate for general API bursts (free). DB-backed fixed window for login, signup and bootstrap (about 2 rows written per attempt). | A per-isolate counter alone is bypassable on login; counting every API call in D1 would burn the write budget. | Login attempts cost write budget; bounded by the limits themselves. |
| 9 | **No cron.** Maintenance (expired sessions, old inbox rows, rate-limit rows, archival to R2) runs lazily after webhook traffic, claimed atomically via `platform_state` at most once per 6 h. | Free tier and hosted deploy have no cron triggers. | Runs only when traffic arrives. A dead-quiet platform does no maintenance, which is also when it needs none. `POST /api/admin/maintenance` forces a run. |
| 10 | **Archival uploads to R2 before deleting from D1.** Messages older than 90 days. | Keeps the DB under the free 500 MB cap. A crash can duplicate but never lose data. | Export covers only unarchived messages; the export response says so. |
| 11 | **Usage metering is buffered in memory and flushed in batches.** | Writing a counter per request would itself cost rows. | **Counters under-count** if an isolate dies between flushes. The report says so; Cloudflare's dashboard is authoritative. |
| 12 | **Opt-out is a keyword match on the whole message** (`STOP`, `UNSUBSCRIBE`, `CANCEL`, `OPT OUT`), not a substring search. | "please stop the delivery at noon" must not unsubscribe a customer. | A customer who writes "stop sending me messages" is not auto-opted-out. Agents can set consent manually; flagged for Phase 3 handling. |
| 13 | **Contact erasure keeps a minimised suppression row for opted-out contacts** (wa_id and status only, name removed). | Erasing an opt-out record would let us message someone who asked us to stop. | Retains a phone number. Disclosed in the tenant guide when written. |
| 14 | **First superadmin via a one-time `BOOTSTRAP_TOKEN`**, 404 when unset, permanently disabled once any superadmin exists. | No seeded default password. | If the token leaks before use, an attacker could claim superadmin. Set it, use it, delete it. |

## What this phase does NOT do

- No outbound sending, templates, Embedded Signup, flows, catalog, orders or payments (Phases 3 and 4). `PUT /whatsapp` stores a token the tenant supplies and leaves the connection `pending`; nothing calls Meta yet, so `connected` is never set and no token is validated.
- No email (password reset, invitations, invoices). Members are added by database insert only in tests; there is no invite flow yet. **Open question Q5.**
- No TOTP/2FA for owners or superadmin. **Open question Q6.**
- Tests run against SQLite and PGlite. Nothing has run against a real D1 binding or `wrangler pages dev` yet.
