-- M9.18 supplier returns and supplier credit notes.
INSERT INTO permissions(id,code,description,scope) VALUES
 ('purchasing.return.read','purchasing.return.read','Read supplier returns and credit notes','branch'),
 ('purchasing.return.post','purchasing.return.post','Post supplier returns and credit notes','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p
WHERE (r.code IN ('owner','branch_manager','accountant') AND p.code IN ('purchasing.return.read','purchasing.return.post'))
 OR (r.code='inventory_officer' AND p.code='purchasing.return.read');

CREATE TABLE supplier_returns (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_id TEXT NOT NULL,
 supplier_invoice_id TEXT NOT NULL,
 return_number TEXT NOT NULL,
 return_date TEXT NOT NULL,
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 currency_minor_scale INTEGER NOT NULL CHECK(currency_minor_scale BETWEEN 0 AND 6),
 total_minor INTEGER NOT NULL CHECK(total_minor>0),
 inventory_movement_id TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted')),
 reason TEXT NOT NULL,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 posted_by TEXT,
 posted_at TEXT,
 UNIQUE(id,branch_id),
 UNIQUE(branch_id,return_number),
 UNIQUE(inventory_movement_id),
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 FOREIGN KEY(supplier_invoice_id,branch_id) REFERENCES supplier_invoices(id,branch_id),
 FOREIGN KEY(inventory_movement_id,branch_id) REFERENCES stock_movements(id,branch_id),
 FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(branch_id,posted_by) REFERENCES branch_users(branch_id,user_id),
 CHECK((status='pending' AND posted_by IS NULL AND posted_at IS NULL) OR
       (status='posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL))
) STRICT;
CREATE INDEX supplier_returns_invoice ON supplier_returns(branch_id,supplier_invoice_id,return_date);

CREATE TABLE supplier_return_lines (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_return_id TEXT NOT NULL,
 goods_receipt_line_id TEXT NOT NULL,
 product_id TEXT NOT NULL,
 batch_id TEXT NOT NULL,
 location_id TEXT NOT NULL,
 quantity_base INTEGER NOT NULL CHECK(quantity_base>0),
 original_unit_cost_scaled INTEGER NOT NULL CHECK(original_unit_cost_scaled>=0),
 credit_minor INTEGER NOT NULL CHECK(credit_minor>=0),
 carrying_value_scaled INTEGER NOT NULL CHECK(carrying_value_scaled>=0),
 created_at TEXT NOT NULL,
 FOREIGN KEY(supplier_return_id,branch_id) REFERENCES supplier_returns(id,branch_id),
 FOREIGN KEY(goods_receipt_line_id) REFERENCES goods_receipt_lines(id),
 FOREIGN KEY(batch_id,branch_id,product_id) REFERENCES batches(id,branch_id,product_id),
 FOREIGN KEY(location_id,branch_id) REFERENCES stock_locations(id,branch_id),
 UNIQUE(supplier_return_id,goods_receipt_line_id)
) STRICT;
CREATE INDEX supplier_return_lines_receipt_line ON supplier_return_lines(goods_receipt_line_id);
ALTER TABLE stock_movement_lines ADD COLUMN supplier_return_line_id TEXT REFERENCES supplier_return_lines(id);

CREATE TABLE supplier_return_ledger_entries (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_id TEXT NOT NULL,
 supplier_return_id TEXT NOT NULL,
 entry_type TEXT NOT NULL CHECK(entry_type='return_debit'),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 actor_user_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 FOREIGN KEY(supplier_return_id,branch_id) REFERENCES supplier_returns(id,branch_id),
 FOREIGN KEY(branch_id,actor_user_id) REFERENCES branch_users(branch_id,user_id),
 UNIQUE(supplier_return_id,entry_type)
) STRICT;
CREATE INDEX supplier_return_ledger_supplier ON supplier_return_ledger_entries(branch_id,supplier_id,created_at);

CREATE TRIGGER supplier_returns_insert_pending_only BEFORE INSERT ON supplier_returns
WHEN NEW.status<>'pending'
BEGIN SELECT RAISE(ABORT,'supplier returns must be created pending'); END;
CREATE TRIGGER supplier_returns_post_guard BEFORE UPDATE OF status ON supplier_returns
WHEN NEW.status='posted' AND (
 OLD.status<>'pending' OR
 COALESCE((SELECT SUM(credit_minor) FROM supplier_return_lines WHERE supplier_return_id=NEW.id AND branch_id=NEW.branch_id),0)<>NEW.total_minor OR
 NEW.inventory_movement_id IS NULL
)
BEGIN SELECT RAISE(ABORT,'supplier return must have complete lines and inventory movement before posting'); END;
CREATE TRIGGER supplier_returns_pending_update_guard BEFORE UPDATE ON supplier_returns
WHEN OLD.status='pending' AND (
 NEW.id<>OLD.id OR NEW.branch_id<>OLD.branch_id OR NEW.supplier_id<>OLD.supplier_id OR
 NEW.supplier_invoice_id<>OLD.supplier_invoice_id OR NEW.return_number<>OLD.return_number OR
 NEW.return_date<>OLD.return_date OR NEW.currency_code<>OLD.currency_code OR
 NEW.currency_minor_scale<>OLD.currency_minor_scale OR NEW.total_minor<>OLD.total_minor OR
 NEW.reason<>OLD.reason OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at OR
 (NEW.inventory_movement_id IS NOT OLD.inventory_movement_id AND NOT EXISTS(
  SELECT 1 FROM stock_movements sm WHERE sm.id=NEW.inventory_movement_id AND sm.branch_id=NEW.branch_id
   AND sm.movement_type='return_out' AND sm.source_type='supplier_return' AND sm.source_id=NEW.id AND sm.status='draft'
 )) OR
 (NEW.status='pending' AND (NEW.posted_by IS NOT NULL OR NEW.posted_at IS NOT NULL)) OR
 (NEW.status='posted' AND (NEW.posted_by IS NULL OR NEW.posted_at IS NULL OR NEW.inventory_movement_id IS NULL))
)
BEGIN SELECT RAISE(ABORT,'supplier return identity and amounts are immutable'); END;
CREATE TRIGGER supplier_returns_no_update BEFORE UPDATE ON supplier_returns
WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted supplier returns are immutable'); END;
CREATE TRIGGER supplier_returns_no_delete BEFORE DELETE ON supplier_returns
BEGIN SELECT RAISE(ABORT,'supplier returns cannot be deleted'); END;
CREATE TRIGGER supplier_return_lines_pending_only BEFORE INSERT ON supplier_return_lines
WHEN (SELECT status FROM supplier_returns WHERE id=NEW.supplier_return_id AND branch_id=NEW.branch_id)<>'pending'
BEGIN SELECT RAISE(ABORT,'supplier return lines require a pending return'); END;
CREATE TRIGGER supplier_return_lines_match_receipt
BEFORE INSERT ON supplier_return_lines
WHEN NOT EXISTS(
 SELECT 1 FROM supplier_returns r
 JOIN supplier_invoices i ON i.id=r.supplier_invoice_id AND i.branch_id=r.branch_id
 JOIN goods_receipt_lines grl ON grl.id=NEW.goods_receipt_line_id AND grl.branch_id=NEW.branch_id AND grl.receipt_id=i.goods_receipt_id
 JOIN stock_locations sl ON sl.id=NEW.location_id AND sl.branch_id=NEW.branch_id AND sl.location_type='saleable'
 WHERE r.id=NEW.supplier_return_id AND r.branch_id=NEW.branch_id
 AND r.supplier_id=i.supplier_id AND grl.product_id=NEW.product_id
 AND grl.location_id=NEW.location_id AND grl.base_quantity>grl.rejected_quantity_base
 AND NEW.batch_id=(SELECT b.id FROM batches b WHERE b.receipt_line_id=grl.id AND b.branch_id=grl.branch_id)
 AND NEW.original_unit_cost_scaled=grl.unit_cost_scaled
)
BEGIN SELECT RAISE(ABORT,'supplier return line must match its invoice receipt batch and location'); END;
CREATE TRIGGER supplier_return_quantity_guard
BEFORE INSERT ON supplier_return_lines
WHEN COALESCE((SELECT SUM(l.quantity_base) FROM supplier_return_lines l
 JOIN supplier_returns r ON r.id=l.supplier_return_id AND r.branch_id=l.branch_id
 WHERE l.goods_receipt_line_id=NEW.goods_receipt_line_id AND r.status IN ('pending','posted')),0)+NEW.quantity_base>
 (SELECT base_quantity-rejected_quantity_base FROM goods_receipt_lines WHERE id=NEW.goods_receipt_line_id)
BEGIN SELECT RAISE(ABORT,'supplier return quantity exceeds accepted receipt quantity'); END;
CREATE TRIGGER supplier_return_lines_no_update BEFORE UPDATE ON supplier_return_lines
BEGIN SELECT RAISE(ABORT,'supplier return lines are immutable'); END;
CREATE TRIGGER supplier_return_lines_no_delete BEFORE DELETE ON supplier_return_lines
BEGIN SELECT RAISE(ABORT,'supplier return lines cannot be deleted'); END;
CREATE TRIGGER supplier_return_ledger_matches_return
BEFORE INSERT ON supplier_return_ledger_entries
WHEN NOT EXISTS(
 SELECT 1 FROM supplier_returns r WHERE r.id=NEW.supplier_return_id AND r.branch_id=NEW.branch_id
 AND r.supplier_id=NEW.supplier_id AND r.total_minor=NEW.amount_minor AND r.currency_code=NEW.currency_code
 AND r.status='posted'
)
BEGIN SELECT RAISE(ABORT,'supplier return ledger entry must match a posted return'); END;
CREATE TRIGGER supplier_return_ledger_no_update BEFORE UPDATE ON supplier_return_ledger_entries
BEGIN SELECT RAISE(ABORT,'supplier return ledger entries are immutable'); END;
CREATE TRIGGER supplier_return_ledger_no_delete BEFORE DELETE ON supplier_return_ledger_entries
BEGIN SELECT RAISE(ABORT,'supplier return ledger entries cannot be deleted'); END;

CREATE TRIGGER supplier_return_stock_movement_post_guard
BEFORE UPDATE OF status ON stock_movements
WHEN NEW.status='posted' AND NEW.movement_type='return_out' AND NEW.source_type='supplier_return'
AND NOT EXISTS(
 SELECT 1 FROM supplier_returns r
 WHERE r.id=NEW.source_id AND r.branch_id=NEW.branch_id AND r.status='pending'
 AND r.inventory_movement_id=NEW.id
 AND (SELECT COUNT(*) FROM stock_movement_lines ml WHERE ml.movement_id=NEW.id AND ml.branch_id=NEW.branch_id)=
     (SELECT COUNT(*) FROM supplier_return_lines rl WHERE rl.supplier_return_id=r.id AND rl.branch_id=r.branch_id)
 AND NOT EXISTS(
  SELECT 1 FROM supplier_return_lines rl
  WHERE rl.supplier_return_id=r.id AND rl.branch_id=r.branch_id
   AND NOT EXISTS(SELECT 1 FROM stock_movement_lines ml WHERE ml.movement_id=NEW.id AND ml.branch_id=NEW.branch_id
    AND ml.supplier_return_line_id=rl.id AND ml.product_id=rl.product_id AND ml.batch_id=rl.batch_id
    AND ml.from_location_id=rl.location_id AND ml.to_location_id IS NULL AND ml.quantity_base=rl.quantity_base)
 )
)
BEGIN SELECT RAISE(ABORT,'supplier return stock movement must exactly match its return lines'); END;

CREATE TRIGGER supplier_returns_post_movement_guard
BEFORE UPDATE OF status ON supplier_returns
WHEN NEW.status='posted' AND NOT EXISTS(
 SELECT 1 FROM stock_movements sm WHERE sm.id=NEW.inventory_movement_id AND sm.branch_id=NEW.branch_id
 AND sm.source_type='supplier_return' AND sm.source_id=NEW.id AND sm.movement_type='return_out' AND sm.status='posted'
)
BEGIN SELECT RAISE(ABORT,'supplier return requires its posted inventory movement'); END;

CREATE TRIGGER stock_movement_supplier_return_line_guard
BEFORE INSERT ON stock_movement_lines
WHEN NEW.supplier_return_line_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM supplier_return_lines rl
 JOIN supplier_returns r ON r.id=rl.supplier_return_id AND r.branch_id=rl.branch_id
 JOIN stock_movements sm ON sm.id=NEW.movement_id AND sm.branch_id=NEW.branch_id
 WHERE rl.id=NEW.supplier_return_line_id AND rl.branch_id=NEW.branch_id
 AND sm.source_type='supplier_return' AND sm.source_id=r.id AND sm.movement_type='return_out'
 AND r.inventory_movement_id=sm.id AND rl.product_id=NEW.product_id AND rl.batch_id=NEW.batch_id
 AND rl.location_id=NEW.from_location_id AND NEW.to_location_id IS NULL
 AND rl.quantity_base=NEW.quantity_base
)
BEGIN SELECT RAISE(ABORT,'stock movement line must match its supplier return line'); END;
