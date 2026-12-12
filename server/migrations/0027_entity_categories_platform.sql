-- M10 / 0027: configurable multi-category platform (entity categories, entity
-- profiles and published entity offers) with full administrator governance.
-- Every table in this migration is additive; no legacy table is touched.

CREATE TABLE entity_categories (
  code TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'building',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  allow_self_registration INTEGER NOT NULL DEFAULT 0 CHECK (allow_self_registration IN (0,1)),
  requires_admin_approval INTEGER NOT NULL DEFAULT 0 CHECK (requires_admin_approval IN (0,1)),
  auto_publish_offers INTEGER NOT NULL DEFAULT 0 CHECK (auto_publish_offers IN (0,1)),
  default_landing_route TEXT NOT NULL DEFAULT '/entity-portal.html',
  enabled_modules TEXT NOT NULL DEFAULT '[]',
  custom_fields_schema TEXT NOT NULL DEFAULT '[]',
  theme_accent TEXT NOT NULL DEFAULT '#087c68',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE entity_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  category_code TEXT NOT NULL REFERENCES entity_categories(code),
  business_name TEXT NOT NULL,
  license_number TEXT,
  address_text TEXT,
  contact_phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','suspended','rejected')),
  form_data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  review_note TEXT,
  CHECK (
    (status='pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND review_note IS NULL) OR
    (status IN ('approved','rejected','suspended') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
) STRICT;

CREATE TABLE entity_offers (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES entity_profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'offer' CHECK (kind IN ('offer','service','package')),
  price_minor INTEGER CHECK (price_minor IS NULL OR price_minor >= 0),
  currency_code TEXT NOT NULL DEFAULT 'YER',
  discount_percent INTEGER CHECK (discount_percent IS NULL OR (discount_percent BETWEEN 1 AND 100)),
  target_categories TEXT NOT NULL DEFAULT '[]',
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_review','published','paused','rejected')),
  paused_from TEXT CHECK (paused_from IS NULL OR paused_from IN ('draft','pending_review','published','paused')),
  is_featured INTEGER NOT NULL DEFAULT 0 CHECK (is_featured IN (0,1)),
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  decided_by TEXT REFERENCES users(id),
  decided_at TEXT,
  decision_note TEXT,
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
) STRICT;

CREATE INDEX entity_offers_entity_status ON entity_offers(entity_id, status, display_order);
CREATE INDEX entity_offers_public_window
  ON entity_offers(status, starts_at, ends_at, display_order);
CREATE INDEX entity_profiles_status ON entity_profiles(status, category_code);

CREATE TRIGGER entity_categories_no_delete
BEFORE DELETE ON entity_categories BEGIN
  SELECT RAISE(ABORT, 'entity categories cannot be deleted; deactivate instead');
END;

-- Categories that manage public visibility of their own offers are governed by
-- global-scoped permissions. Only the System Owner receives them by default.
INSERT INTO permissions(id, code, description, scope) VALUES
  ('categories-manage', 'categories.manage', 'Create, update and deactivate account/entity categories', 'global'),
  ('entities-manage', 'entities.manage', 'Approve, suspend and govern entity profiles', 'global'),
  ('offers-publish', 'offers.publish', 'Approve, reject, pause and feature entity offers', 'global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='owner' AND p.code IN ('categories.manage','entities.manage','offers.publish');

-- Default categories. The customer category backs the existing self-registration
-- flow (branch-bound); pharmacy and company start in the admin-approval queue.
INSERT INTO entity_categories(code, name_ar, description, icon, is_active, allow_self_registration, requires_admin_approval, auto_publish_offers, default_landing_route, enabled_modules, custom_fields_schema, theme_accent, created_at, updated_at) VALUES
  ('customer', 'عميل / مستخدم عادي', 'حساب شخصي لمتابعة المتجر والوصفات والطلبات', 'user', 1, 1, 0, 0, '/storefront.html', '["storefront"]', '[]', '#087c68', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z'),
  ('pharmacy', 'صيدلية', 'صيدلية معتمدة تدير خدماتها وعروضها بنفسها', 'pharmacy', 1, 1, 1, 0, '/entity-portal.html', '["profile","stats","offers"]', '[{"key":"businessName","label":"الاسم التجاري","type":"text","required":true,"maxLength":120},{"key":"licenseNumber","label":"رقم الترخيص","type":"text","required":true,"maxLength":64},{"key":"addressText","label":"العنوان","type":"text","required":false,"maxLength":240}]', '#087c68', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z'),
  ('company', 'شركة / مورّد', 'شركة أو مورّد يقدم عروض الجملة للصيدليات والعملاء', 'building', 1, 1, 1, 0, '/entity-portal.html', '["profile","stats","offers"]', '[{"key":"businessName","label":"الاسم التجاري","type":"text","required":true,"maxLength":120},{"key":"licenseNumber","label":"رقم السجل / الترخيص","type":"text","required":true,"maxLength":64},{"key":"addressText","label":"العنوان","type":"text","required":false,"maxLength":240}]', '#28547a', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z')
ON CONFLICT(code) DO NOTHING;
