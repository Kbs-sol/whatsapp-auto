# API reference (Phase 2)

Base path `/api`. JSON in, JSON out. Errors always look like:

```json
{ "error": { "code": "validation_failed", "message": "Invalid input", "details": [ { "path": "email", "message": "..." } ] } }
```

Auth is a session cookie (`sid`, HttpOnly). Non-GET requests must be same-origin. Every response carries `X-Request-Id`.

| Status | Meaning |
|---|---|
| 401 | not signed in |
| 403 | signed in but lacking the role, or tenant is suspended/closed (read-only) |
| 404 | not found, **or you are not a member of that tenant** |
| 422 | validation failed |
| 429 | rate limited; see `Retry-After` |
| 503 | a required secret is not configured |

## Auth

| Method and path | Role | Notes |
|---|---|---|
| `POST /auth/signup` | public | `{email, password (>=10), businessName, name?}`. Creates tenant (14-day trial) + owner, signs in. 10/hour/IP. |
| `POST /auth/login` | public | 10 attempts / 15 min / account, 30 / 15 min / IP. Same error for unknown email and wrong password. |
| `POST /auth/logout` | any | Deletes the session. |
| `GET /auth/me` | signed in | User plus tenant memberships. |
| `POST /auth/bootstrap` | token | `{token, email, password}`. 404 unless `BOOTSTRAP_TOKEN` is set. Works once. |

## Tenant (`/tenants/:tenantId/...`)

| Method and path | Min role | Notes |
|---|---|---|
| `GET /` | viewer | Tenant, your role, WhatsApp connection status. Never returns tokens. |
| `GET /conversations?status=&limit=` | viewer | Shared inbox list, newest first. |
| `GET /conversations/:id/messages` | viewer | Oldest first, up to 200. |
| `PATCH /conversations/:id` | agent | `{status?: open\|handoff\|closed, assignedUserId?, markRead?}` |
| `GET /contacts` | viewer | Includes opt-in status. |
| `PUT /contacts/:id/consent` | agent | `{status: opted_in\|opted_out, source?: manual\|import}`. Audited. |
| `DELETE /contacts/:id` | manager | Erases messages and conversation. Opted-out contacts keep a minimised suppression row. |
| `PUT /whatsapp` | owner | `{phoneNumberId, wabaId?, displayPhone?, accessToken}`. Token encrypted at rest. 409 if the number belongs to another tenant. Status stays `pending`. |
| `GET /audit` | manager | Newest first. |
| `GET /export` | owner | Full JSON export, no secrets. Audited. |
| `POST /erase` | owner | `{confirm: <tenant slug>}`. Irreversible. Archived messages in R2 under `archive/<tenantId>/` are not deleted; the operator must purge them. |

Superadmins can act on any tenant at **manager** level for support. Owner-only actions (WhatsApp connect, export, erase) stay owner-only.

## Admin (superadmin only)

| Method and path | Notes |
|---|---|
| `GET /admin/usage` | Free-tier lines with `pct` and `level` (`ok`, `warn` >= 70%, `critical` >= 90%, `exceeded` >= 100%). In-app counters can under-count. |
| `GET /admin/tenants` | Up to 200, with member and inbound-message totals. |
| `PATCH /admin/tenants/:id` | `{status: trial\|active\|suspended\|closed, reason?}`. Audited. |
| `POST /admin/maintenance` | Force a maintenance run. |
| `GET /admin/inbox-health` | Webhook inbox counts by status and oldest pending. |

## Webhooks

| Method and path | Notes |
|---|---|
| `GET /webhooks/whatsapp` | Meta handshake. Echoes `hub.challenge` if `hub.verify_token` matches `META_VERIFY_TOKEN`. |
| `POST /webhooks/whatsapp` | Verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body, `META_APP_SECRET`). 401 on mismatch, 413 over 1 MB. Returns `{queued, duplicates, statuses, unroutable, ignored}`. Unroutable means the `phone_number_id` matches no tenant; those messages are dropped, not stored. |

## Health

`GET /health` returns `{ok, service, phase, time}` and touches no storage.
