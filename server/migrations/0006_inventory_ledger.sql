-- M4 / 0006: branch-scoped inventory ledger, batches, receipts and reservation projections.
-- Inventory balances are rebuildable projections; posted movements are the source of truth.

CREATE TABLE stock_locations (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  location_type TEXT NOT NULL CHECK (location_type IN ('saleable','quarantine')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,code)
) STRICT;
CREATE INDEX stock_locations_branch_active ON stock_locations(branch_id,is_active,location_type);

CREATE TABLE goods_receipts (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  receipt_number TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('opening','supplier','transfer_in','return','other')),
  source_reference TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','voided')),
  received_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  posted_at TEXT,
  posted_by TEXT REFERENCES users(id),
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,receipt_number),
  CHECK ((status='posted' AND posted_at IS NOT NULL AND posted_by IS NOT NULL) OR
         (status<>'posted' AND posted_at IS NULL AND posted_by IS NULL))
) STRICT;
CREATE INDEX goods_receipts_branch_status ON goods_receipts(branch_id,status,received_at);

CREATE TABLE goods_receipt_lines (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id),
  product_unit_id TEXT NOT NULL,
  unit_version_no INTEGER NOT NULL CHECK (unit_version_no > 0),
  conversion_numerator INTEGER NOT NULL CHECK (conversion_numerator > 0),
  conversion_denominator INTEGER NOT NULL CHECK (conversion_denominator > 0),
  entered_quantity_numerator INTEGER NOT NULL CHECK (entered_quantity_numerator > 0),
  entered_quantity_denominator INTEGER NOT NULL CHECK (entered_quantity_denominator > 0),
  base_quantity INTEGER NOT NULL CHECK (base_quantity > 0),
  rejected_quantity_base INTEGER NOT NULL DEFAULT 0 CHECK (rejected_quantity_base >= 0),
  batch_number TEXT,
  expiry_date TEXT,
  manufactured_date TEXT,
  location_id TEXT NOT NULL,
  unit_cost_scaled INTEGER NOT NULL CHECK (unit_cost_scaled >= 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY(receipt_id,branch_id) REFERENCES goods_receipts(id,branch_id),
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  FOREIGN KEY(location_id,branch_id) REFERENCES stock_locations(id,branch_id),
  CHECK (rejected_quantity_base <= base_quantity),
  CHECK (expiry_date IS NULL OR length(expiry_date)=10),
  CHECK (manufactured_date IS NULL OR length(manufactured_date)=10)
) STRICT;
CREATE INDEX goods_receipt_lines_receipt ON goods_receipt_lines(receipt_id);
CREATE INDEX goods_receipt_lines_product ON goods_receipt_lines(branch_id,product_id);

CREATE TABLE batches (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  receipt_line_id TEXT NOT NULL UNIQUE REFERENCES goods_receipt_lines(id),
  batch_number TEXT,
  expiry_date TEXT,
  manufactured_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','quarantine','blocked','expired')),
  original_unit_cost_scaled INTEGER NOT NULL CHECK (original_unit_cost_scaled >= 0),
  received_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(id,branch_id,product_id),
  CHECK (expiry_date IS NULL OR length(expiry_date)=10),
  CHECK (manufactured_date IS NULL OR length(manufactured_date)=10)
) STRICT;
CREATE INDEX batches_fefo ON batches(branch_id,product_id,status,expiry_date,received_at);
CREATE INDEX batches_number ON batches(branch_id,product_id,batch_number);

CREATE TABLE stock_movements (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('receipt','transfer','adjustment_gain','adjustment_loss','issue','return_in','return_out','reversal')),
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  occurred_at TEXT NOT NULL,
  posted_at TEXT,
  posted_by TEXT REFERENCES users(id),
  reversal_of_id TEXT REFERENCES stock_movements(id),
  reason TEXT,
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,source_type,source_id,movement_type),
  CHECK (reversal_of_id IS NULL OR reversal_of_id<>id),
  CHECK ((status='posted' AND posted_at IS NOT NULL AND posted_by IS NOT NULL) OR
         (status='draft' AND posted_at IS NULL AND posted_by IS NULL))
) STRICT;
CREATE INDEX stock_movements_branch_time ON stock_movements(branch_id,occurred_at);
CREATE INDEX stock_movements_source ON stock_movements(source_type,source_id);
CREATE UNIQUE INDEX one_reversal_per_stock_movement ON stock_movements(reversal_of_id) WHERE reversal_of_id IS NOT NULL;

