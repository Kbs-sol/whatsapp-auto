import type { Db } from './ports/db'

/** Cloudflare bindings and secrets. See docs/manual-steps.md for how each secret is created. */
export type Bindings = {
  DB: D1Database
  /** R2 bucket for message archives and exports. Optional: archival is skipped when absent. */
  FILES?: R2Bucket
  /** 32 random bytes, base64url. AES-256-GCM master key for tenant secrets. */
  ENCRYPTION_KEY?: string
  /** Meta app secret (X-Hub-Signature-256). One platform app serves all tenants via Embedded Signup. */
  META_APP_SECRET?: string
  /** Shared string you type into the Meta webhook configuration screen. */
  META_VERIFY_TOKEN?: string
  /** Public origin, e.g. https://whatsapp-auto.pages.dev. Used by the CSRF origin check. */
  APP_ORIGIN?: string
  /** One-time secret that lets the first superadmin be created (POST /api/admin/bootstrap). */
  BOOTSTRAP_TOKEN?: string
}

export type SessionUser = { id: string; email: string; name: string | null; isSuperadmin: boolean }

export type TenantCtx = {
  id: string
  role: 'owner' | 'manager' | 'agent' | 'viewer'
  status: string
  plan: string
  viaSuperadmin: boolean
}

export type Vars = {
  db: Db
  requestId: string
  user?: SessionUser
  tenant?: TenantCtx
}

export type AppEnv = { Bindings: Bindings; Variables: Vars }

export class HttpError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503,
    public code: string,
    message?: string,
    public details?: unknown,
  ) {
    super(message ?? code)
  }
}
