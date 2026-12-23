-- M12 / 0033: verified external partner pharmacist on the existing entity gate.
-- Additive only: no legacy table or permission grant is changed. Partner
-- identity stays on entity_profiles with no branch_users and no user_roles.

INSERT INTO entity_categories(code, name_ar, description, icon, is_active,
  allow_self_registration, requires_admin_approval, auto_publish_offers,
  default_landing_route, enabled_modules, custom_fields_schema, theme_accent,
  created_at, updated_at)
VALUES('partner_pharmacist', 'صيدلي شريك',
  'صيدلية خارجية معتمدة تشتري بالجملة وتتبادل الأدوية مع الصيادلة الشركاء',
  'pharmacy', 1, 1, 1, 0, '/entity-portal.html',
  '["profile","partner_inbound","partner_purchasing"]',
  '[{"key":"businessName","label":"الاسم التجاري","type":"text","required":true,"maxLength":120},{"key":"licenseNumber","label":"رقم الترخيص","type":"text","required":true,"maxLength":64},{"key":"addressText","label":"العنوان المختصر / المنطقة","type":"text","required":false,"maxLength":240},{"key":"contactPhone","label":"هاتف الصيدلية","type":"text","required":false,"maxLength":32}]',
  '#087c68', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z')
ON CONFLICT(code) DO NOTHING;

-- One platform-wide wholesale price book. Retail (product_prices /
-- branch_prices) is untouched; items without a wholesale price are invisible
-- to partners so retail pricing cannot leak.
CREATE TABLE wholesale_prices (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  product_unit_id TEXT NOT NULL,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
) STRICT;
CREATE INDEX wholesale_prices_lookup
  ON wholesale_prices(product_id,product_unit_id,currency_code,valid_from);

CREATE TRIGGER wholesale_prices_no_overlap_insert
BEFORE INSERT ON wholesale_prices
WHEN EXISTS (
  SELECT 1 FROM wholesale_prices old
  WHERE old.product_id=NEW.product_id AND old.product_unit_id=NEW.product_unit_id
    AND old.currency_code=NEW.currency_code
    AND old.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(old.valid_to,'9999-12-31T23:59:59.999Z') > NEW.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping wholesale price interval');
END;
CREATE TRIGGER wholesale_prices_no_overlap_update
BEFORE UPDATE OF valid_to ON wholesale_prices
WHEN EXISTS (
  SELECT 1 FROM wholesale_prices other
  WHERE other.product_id=OLD.product_id AND other.product_unit_id=OLD.product_unit_id
    AND other.currency_code=OLD.currency_code AND other.id<>OLD.id
    AND other.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(other.valid_to,'9999-12-31T23:59:59.999Z') > OLD.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping wholesale price interval');
END;
CREATE TRIGGER wholesale_prices_valid_to_once
BEFORE UPDATE OF valid_to ON wholesale_prices
WHEN OLD.valid_to IS NOT NULL AND NEW.valid_to IS NOT OLD.valid_to
BEGIN
  SELECT RAISE(ABORT,'wholesale price validity can only be closed once');
END;
CREATE TRIGGER wholesale_prices_amount_immutable
BEFORE UPDATE OF product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
ON wholesale_prices BEGIN
  SELECT RAISE(ABORT,'wholesale price records are immutable');
END;
CREATE TRIGGER wholesale_prices_no_delete
BEFORE DELETE ON wholesale_prices BEGIN
  SELECT RAISE(ABORT,'wholesale price records cannot be deleted');
END;

-- Partner wholesale purchases become ordinary branch orders handled by the
-- warehouse queue (FEFO reservation and invoicing), distinguished by this FK.
ALTER TABLE orders ADD COLUMN partner_profile_id TEXT REFERENCES entity_profiles(id);
CREATE INDEX orders_partner_profile_time ON orders(partner_profile_id,submitted_at);

-- A dedicated customers row per (partner, branch) keeps the orders customer_id
-- FK intact without ever creating a customer_user_links retail account.
CREATE TABLE partner_customers (
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY(partner_profile_id,branch_id),
  UNIQUE(customer_id)
) STRICT;

-- One unified inbox for inbound partner requests. Phase 1 carries only
-- wholesale exchange between two approved partners; later phases extend the
-- source_type CHECK without changing the table or the decision endpoint.
CREATE TABLE partner_inbound_requests (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  sender_partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  source_type TEXT NOT NULL DEFAULT 'wholesale_exchange'
    CHECK (source_type IN ('wholesale_exchange')),
  source_ref TEXT,
  items_json TEXT NOT NULL,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','expired')),
  decision_reason TEXT CHECK (decision_reason IS NULL OR length(trim(decision_reason)) BETWEEN 8 AND 500),
  decided_at TEXT,
  decided_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (sender_partner_profile_id <> partner_profile_id),
  CHECK (expires_at > created_at),
  CHECK (
    (status='pending' AND decision_reason IS NULL AND decided_at IS NULL AND decided_by IS NULL) OR
    (status='accepted' AND decision_reason IS NULL AND decided_at IS NOT NULL AND decided_by IS NOT NULL) OR
    (status='rejected' AND decision_reason IS NOT NULL AND decided_at IS NOT NULL AND decided_by IS NOT NULL) OR
    (status='expired' AND decision_reason IS NULL AND decided_at IS NOT NULL AND decided_by IS NULL)
  )
) STRICT;
CREATE INDEX partner_inbound_recipient_status
  ON partner_inbound_requests(partner_profile_id,status,expires_at,created_at DESC);
CREATE INDEX partner_inbound_sender_time
  ON partner_inbound_requests(sender_partner_profile_id,created_at DESC);

CREATE TRIGGER partner_inbound_identity_immutable
BEFORE UPDATE OF id,partner_profile_id,sender_partner_profile_id,source_type,source_ref,
  items_json,currency_code,created_at,expires_at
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

CREATE TABLE partner_command_keys (
  id TEXT PRIMARY KEY,
  partner_profile_id TEXT NOT NULL REFERENCES entity_profiles(id),
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(partner_profile_id,actor_user_id,operation,idempotency_key)
) STRICT;
CREATE INDEX partner_command_keys_expiry ON partner_command_keys(expires_at);
