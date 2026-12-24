-- M12 / 0035: Phase 3 — isolated partner API keys, signed webhooks with SSRF
-- guard, and admin-only external code -> catalog unit mapping.
-- No sessions, no user_roles and no admin access are ever granted to API keys.

INSERT INTO permissions(id, code, description, scope) VALUES
  ('partner-item-map-manage', 'partner_item_map.manage',
   'Map external partner item codes to catalog product units', 'global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='owner' AND p.code='partner_item_map.manage';

-- API keys: SHA-256 hash only; plaintext is displayed once at creation.
CREATE TABLE partner_api_keys (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 80),
  key_prefix TEXT NOT NULL CHECK (length(key_prefix) BETWEEN 8 AND 32),
  key_hash TEXT NOT NULL UNIQUE CHECK (length(key_hash)=64),
  scopes TEXT NOT NULL CHECK (json_valid(scopes) AND json_type(scopes)='array'
    AND json_array_length(scopes) BETWEEN 1 AND 3),
  allowed_ips TEXT CHECK (allowed_ips IS NULL OR (json_valid(allowed_ips)
    AND json_type(allowed_ips)='array')),
  revoked_at TEXT,
  last_used_at TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  CHECK (last_used_at IS NULL OR last_used_at >= created_at)
) STRICT;
CREATE INDEX partner_api_keys_profile ON partner_api_keys(partner_profile_id,created_at DESC);

CREATE TRIGGER partner_api_keys_scopes_insert BEFORE INSERT ON partner_api_keys
WHEN EXISTS (SELECT 1 FROM json_each(NEW.scopes)
  WHERE value NOT IN ('inbound:read','inbound:decide','catalog:read'))
BEGIN
  SELECT RAISE(ABORT,'invalid partner api key scope');
END;
CREATE TRIGGER partner_api_keys_scopes_update BEFORE UPDATE OF scopes ON partner_api_keys
WHEN EXISTS (SELECT 1 FROM json_each(NEW.scopes)
  WHERE value NOT IN ('inbound:read','inbound:decide','catalog:read'))
BEGIN
  SELECT RAISE(ABORT,'invalid partner api key scope');
END;

-- Webhooks: encrypted signing secret (AES-256-GCM) plus SHA-256 fingerprint.
CREATE TABLE partner_webhooks (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL UNIQUE REFERENCES entity_profiles(id),
  url TEXT NOT NULL CHECK (url LIKE 'https://%' AND length(url)<=500),
  secret_encrypted TEXT NOT NULL,
  secret_hash TEXT NOT NULL CHECK (length(secret_hash)=64),
  events TEXT NOT NULL DEFAULT '["inbound.requested","inbound.expired"]'
    CHECK (json_valid(events) AND json_type(events)='array'
      AND json_array_length(events) BETWEEN 1 AND 2),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER partner_webhooks_events_insert BEFORE INSERT ON partner_webhooks
WHEN EXISTS (SELECT 1 FROM json_each(NEW.events)
  WHERE value NOT IN ('inbound.requested','inbound.expired'))
BEGIN
  SELECT RAISE(ABORT,'invalid webhook event');
END;
CREATE TRIGGER partner_webhooks_events_update BEFORE UPDATE OF events ON partner_webhooks
WHEN EXISTS (SELECT 1 FROM json_each(NEW.events)
  WHERE value NOT IN ('inbound.requested','inbound.expired'))
BEGIN
  SELECT RAISE(ABORT,'invalid webhook event');
END;

-- Append-only delivery attempts with bounded exponential backoff.
CREATE TABLE partner_webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES partner_webhooks(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('inbound.requested','inbound.expired')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','delivered','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count>=0),
  last_http_status INTEGER,
  last_error TEXT,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  CHECK ((status='delivered' AND delivered_at IS NOT NULL)
      OR (status<>'delivered' AND delivered_at IS NULL))
) STRICT;
CREATE INDEX partner_webhook_deliveries_due
  ON partner_webhook_deliveries(status,next_retry_at,created_at);
CREATE INDEX partner_webhook_deliveries_webhook
  ON partner_webhook_deliveries(webhook_id,created_at DESC);
CREATE TRIGGER partner_webhook_deliveries_no_delete
BEFORE DELETE ON partner_webhook_deliveries BEGIN
  SELECT RAISE(ABORT,'webhook deliveries cannot be deleted');
END;

-- Admin-only mapping of external system codes to validated catalog units.
CREATE TABLE partner_item_map (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  external_code TEXT NOT NULL CHECK (length(trim(external_code)) BETWEEN 1 AND 128),
  normalized_code TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_unit_id TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(partner_profile_id,normalized_code),
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id)
) STRICT;
CREATE INDEX partner_item_map_lookup ON partner_item_map(partner_profile_id,normalized_code);
CREATE TRIGGER partner_item_map_no_partner_write
BEFORE INSERT ON partner_item_map
WHEN (SELECT category_code FROM entity_profiles WHERE id=NEW.partner_profile_id) <> 'partner_pharmacist'
BEGIN
  SELECT RAISE(ABORT,'item map target must be an approved partner pharmacist');
END;

