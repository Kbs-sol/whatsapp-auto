-- Phase 2: authentication, WhatsApp connection, contacts, conversations, messages.
-- Same portable subset as 0001 (see src/ports/db.ts).

CREATE TABLE credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  password_hash TEXT NOT NULL,               -- pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>
  updated_at BIGINT NOT NULL
);

-- Session id is SHA-256(token); the raw token only ever lives in the cookie.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  user_agent TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- Fixed-window counters for abuse-sensitive endpoints only (login, signup). General API
-- limiting is in-memory per isolate because every counter write would cost D1 rows.
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start BIGINT NOT NULL,
  count INTEGER NOT NULL
);

-- Tiny key/value table for platform bookkeeping (e.g. last maintenance run). Replaces cron.
CREATE TABLE platform_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);

-- One WhatsApp number per tenant row. phone_number_id is globally unique: the webhook routes on it.
CREATE TABLE wa_connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  phone_number_id TEXT NOT NULL,
  waba_id TEXT,
  display_phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending',    -- pending | connected | error | disconnected
  status_detail TEXT,
  access_token_enc TEXT,                     -- AES-GCM (src/lib/crypto.ts), bound to tenant id
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX uq_wa_phone_number ON wa_connections(phone_number_id);
CREATE INDEX idx_wa_tenant ON wa_connections(tenant_id);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  wa_id TEXT NOT NULL,                       -- E.164 digits without '+', as Meta sends it
  name TEXT,
  opt_in_status TEXT NOT NULL DEFAULT 'unknown',  -- unknown | opted_in | opted_out
  opt_in_source TEXT,                        -- inbound_message | keyword | manual | import
  opt_in_at BIGINT,
  opt_out_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX uq_contacts_tenant_wa ON contacts(tenant_id, wa_id);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  status TEXT NOT NULL DEFAULT 'open',       -- open | handoff | closed
  assigned_user_id TEXT,
  last_message_at BIGINT NOT NULL,
  last_inbound_at BIGINT,                    -- drives the 24 h customer-service window
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX uq_conv_tenant_contact ON conversations(tenant_id, contact_id);
CREATE INDEX idx_conv_inbox ON conversations(tenant_id, status, last_message_at);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  wa_message_id TEXT,                         -- wamid; NULL until Meta accepts an outbound message
  direction TEXT NOT NULL,                    -- in | out
  type TEXT NOT NULL,                         -- text | button | list | image | ... | unsupported
  body TEXT,
  meta TEXT,                                  -- small JSON (button payload, media id, template name)
  status TEXT NOT NULL DEFAULT 'received',    -- received | queued | sent | delivered | read | failed
  status_rank INTEGER NOT NULL DEFAULT 0,     -- monotonic guard: sent 1, delivered 2, read 3, failed 9
  status_at BIGINT,
  error TEXT,
  pricing_category TEXT,                      -- from Meta status webhooks, for cost reconciliation
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX uq_messages_wamid ON messages(wa_message_id);
CREATE INDEX idx_messages_conv ON messages(conversation_id, created_at);
