-- M9 / 0012: explicit branch storefront enablement and product publication.
CREATE TABLE branch_storefront_settings (
  branch_id TEXT PRIMARY KEY REFERENCES branches(id),
  is_enabled INTEGER NOT NULL DEFAULT 0 CHECK (is_enabled IN (0,1)),
  default_currency_code TEXT NOT NULL DEFAULT 'YER' REFERENCES currencies(code),
  allow_pickup INTEGER NOT NULL DEFAULT 1 CHECK (allow_pickup IN (0,1)),
  allow_delivery INTEGER NOT NULL DEFAULT 1 CHECK (allow_delivery IN (0,1)),
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  CHECK (allow_pickup=1 OR allow_delivery=1)
) STRICT;

CREATE TABLE branch_storefront_products (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  is_visible INTEGER NOT NULL DEFAULT 0 CHECK (is_visible IN (0,1)),
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(branch_id,product_id)
) STRICT;
CREATE INDEX branch_storefront_products_visible
  ON branch_storefront_products(branch_id,is_visible,product_id);

INSERT INTO permissions(id,code,description,scope) VALUES
  ('storefront-manage','storefront.manage','Manage branch storefront settings and published products','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('owner','branch_manager') AND p.code='storefront.manage';
