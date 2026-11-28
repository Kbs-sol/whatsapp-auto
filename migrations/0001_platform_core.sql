-- Platform core. Portable subset: runs unchanged on SQLite (D1) and Postgres.
-- Conventions: TEXT ids (app-generated), BIGINT epoch-millis, INTEGER 0/1 booleans, TEXT json.

CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'trial',      -- trial | active | suspended | closed
  plan TEXT NOT NULL DEFAULT 'trial',        -- trial | starter | growth
  trial_ends_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  is_superadmin INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);

CREATE TABLE memberships (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,                        -- owner | manager | agent | viewer
  created_at BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX idx_memberships_user ON memberships(user_id);

-- Append-only. tenant_id is NULL for platform-level (superadmin) actions.
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  meta TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_audit_tenant_time ON audit_log(tenant_id, created_at);

-- Durable inbox for webhooks (WhatsApp, Razorpay, EaseBuzz). The HTTP handler verifies the
-- signature, inserts here (idempotent via dedupe key) and returns 200; a worker drains it.
-- This is the "queue" on the free tier; it can be swapped for Cloudflare Queues / SQS later.
CREATE TABLE webhook_inbox (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,                      -- whatsapp | razorpay | easebuzz
  tenant_id TEXT,
  dedupe_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',    -- pending | done | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  received_at BIGINT NOT NULL,
  processed_at BIGINT,
  last_error TEXT
);
CREATE UNIQUE INDEX uq_inbox_dedupe ON webhook_inbox(source, dedupe_key);
CREATE INDEX idx_inbox_pending ON webhook_inbox(status, received_at);

-- Daily counters for the free-tier usage monitor and per-tenant plan limits.
-- tenant_id = '' means platform-wide.
CREATE TABLE usage_daily (
  day TEXT NOT NULL,                         -- YYYY-MM-DD (UTC)
  metric TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT '',
  value BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric, tenant_id)
);
