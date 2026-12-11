-- M3 / 0005: global catalog, versioned product units, barcodes and price books.
-- Catalog records contain no stock balances. Operational inventory is introduced later.

CREATE TABLE units (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  normalized_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  symbol TEXT,
  precision_policy TEXT NOT NULL DEFAULT 'integer'
    CHECK (precision_policy IN ('integer','decimal')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES categories(id),
  code TEXT NOT NULL,
  normalized_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tracking_policy TEXT NOT NULL DEFAULT 'batch_expiry_required'
    CHECK (tracking_policy IN ('batch_expiry_required','batch_required_only','not_tracked')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (parent_id IS NULL OR parent_id <> id)
) STRICT;
CREATE INDEX categories_parent ON categories(parent_id);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  normalized_sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  search_name TEXT NOT NULL,
  generic_name TEXT,
  generic_search_name TEXT,
  category_id TEXT REFERENCES categories(id),
  manufacturer TEXT,
  description TEXT,
  base_unit_id TEXT NOT NULL REFERENCES units(id),
  tracking_policy TEXT NOT NULL DEFAULT 'batch_expiry_required'
    CHECK (tracking_policy IN ('batch_expiry_required','batch_required_only','not_tracked')),
  is_splittable INTEGER NOT NULL DEFAULT 1 CHECK (is_splittable IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by TEXT REFERENCES users(id),
  updated_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX products_name_search ON products(search_name);
CREATE INDEX products_category_active ON products(category_id,is_active);

CREATE TABLE product_units (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  unit_id TEXT NOT NULL REFERENCES units(id),
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  to_base_numerator INTEGER NOT NULL CHECK (to_base_numerator > 0),
  to_base_denominator INTEGER NOT NULL CHECK (to_base_denominator > 0),
  is_base INTEGER NOT NULL DEFAULT 0 CHECK (is_base IN (0,1)),
  can_purchase INTEGER NOT NULL DEFAULT 1 CHECK (can_purchase IN (0,1)),
  can_sell INTEGER NOT NULL DEFAULT 1 CHECK (can_sell IN (0,1)),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  supersedes_id TEXT REFERENCES product_units(id),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(product_id,unit_id,version_no),
  UNIQUE(id,product_id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (is_base = 0 OR (to_base_numerator = 1 AND to_base_denominator = 1))
) STRICT;
CREATE UNIQUE INDEX one_current_base_unit_per_product
  ON product_units(product_id) WHERE is_base=1 AND valid_to IS NULL;
CREATE UNIQUE INDEX one_current_product_unit_version
  ON product_units(product_id,unit_id) WHERE valid_to IS NULL;
CREATE INDEX product_units_product ON product_units(product_id,valid_from);

CREATE TABLE barcodes (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  product_unit_id TEXT NOT NULL,
  code TEXT NOT NULL,
  normalized_code TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  supersedes_id TEXT REFERENCES barcodes(id),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
) STRICT;
CREATE UNIQUE INDEX one_current_active_barcode_code
  ON barcodes(normalized_code) WHERE is_active=1 AND valid_to IS NULL;
CREATE UNIQUE INDEX one_active_primary_barcode_per_unit
  ON barcodes(product_unit_id) WHERE is_primary=1 AND is_active=1 AND valid_to IS NULL;
CREATE INDEX barcodes_product ON barcodes(product_id,is_active,valid_from);

CREATE TABLE product_prices (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  product_unit_id TEXT NOT NULL,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
) STRICT;
CREATE INDEX product_prices_lookup
  ON product_prices(product_id,product_unit_id,currency_code,valid_from);

CREATE TABLE branch_prices (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL,
  product_unit_id TEXT NOT NULL,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
) STRICT;
CREATE INDEX branch_prices_lookup
  ON branch_prices(branch_id,product_id,product_unit_id,currency_code,valid_from);

-- Seed common neutral units; products select their own base unit.
INSERT INTO units(id,code,normalized_code,name,symbol,precision_policy,is_active,created_at,updated_at) VALUES
  ('unit-tablet','TABLET','tablet','قرص','tab','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-capsule','CAPSULE','capsule','كبسولة','cap','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-strip','STRIP','strip','شريط','strip','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-box','BOX','box','علبة','box','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-carton','CARTON','carton','كرتون','ctn','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-bottle','BOTTLE','bottle','زجاجة','btl','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-microliter','MICROLITER','microliter','ميكرولتر','µl','integer',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z'),
  ('unit-ml','ML','ml','ملليلتر','ml','decimal',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');

-- A base-unit version must agree with the product's declared base unit.
CREATE TRIGGER product_units_base_matches_product
BEFORE INSERT ON product_units
WHEN NEW.is_base=1 AND NOT EXISTS (
  SELECT 1 FROM products p WHERE p.id=NEW.product_id AND p.base_unit_id=NEW.unit_id
)
BEGIN
  SELECT RAISE(ABORT,'base product unit must match products.base_unit_id');
END;

-- Prevent overlapping effective versions for the same product/unit.
CREATE TRIGGER product_units_no_overlap_insert
BEFORE INSERT ON product_units
WHEN EXISTS (
  SELECT 1 FROM product_units old
  WHERE old.product_id=NEW.product_id AND old.unit_id=NEW.unit_id
    AND old.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(old.valid_to,'9999-12-31T23:59:59.999Z') > NEW.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping product unit validity interval');
END;

CREATE TRIGGER product_units_no_overlap_update
BEFORE UPDATE OF valid_to ON product_units
WHEN EXISTS (
  SELECT 1 FROM product_units other
  WHERE other.product_id=OLD.product_id AND other.unit_id=OLD.unit_id AND other.id<>OLD.id
    AND other.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(other.valid_to,'9999-12-31T23:59:59.999Z') > OLD.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping product unit validity interval');
END;

CREATE TRIGGER product_units_ratio_immutable
BEFORE UPDATE OF product_id,unit_id,version_no,to_base_numerator,to_base_denominator,is_base,can_purchase,can_sell,valid_from,supersedes_id
ON product_units
BEGIN
  SELECT RAISE(ABORT,'product unit conversion versions are immutable');
END;
CREATE TRIGGER product_units_valid_to_once
BEFORE UPDATE OF valid_to ON product_units
WHEN OLD.valid_to IS NOT NULL AND NEW.valid_to IS NOT OLD.valid_to
BEGIN
  SELECT RAISE(ABORT,'product unit validity can only be closed once');
END;

CREATE TRIGGER product_units_no_delete
BEFORE DELETE ON product_units BEGIN
  SELECT RAISE(ABORT,'product unit conversion versions cannot be deleted');
END;

-- Global prices cannot overlap for the same product/unit/currency.
CREATE TRIGGER product_prices_no_overlap_insert
BEFORE INSERT ON product_prices
WHEN EXISTS (
  SELECT 1 FROM product_prices old
  WHERE old.product_id=NEW.product_id AND old.product_unit_id=NEW.product_unit_id
    AND old.currency_code=NEW.currency_code
    AND old.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(old.valid_to,'9999-12-31T23:59:59.999Z') > NEW.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping global product price interval');
END;
CREATE TRIGGER branch_prices_no_overlap_insert
BEFORE INSERT ON branch_prices
WHEN EXISTS (
  SELECT 1 FROM branch_prices old
  WHERE old.branch_id=NEW.branch_id AND old.product_id=NEW.product_id
    AND old.product_unit_id=NEW.product_unit_id AND old.currency_code=NEW.currency_code
    AND old.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(old.valid_to,'9999-12-31T23:59:59.999Z') > NEW.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping branch product price interval');
END;

CREATE TRIGGER barcodes_no_overlap_insert
BEFORE INSERT ON barcodes
WHEN EXISTS (
  SELECT 1 FROM barcodes old
  WHERE old.normalized_code=NEW.normalized_code AND old.is_active=1
    AND old.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(old.valid_to,'9999-12-31T23:59:59.999Z') > NEW.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping barcode validity interval');
END;
CREATE TRIGGER barcodes_mapping_immutable
BEFORE UPDATE OF product_id,product_unit_id,code,normalized_code,valid_from,supersedes_id,created_by,created_at
ON barcodes BEGIN
  SELECT RAISE(ABORT,'barcode mapping versions are immutable');
END;
CREATE TRIGGER barcodes_valid_to_once
BEFORE UPDATE OF valid_to ON barcodes
WHEN OLD.valid_to IS NOT NULL AND NEW.valid_to IS NOT OLD.valid_to
BEGIN
  SELECT RAISE(ABORT,'barcode validity can only be closed once');
END;
CREATE TRIGGER barcodes_no_overlap_update
BEFORE UPDATE OF valid_to ON barcodes
WHEN EXISTS (
  SELECT 1 FROM barcodes other
  WHERE other.normalized_code=OLD.normalized_code AND other.id<>OLD.id AND other.is_active=1
    AND other.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(other.valid_to,'9999-12-31T23:59:59.999Z') > OLD.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping barcode validity interval');
END;
CREATE TRIGGER barcodes_no_delete
BEFORE DELETE ON barcodes BEGIN
  SELECT RAISE(ABORT,'barcode mapping versions cannot be deleted');
END;

CREATE TRIGGER product_prices_no_overlap_update
BEFORE UPDATE OF valid_to ON product_prices
WHEN EXISTS (
  SELECT 1 FROM product_prices other
  WHERE other.product_id=OLD.product_id AND other.product_unit_id=OLD.product_unit_id
    AND other.currency_code=OLD.currency_code AND other.id<>OLD.id
    AND other.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(other.valid_to,'9999-12-31T23:59:59.999Z') > OLD.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping global product price interval');
END;
CREATE TRIGGER branch_prices_no_overlap_update
BEFORE UPDATE OF valid_to ON branch_prices
WHEN EXISTS (
  SELECT 1 FROM branch_prices other
  WHERE other.branch_id=OLD.branch_id AND other.product_id=OLD.product_id
    AND other.product_unit_id=OLD.product_unit_id AND other.currency_code=OLD.currency_code
    AND other.id<>OLD.id
    AND other.valid_from < COALESCE(NEW.valid_to,'9999-12-31T23:59:59.999Z')
    AND COALESCE(other.valid_to,'9999-12-31T23:59:59.999Z') > OLD.valid_from
)
BEGIN
  SELECT RAISE(ABORT,'overlapping branch product price interval');
END;
CREATE TRIGGER product_prices_valid_to_once
BEFORE UPDATE OF valid_to ON product_prices
WHEN OLD.valid_to IS NOT NULL AND NEW.valid_to IS NOT OLD.valid_to
BEGIN
  SELECT RAISE(ABORT,'product price validity can only be closed once');
END;
CREATE TRIGGER branch_prices_valid_to_once
BEFORE UPDATE OF valid_to ON branch_prices
WHEN OLD.valid_to IS NOT NULL AND NEW.valid_to IS NOT OLD.valid_to
BEGIN
  SELECT RAISE(ABORT,'branch price validity can only be closed once');
END;

CREATE TRIGGER product_prices_amount_immutable
BEFORE UPDATE OF product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
ON product_prices BEGIN
  SELECT RAISE(ABORT,'product price records are immutable');
END;
CREATE TRIGGER branch_prices_amount_immutable
BEFORE UPDATE OF branch_id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
ON branch_prices BEGIN
  SELECT RAISE(ABORT,'branch price records are immutable');
END;
CREATE TRIGGER product_prices_no_delete
BEFORE DELETE ON product_prices BEGIN
  SELECT RAISE(ABORT,'product price records cannot be deleted');
END;
CREATE TRIGGER branch_prices_no_delete
BEFORE DELETE ON branch_prices BEGIN
  SELECT RAISE(ABORT,'branch price records cannot be deleted');
END;

CREATE TRIGGER units_no_delete
BEFORE DELETE ON units BEGIN
  SELECT RAISE(ABORT,'units cannot be deleted');
END;
CREATE TRIGGER categories_no_delete
BEFORE DELETE ON categories BEGIN
  SELECT RAISE(ABORT,'categories cannot be deleted');
END;
CREATE TRIGGER products_no_delete
BEFORE DELETE ON products BEGIN
  SELECT RAISE(ABORT,'products cannot be deleted');
END;
CREATE TRIGGER products_base_unit_immutable
BEFORE UPDATE OF base_unit_id ON products
WHEN EXISTS (SELECT 1 FROM product_units WHERE product_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT,'product base unit cannot be changed after unit history exists');
END;