-- Extend the unified inbox with authenticated external_api submissions under
-- the same partner_profile_id isolation and lazy expiry rules.
CREATE TABLE partner_inbound_requests_v3 (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  sender_partner_profile_id TEXT REFERENCES entity_profiles(id),
  api_key_id TEXT REFERENCES partner_api_keys(id),
  source_type TEXT NOT NULL DEFAULT 'wholesale_exchange'
    CHECK (source_type IN ('wholesale_exchange','customer_order','treatment_request','external_api')),
  source_ref TEXT,
  source_branch_id TEXT REFERENCES branches(id),
  source_internal_id TEXT,
  items_json TEXT NOT NULL,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','expired')),
  decision_reason TEXT CHECK (decision_reason IS NULL OR length(trim(decision_reason)) BETWEEN 8 AND 500),
  decided_at TEXT,
  decided_by TEXT REFERENCES users(id),
  return_badge TEXT CHECK (return_badge IN ('partner_rejected','partner_no_response') OR return_badge IS NULL),
  reassigned_at TEXT,
  reassigned_to TEXT CHECK (reassigned_to IS NULL OR reassigned_to='internal_pharmacist'),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (sender_partner_profile_id IS NULL OR sender_partner_profile_id <> partner_profile_id),
  CHECK (expires_at > created_at),
  CHECK (
    (status='pending' AND decision_reason IS NULL AND decided_at IS NULL AND decided_by IS NULL) OR
    (status='accepted' AND decision_reason IS NULL AND decided_at IS NOT NULL
      AND (decided_by IS NOT NULL OR api_key_id IS NOT NULL)) OR
    (status='rejected' AND decision_reason IS NOT NULL AND decided_at IS NOT NULL
      AND (decided_by IS NOT NULL OR api_key_id IS NOT NULL)) OR
    (status='expired' AND decision_reason IS NULL AND decided_at IS NOT NULL AND decided_by IS NULL)
  ),
  CHECK (
    (source_type='wholesale_exchange' AND sender_partner_profile_id IS NOT NULL
      AND api_key_id IS NULL AND source_branch_id IS NULL AND source_internal_id IS NULL
      AND return_badge IS NULL AND reassigned_at IS NULL AND reassigned_to IS NULL)
    OR
    (source_type='external_api' AND sender_partner_profile_id IS NULL
      AND api_key_id IS NOT NULL AND source_ref IS NOT NULL
      AND source_branch_id IS NULL AND source_internal_id IS NULL
      AND return_badge IS NULL AND reassigned_at IS NULL AND reassigned_to IS NULL)
    OR
    (source_type IN ('customer_order','treatment_request') AND sender_partner_profile_id IS NULL
      AND api_key_id IS NULL AND source_branch_id IS NOT NULL AND source_internal_id IS NOT NULL AND source_ref IS NOT NULL
      AND ((status IN ('pending','accepted') AND return_badge IS NULL AND reassigned_at IS NULL
              AND reassigned_to IS NULL)
           OR (status IN ('rejected','expired') AND return_badge IS NOT NULL
              AND reassigned_at IS NOT NULL AND reassigned_to='internal_pharmacist')))
  )
) STRICT;
INSERT INTO partner_inbound_requests_v3(id,partner_profile_id,sender_partner_profile_id,source_type,
  source_ref,source_branch_id,source_internal_id,items_json,currency_code,status,decision_reason,
  decided_at,decided_by,return_badge,reassigned_at,reassigned_to,created_at,expires_at)
  SELECT id,partner_profile_id,sender_partner_profile_id,source_type,source_ref,
    source_branch_id,source_internal_id,items_json,currency_code,status,decision_reason,
    decided_at,decided_by,return_badge,reassigned_at,reassigned_to,created_at,expires_at
  FROM partner_inbound_requests;
DROP TABLE partner_inbound_requests;
ALTER TABLE partner_inbound_requests_v3 RENAME TO partner_inbound_requests;
CREATE INDEX partner_inbound_recipient_status
  ON partner_inbound_requests(partner_profile_id,status,expires_at,created_at DESC);
CREATE INDEX partner_inbound_sender_time
  ON partner_inbound_requests(sender_partner_profile_id,created_at DESC);
CREATE INDEX partner_inbound_routed_source
  ON partner_inbound_requests(source_type,source_internal_id,status);
CREATE TRIGGER partner_inbound_identity_immutable
BEFORE UPDATE OF id,partner_profile_id,sender_partner_profile_id,api_key_id,source_type,source_ref,
  source_branch_id,source_internal_id,items_json,currency_code,created_at,expires_at
ON partner_inbound_requests BEGIN
  SELECT RAISE(ABORT,'partner inbound request identity is immutable');
END;
CREATE TRIGGER partner_inbound_decision_final
BEFORE UPDATE OF status ON partner_inbound_requests
WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT,'partner inbound decision is final');
END;
CREATE TRIGGER partner_inbound_no_delete
BEFORE DELETE ON partner_inbound_requests BEGIN
  SELECT RAISE(ABORT,'partner inbound requests cannot be deleted');
END;

-- Allow isolated API-key idempotency records without any human actor/session.
CREATE TABLE partner_command_keys_v3 (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  actor_user_id TEXT REFERENCES users(id),
  api_key_id TEXT REFERENCES partner_api_keys(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK ((actor_user_id IS NOT NULL AND api_key_id IS NULL)
      OR (actor_user_id IS NULL AND api_key_id IS NOT NULL)),
  CHECK (expires_at > created_at)
) STRICT;
INSERT INTO partner_command_keys_v3(id,partner_profile_id,actor_user_id,api_key_id,operation,
  idempotency_key,request_hash,response_json,created_at,expires_at)
  SELECT id,partner_profile_id,actor_user_id,NULL,operation,idempotency_key,
    request_hash,response_json,created_at,expires_at FROM partner_command_keys;
DROP TABLE partner_command_keys;
ALTER TABLE partner_command_keys_v3 RENAME TO partner_command_keys;
CREATE UNIQUE INDEX partner_command_keys_scope
  ON partner_command_keys(partner_profile_id,COALESCE(actor_user_id,''),COALESCE(api_key_id,''),
    operation,idempotency_key);
CREATE INDEX partner_command_keys_expiry ON partner_command_keys(expires_at);
