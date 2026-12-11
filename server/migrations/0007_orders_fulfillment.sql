-- M5 / 0007: customer contacts, orders, reservations seam and fulfillment lifecycle.
-- This migration does not create sales, invoices, payments or stock issue documents.

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  phone_display TEXT,
  phone_normalized TEXT,
  email TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX customers_phone_lookup ON customers(phone_normalized);
CREATE INDEX customers_name_lookup ON customers(display_name,is_active);

CREATE TABLE customer_addresses (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  label TEXT,
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  address_text TEXT NOT NULL,
  city TEXT,
  delivery_notes TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX customer_addresses_customer ON customer_addresses(customer_id,is_active,is_default);

CREATE TABLE customer_branch_access (
  customer_id TEXT NOT NULL REFERENCES customers(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  first_seen_at TEXT NOT NULL,
  first_seen_by TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY(customer_id,branch_id)
) STRICT;
CREATE INDEX customer_branch_access_branch ON customer_branch_access(branch_id,customer_id);
CREATE TRIGGER customer_branch_access_no_update
BEFORE UPDATE ON customer_branch_access BEGIN
  SELECT RAISE(ABORT,'customer branch access history is immutable');
END;
CREATE TRIGGER customer_branch_access_no_delete
BEFORE DELETE ON customer_branch_access BEGIN
  SELECT RAISE(ABORT,'customer branch access history cannot be deleted');
END;

CREATE TABLE document_sequences (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  document_type TEXT NOT NULL,
  prefix TEXT NOT NULL,
  current_value INTEGER NOT NULL DEFAULT 0 CHECK (current_value>=0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(branch_id,document_type)
) STRICT;

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_number TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('storefront','counter','phone','manual','api')),
  external_reference TEXT,
  customer_id TEXT REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','under_review','accepted','preparing','ready','dispatched',
      'delivered','rejected','cancelled','delivery_failed','needs_revalidation')),
  delivery_method TEXT NOT NULL CHECK (delivery_method IN ('pickup','delivery')),
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  delivery_address TEXT,
  delivery_notes TEXT,
  version_no INTEGER NOT NULL DEFAULT 1 CHECK (version_no>0),
  submitted_at TEXT NOT NULL,
  reviewed_at TEXT,
  accepted_at TEXT,
  cancelled_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,order_number),
  FOREIGN KEY(customer_id,branch_id) REFERENCES customer_branch_access(customer_id,branch_id),
  CHECK (delivery_method<>'delivery' OR (length(trim(contact_name))>0 AND length(trim(contact_phone))>0 AND length(trim(COALESCE(delivery_address,'')))>0))
) STRICT;
CREATE UNIQUE INDEX orders_external_reference_unique
  ON orders(branch_id,channel,external_reference) WHERE external_reference IS NOT NULL;
CREATE INDEX orders_branch_status_time ON orders(branch_id,status,submitted_at);
CREATE INDEX orders_customer_time ON orders(customer_id,submitted_at);
CREATE INDEX orders_branch_phone ON orders(branch_id,contact_phone,submitted_at);

CREATE TABLE order_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no>0),
  product_id TEXT NOT NULL REFERENCES products(id),
  product_unit_id TEXT NOT NULL,
  unit_version_no INTEGER NOT NULL CHECK (unit_version_no>0),
  conversion_numerator INTEGER NOT NULL CHECK (conversion_numerator>0),
  conversion_denominator INTEGER NOT NULL CHECK (conversion_denominator>0),
  entered_quantity_numerator INTEGER NOT NULL CHECK (entered_quantity_numerator>0),
  entered_quantity_denominator INTEGER NOT NULL CHECK (entered_quantity_denominator>0),
  base_quantity INTEGER NOT NULL CHECK (base_quantity>0),
  sku_snapshot TEXT NOT NULL,
  product_name_snapshot TEXT NOT NULL,
  quoted_unit_price_minor INTEGER,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  price_source TEXT CHECK (price_source IN ('global','branch') OR price_source IS NULL),
  quoted_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(order_id,branch_id) REFERENCES orders(id,branch_id),
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  UNIQUE(order_id,line_no),
  CHECK (quoted_unit_price_minor IS NULL OR quoted_unit_price_minor>=0)
) STRICT;
CREATE INDEX order_lines_product ON order_lines(branch_id,product_id,order_id);