CREATE TABLE stock_movement_lines (
  id TEXT PRIMARY KEY,
  movement_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  from_location_id TEXT,
  to_location_id TEXT,
  quantity_base INTEGER NOT NULL CHECK (quantity_base > 0),
  unit_cost_scaled INTEGER NOT NULL CHECK (unit_cost_scaled >= 0),
  line_value_scaled INTEGER NOT NULL CHECK (line_value_scaled >= 0),
  receipt_line_id TEXT REFERENCES goods_receipt_lines(id),
  created_at TEXT NOT NULL,
  FOREIGN KEY(movement_id,branch_id) REFERENCES stock_movements(id,branch_id),
  FOREIGN KEY(batch_id,branch_id,product_id) REFERENCES batches(id,branch_id,product_id),
  FOREIGN KEY(from_location_id,branch_id) REFERENCES stock_locations(id,branch_id),
  FOREIGN KEY(to_location_id,branch_id) REFERENCES stock_locations(id,branch_id),
  CHECK ((from_location_id IS NOT NULL) OR (to_location_id IS NOT NULL)),
  CHECK (from_location_id IS NULL OR to_location_id IS NULL OR from_location_id <> to_location_id)
) STRICT;
CREATE INDEX stock_movement_lines_batch ON stock_movement_lines(branch_id,batch_id,created_at);
CREATE INDEX stock_movement_lines_product ON stock_movement_lines(branch_id,product_id,created_at);

CREATE TABLE inventory_balances (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  location_id TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id),
  batch_id TEXT NOT NULL,
  on_hand_base INTEGER NOT NULL DEFAULT 0 CHECK (on_hand_base >= 0),
  reserved_base INTEGER NOT NULL DEFAULT 0 CHECK (reserved_base >= 0 AND reserved_base <= on_hand_base),
  updated_at TEXT NOT NULL,
  last_movement_id TEXT REFERENCES stock_movements(id),
  PRIMARY KEY(branch_id,location_id,product_id,batch_id),
  FOREIGN KEY(location_id,branch_id) REFERENCES stock_locations(id,branch_id),
  FOREIGN KEY(batch_id,branch_id,product_id) REFERENCES batches(id,branch_id,product_id)
) STRICT;
CREATE INDEX inventory_balances_product ON inventory_balances(branch_id,product_id,location_id);
CREATE INDEX inventory_balances_available ON inventory_balances(branch_id,location_id,product_id,on_hand_base,reserved_base);