CREATE TABLE order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  reason TEXT,
  event_json TEXT NOT NULL DEFAULT '{}',
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  FOREIGN KEY(order_id,branch_id) REFERENCES orders(id,branch_id),
  UNIQUE(id,branch_id)
) STRICT;
CREATE INDEX order_events_order_time ON order_events(order_id,occurred_at);

CREATE TABLE fulfillments (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL DEFAULT 1 CHECK (revision_no>0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','preparing','ready','dispatched','delivered','delivery_failed','cancelled')),
  delivery_method TEXT NOT NULL CHECK (delivery_method IN ('pickup','delivery')),
  dispatched_at TEXT,
  delivered_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(order_id,branch_id) REFERENCES orders(id,branch_id),
  UNIQUE(order_id,revision_no),
  UNIQUE(id,branch_id)
) STRICT;
CREATE INDEX fulfillments_branch_status ON fulfillments(branch_id,status,created_at);
CREATE UNIQUE INDEX one_open_fulfillment_per_order ON fulfillments(order_id)
  WHERE status IN ('pending','preparing','ready','dispatched','delivery_failed');

CREATE TABLE courier_assignments (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  fulfillment_id TEXT NOT NULL,
  courier_user_id TEXT NOT NULL REFERENCES users(id),
  assigned_by TEXT NOT NULL REFERENCES users(id),
  assigned_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT,
  FOREIGN KEY(fulfillment_id,branch_id) REFERENCES fulfillments(id,branch_id),
  UNIQUE(id,branch_id),
  CHECK (revoked_at IS NULL OR revoked_at>=assigned_at)
) STRICT;
CREATE UNIQUE INDEX one_active_courier_per_fulfillment
  ON courier_assignments(fulfillment_id) WHERE revoked_at IS NULL;
CREATE INDEX courier_assignments_user ON courier_assignments(branch_id,courier_user_id,revoked_at);

CREATE TABLE delivery_events (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  fulfillment_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  note TEXT,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  FOREIGN KEY(fulfillment_id,branch_id) REFERENCES fulfillments(id,branch_id)
) STRICT;
CREATE INDEX delivery_events_fulfillment_time ON delivery_events(fulfillment_id,occurred_at);

CREATE TABLE order_command_keys (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(branch_id,actor_user_id,operation,idempotency_key)
) STRICT;
CREATE INDEX order_command_keys_expiry ON order_command_keys(expires_at);

INSERT OR IGNORE INTO permissions(id,code,description,scope)
VALUES('perm-orders-create','orders.create','Create branch orders','branch');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='orders.create'
WHERE r.code IN ('owner','branch_manager','cashier');

CREATE TRIGGER customers_no_delete
BEFORE DELETE ON customers BEGIN
  SELECT RAISE(ABORT,'customers cannot be deleted');
END;
CREATE TRIGGER customer_addresses_no_delete
BEFORE DELETE ON customer_addresses BEGIN
  SELECT RAISE(ABORT,'customer addresses cannot be deleted');
END;
CREATE TRIGGER orders_no_delete
BEFORE DELETE ON orders BEGIN
  SELECT RAISE(ABORT,'orders cannot be deleted');
END;
CREATE TRIGGER orders_identity_immutable
BEFORE UPDATE OF id,branch_id,order_number,channel,external_reference,customer_id,delivery_method,
  currency_code,contact_name,contact_phone,delivery_address,delivery_notes,version_no,submitted_at,created_by,created_at
ON orders BEGIN
  SELECT RAISE(ABORT,'order identity and submitted snapshots are immutable');
END;
CREATE TRIGGER orders_status_transition_guard
BEFORE UPDATE OF status ON orders
WHEN NOT (
  (OLD.status='submitted' AND NEW.status IN ('under_review','cancelled')) OR
  (OLD.status='under_review' AND NEW.status IN ('accepted','rejected','cancelled')) OR
  (OLD.status='accepted' AND NEW.status IN ('preparing','cancelled','needs_revalidation')) OR
  (OLD.status='preparing' AND NEW.status IN ('ready','cancelled','needs_revalidation')) OR
  (OLD.status='ready' AND NEW.status IN ('dispatched','cancelled','needs_revalidation')) OR
  (OLD.status='dispatched' AND NEW.status IN ('delivered','delivery_failed','needs_revalidation')) OR
  (OLD.status='delivery_failed' AND NEW.status IN ('needs_revalidation','cancelled')) OR
  (OLD.status='needs_revalidation' AND NEW.status IN ('under_review','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT,'invalid order status transition');
END;
CREATE TRIGGER order_lines_no_insert_after_review
BEFORE INSERT ON order_lines
WHEN (SELECT status FROM orders WHERE id=NEW.order_id)<>'submitted'
BEGIN
  SELECT RAISE(ABORT,'order lines cannot be added after review starts');
END;
CREATE TRIGGER order_lines_no_update
BEFORE UPDATE ON order_lines BEGIN
  SELECT RAISE(ABORT,'order lines are immutable');
END;
CREATE TRIGGER order_lines_no_delete
BEFORE DELETE ON order_lines BEGIN
  SELECT RAISE(ABORT,'order lines cannot be deleted');
END;
CREATE TRIGGER order_events_no_update
BEFORE UPDATE ON order_events BEGIN
  SELECT RAISE(ABORT,'order events are immutable');
END;
CREATE TRIGGER order_events_no_delete
BEFORE DELETE ON order_events BEGIN
  SELECT RAISE(ABORT,'order events cannot be deleted');
END;
CREATE TRIGGER fulfillments_identity_immutable
BEFORE UPDATE OF id,branch_id,order_id,revision_no,delivery_method,created_by,created_at
ON fulfillments BEGIN
  SELECT RAISE(ABORT,'fulfillment identity is immutable');
END;
CREATE TRIGGER fulfillments_status_transition_guard
BEFORE UPDATE OF status ON fulfillments
WHEN NOT (
  (OLD.status='pending' AND NEW.status IN ('preparing','cancelled')) OR
  (OLD.status='preparing' AND NEW.status IN ('ready','cancelled')) OR
  (OLD.status='ready' AND NEW.status IN ('dispatched','cancelled')) OR
  (OLD.status='dispatched' AND NEW.status IN ('delivered','delivery_failed','cancelled')) OR
  (OLD.status='delivery_failed' AND NEW.status IN ('ready','cancelled'))
)
BEGIN
  SELECT RAISE(ABORT,'invalid fulfillment status transition');
END;
CREATE TRIGGER courier_assignments_identity_immutable
BEFORE UPDATE OF id,branch_id,fulfillment_id,courier_user_id,assigned_by,assigned_at
ON courier_assignments BEGIN
  SELECT RAISE(ABORT,'courier assignment identity is immutable');
END;
CREATE TRIGGER courier_assignments_revoke_once
BEFORE UPDATE OF revoked_at ON courier_assignments
WHEN OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at
BEGIN
  SELECT RAISE(ABORT,'courier assignment can only be revoked once');
END;
CREATE TRIGGER delivery_events_no_update
BEFORE UPDATE ON delivery_events BEGIN
  SELECT RAISE(ABORT,'delivery events are immutable');
END;
CREATE TRIGGER delivery_events_no_delete
BEFORE DELETE ON delivery_events BEGIN
  SELECT RAISE(ABORT,'delivery events cannot be deleted');
END;