CREATE TABLE stock_reservations (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','expired','consumed')),
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  released_at TEXT,
  released_by TEXT REFERENCES users(id),
  UNIQUE(id,branch_id),
  CHECK ((status='active' AND released_at IS NULL) OR
         (status<>'active' AND released_at IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX one_active_reservation_per_source
  ON stock_reservations(branch_id,source_type,source_id) WHERE status='active';
CREATE INDEX stock_reservations_expiry ON stock_reservations(branch_id,status,expires_at);

CREATE TABLE stock_reservation_lines (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  quantity_base INTEGER NOT NULL CHECK (quantity_base > 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY(reservation_id,branch_id) REFERENCES stock_reservations(id,branch_id),
  FOREIGN KEY(location_id,branch_id) REFERENCES stock_locations(id,branch_id),
  FOREIGN KEY(batch_id,branch_id,product_id) REFERENCES batches(id,branch_id,product_id)
) STRICT;
CREATE INDEX stock_reservation_lines_reservation ON stock_reservation_lines(reservation_id);
CREATE INDEX stock_reservation_lines_batch ON stock_reservation_lines(branch_id,batch_id,location_id);

CREATE TRIGGER goods_receipts_posted_immutable
BEFORE UPDATE ON goods_receipts
WHEN OLD.status='posted'
BEGIN
  SELECT RAISE(ABORT,'posted goods receipts are immutable');
END;
CREATE TRIGGER goods_receipts_no_delete_posted
BEFORE DELETE ON goods_receipts
WHEN OLD.status='posted'
BEGIN
  SELECT RAISE(ABORT,'posted goods receipts cannot be deleted');
END;
CREATE TRIGGER goods_receipt_lines_no_update_after_post
BEFORE UPDATE ON goods_receipt_lines
WHEN (SELECT status FROM goods_receipts WHERE id=OLD.receipt_id)='posted'
BEGIN
  SELECT RAISE(ABORT,'posted goods receipt lines are immutable');
END;
CREATE TRIGGER goods_receipt_lines_no_delete_after_post
BEFORE DELETE ON goods_receipt_lines
WHEN (SELECT status FROM goods_receipts WHERE id=OLD.receipt_id)='posted'
BEGIN
  SELECT RAISE(ABORT,'posted goods receipt lines cannot be deleted');
END;
CREATE TRIGGER stock_movements_identity_immutable
BEFORE UPDATE OF id,branch_id,movement_type,source_type,source_id,occurred_at,reversal_of_id,reason
ON stock_movements BEGIN
  SELECT RAISE(ABORT,'stock movement identity is immutable');
END;
CREATE TRIGGER stock_movements_posted_immutable
BEFORE UPDATE ON stock_movements
WHEN OLD.status='posted'
BEGIN
  SELECT RAISE(ABORT,'posted stock movements are immutable');
END;
CREATE TRIGGER stock_movements_no_delete_posted
BEFORE DELETE ON stock_movements
WHEN OLD.status='posted'
BEGIN
  SELECT RAISE(ABORT,'posted stock movements cannot be deleted');
END;
CREATE TRIGGER stock_movement_lines_no_insert_after_post
BEFORE INSERT ON stock_movement_lines
WHEN (SELECT status FROM stock_movements WHERE id=NEW.movement_id)<>'draft'
BEGIN
  SELECT RAISE(ABORT,'lines can only be added to a draft stock movement');
END;
CREATE TRIGGER stock_movement_lines_no_update
BEFORE UPDATE ON stock_movement_lines BEGIN
  SELECT RAISE(ABORT,'posted stock movement lines are immutable');
END;
CREATE TRIGGER stock_movement_lines_no_delete
BEFORE DELETE ON stock_movement_lines BEGIN
  SELECT RAISE(ABORT,'posted stock movement lines cannot be deleted');
END;
CREATE TRIGGER stock_reservation_lines_no_update
BEFORE UPDATE ON stock_reservation_lines BEGIN
  SELECT RAISE(ABORT,'reservation allocations are immutable');
END;
CREATE TRIGGER stock_reservation_lines_no_delete
BEFORE DELETE ON stock_reservation_lines BEGIN
  SELECT RAISE(ABORT,'reservation allocations cannot be deleted');
END;


CREATE TRIGGER goods_receipt_lines_no_insert_after_post
BEFORE INSERT ON goods_receipt_lines
WHEN (SELECT status FROM goods_receipts WHERE id=NEW.receipt_id) <> 'draft'
BEGIN
  SELECT RAISE(ABORT,'posted goods receipt lines cannot be added');
END;
CREATE TRIGGER batches_identity_immutable
BEFORE UPDATE OF branch_id,product_id,receipt_line_id,batch_number,expiry_date,manufactured_date,
  original_unit_cost_scaled,received_at,created_at
ON batches
BEGIN
  SELECT RAISE(ABORT,'batch identity and acquisition data are immutable');
END;
CREATE TRIGGER stock_reservations_identity_immutable
BEFORE UPDATE OF branch_id,source_type,source_id,expires_at,created_by,created_at
ON stock_reservations
BEGIN
  SELECT RAISE(ABORT,'reservation identity and expiry are immutable');
END;
CREATE TRIGGER stock_reservation_lines_no_insert_after_release
BEFORE INSERT ON stock_reservation_lines
WHEN (SELECT status FROM stock_reservations WHERE id=NEW.reservation_id) <> 'active'
BEGIN
  SELECT RAISE(ABORT,'allocations can only be added to an active reservation');
END;


CREATE TRIGGER stock_movement_line_direction_guard
BEFORE INSERT ON stock_movement_lines
WHEN
  ((SELECT movement_type FROM stock_movements WHERE id=NEW.movement_id) IN ('receipt','adjustment_gain','return_in')
    AND (NEW.from_location_id IS NOT NULL OR NEW.to_location_id IS NULL))
  OR
  ((SELECT movement_type FROM stock_movements WHERE id=NEW.movement_id) IN ('adjustment_loss','issue','return_out')
    AND (NEW.from_location_id IS NULL OR NEW.to_location_id IS NOT NULL))
  OR
  ((SELECT movement_type FROM stock_movements WHERE id=NEW.movement_id)='transfer'
    AND (NEW.from_location_id IS NULL OR NEW.to_location_id IS NULL))
BEGIN
  SELECT RAISE(ABORT,'stock movement line direction does not match movement type');
END;
CREATE TRIGGER stock_movement_receipt_line_guard
BEFORE INSERT ON stock_movement_lines
WHEN
  ((SELECT movement_type FROM stock_movements WHERE id=NEW.movement_id)='receipt'
    AND (NEW.receipt_line_id IS NULL
      OR (SELECT source_id FROM stock_movements WHERE id=NEW.movement_id) <>
         (SELECT receipt_id FROM goods_receipt_lines WHERE id=NEW.receipt_line_id)
      OR (SELECT product_id FROM goods_receipt_lines WHERE id=NEW.receipt_line_id)<>NEW.product_id
      OR (SELECT receipt_line_id FROM batches WHERE id=NEW.batch_id)<>NEW.receipt_line_id))
  OR
  ((SELECT movement_type FROM stock_movements WHERE id=NEW.movement_id)<>'receipt'
    AND NEW.receipt_line_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT,'stock movement receipt line reference is inconsistent');
END;
