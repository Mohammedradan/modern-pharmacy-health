-- M6 sales and POS documents. Financial settlement remains a later milestone.

-- M6 read permission is separate from draft creation and posting.
INSERT INTO permissions(id,code,description,scope)
VALUES('sales.sale.read','sales.sale.read','Read branch sales and POS documents','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;
UPDATE permissions SET description='Post operational sale documents and stock issues; financial settlement is separate' WHERE code='sales.sale.post';
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='sales.sale.read'
WHERE r.code IN ('owner','branch_manager','cashier','accountant');


CREATE TABLE sales (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  sale_number TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('pos','order')),
  source_order_id TEXT,
  reservation_id TEXT,
  customer_id TEXT,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  currency_minor_scale INTEGER NOT NULL CHECK (currency_minor_scale BETWEEN 0 AND 6),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_minor>=0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor>=0),
  tax_minor INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor>=0),
  total_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_minor>=0),
  created_by TEXT NOT NULL REFERENCES users(id),
  posted_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  posted_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,sale_number),
  FOREIGN KEY(source_order_id,branch_id) REFERENCES orders(id,branch_id),
  FOREIGN KEY(reservation_id,branch_id) REFERENCES stock_reservations(id,branch_id),
  FOREIGN KEY(customer_id,branch_id) REFERENCES customer_branch_access(customer_id,branch_id),
  CHECK ((source_type='pos' AND source_order_id IS NULL AND reservation_id IS NULL) OR
         (source_type='order' AND source_order_id IS NOT NULL AND reservation_id IS NOT NULL)),
  CHECK ((status='posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL) OR
         (status<>'posted' AND posted_by IS NULL AND posted_at IS NULL))
) STRICT;
CREATE UNIQUE INDEX one_sale_per_source_order ON sales(branch_id,source_order_id)
  WHERE source_order_id IS NOT NULL;

CREATE TRIGGER sales_currency_scale_matches_currency
BEFORE INSERT ON sales
WHEN NOT EXISTS (
  SELECT 1 FROM currencies c WHERE c.code=NEW.currency_code AND c.minor_unit_scale=NEW.currency_minor_scale
)
BEGIN
  SELECT RAISE(ABORT,'sale currency scale must match configured currency');
END;
CREATE INDEX sales_branch_status_time ON sales(branch_id,status,created_at);

CREATE TABLE sale_lines (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL,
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
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor>=0),
  line_subtotal_minor INTEGER NOT NULL CHECK (line_subtotal_minor>=0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor>=0),
  tax_minor INTEGER NOT NULL DEFAULT 0 CHECK (tax_minor>=0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor>=0),
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  price_source TEXT NOT NULL CHECK (price_source IN ('global','branch')),
  price_id TEXT NOT NULL,
  quoted_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(sale_id,branch_id) REFERENCES sales(id,branch_id),
  FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
  UNIQUE(sale_id,line_no),
  UNIQUE(id,branch_id),
  CHECK (line_total_minor=line_subtotal_minor-discount_minor+tax_minor),
  CHECK (discount_minor<=line_subtotal_minor)
) STRICT;
CREATE INDEX sale_lines_product ON sale_lines(branch_id,product_id,sale_id);

CREATE TRIGGER sale_lines_match_product_unit_version
BEFORE INSERT ON sale_lines
WHEN NOT EXISTS (
  SELECT 1 FROM product_units pu
  WHERE pu.id=NEW.product_unit_id AND pu.product_id=NEW.product_id
    AND pu.version_no=NEW.unit_version_no
    AND pu.to_base_numerator=NEW.conversion_numerator
    AND pu.to_base_denominator=NEW.conversion_denominator
)
BEGIN
  SELECT RAISE(ABORT,'sale line unit snapshot must match its product unit version');
END;
CREATE TRIGGER sale_lines_currency_matches_sale
BEFORE INSERT ON sale_lines
WHEN NOT EXISTS (
  SELECT 1 FROM sales s WHERE s.id=NEW.sale_id AND s.branch_id=NEW.branch_id AND s.currency_code=NEW.currency_code
)
BEGIN
  SELECT RAISE(ABORT,'sale line currency must match sale currency');
END;
CREATE TRIGGER sales_totals_match_lines
BEFORE UPDATE OF subtotal_minor,discount_minor,tax_minor,total_minor ON sales
WHEN NEW.subtotal_minor<>COALESCE((SELECT SUM(line_subtotal_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.discount_minor<>COALESCE((SELECT SUM(discount_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.tax_minor<>COALESCE((SELECT SUM(tax_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.total_minor<>COALESCE((SELECT SUM(line_total_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
BEGIN
  SELECT RAISE(ABORT,'sale header totals must match sale line totals');
END;

CREATE TABLE sale_events (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  event_json TEXT NOT NULL DEFAULT '{}',
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  FOREIGN KEY(sale_id,branch_id) REFERENCES sales(id,branch_id),
  UNIQUE(id,branch_id)
) STRICT;
CREATE INDEX sale_events_sale_time ON sale_events(sale_id,occurred_at);

CREATE TABLE sale_issues (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  sale_id TEXT NOT NULL,
  stock_movement_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted')),
  posted_by TEXT NOT NULL REFERENCES users(id),
  posted_at TEXT NOT NULL,
  UNIQUE(sale_id),
  UNIQUE(stock_movement_id),
  UNIQUE(id,branch_id),
  FOREIGN KEY(sale_id,branch_id) REFERENCES sales(id,branch_id),
  FOREIGN KEY(stock_movement_id,branch_id) REFERENCES stock_movements(id,branch_id)
) STRICT;
CREATE TABLE sale_issue_lines (
  id TEXT PRIMARY KEY,
  sale_issue_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  sale_line_id TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products(id),
  stock_movement_line_id TEXT NOT NULL UNIQUE REFERENCES stock_movement_lines(id),
  batch_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  quantity_base INTEGER NOT NULL CHECK (quantity_base>0),
  unit_cost_scaled INTEGER NOT NULL CHECK (unit_cost_scaled>=0),
  line_value_scaled INTEGER NOT NULL CHECK (line_value_scaled>=0),
  created_at TEXT NOT NULL,
  FOREIGN KEY(sale_issue_id,branch_id) REFERENCES sale_issues(id,branch_id),
  FOREIGN KEY(sale_line_id,branch_id) REFERENCES sale_lines(id,branch_id),
  FOREIGN KEY(location_id,branch_id) REFERENCES stock_locations(id,branch_id),
  FOREIGN KEY(batch_id,branch_id,product_id) REFERENCES batches(id,branch_id,product_id),
  UNIQUE(sale_issue_id,sale_line_id,batch_id,location_id)
) STRICT;
CREATE INDEX sale_issue_lines_batch ON sale_issue_lines(branch_id,batch_id,location_id);

CREATE TRIGGER sale_issue_lines_match_posted_movement
BEFORE INSERT ON sale_issue_lines
WHEN NOT EXISTS (
  SELECT 1 FROM sale_issues si
  JOIN stock_movements sm ON sm.id=si.stock_movement_id AND sm.branch_id=si.branch_id
  JOIN stock_movement_lines ml ON ml.id=NEW.stock_movement_line_id
  JOIN sale_lines sl ON sl.id=NEW.sale_line_id AND sl.branch_id=NEW.branch_id
  WHERE si.id=NEW.sale_issue_id AND si.branch_id=NEW.branch_id AND sm.status='posted'
    AND sm.movement_type='issue' AND sm.source_type='sale' AND sm.source_id=si.sale_id
    AND ml.branch_id=NEW.branch_id AND ml.movement_id=si.stock_movement_id
    AND ml.product_id=NEW.product_id AND ml.batch_id=NEW.batch_id
    AND ml.from_location_id=NEW.location_id AND ml.to_location_id IS NULL
    AND ml.quantity_base=NEW.quantity_base
    AND ml.unit_cost_scaled=NEW.unit_cost_scaled AND ml.line_value_scaled=NEW.line_value_scaled
    AND sl.product_id=NEW.product_id
)
BEGIN
  SELECT RAISE(ABORT,'sale issue line must match its posted movement and sale line');
END;

CREATE TRIGGER sales_post_requires_complete_issue
BEFORE UPDATE OF status ON sales
WHEN NEW.status='posted' AND (
  NOT EXISTS (SELECT 1 FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id) OR
  NOT EXISTS (
    SELECT 1 FROM sale_issues si JOIN stock_movements sm
      ON sm.id=si.stock_movement_id AND sm.branch_id=si.branch_id
    WHERE si.sale_id=NEW.id AND si.branch_id=NEW.branch_id AND si.status='posted'
      AND sm.status='posted' AND sm.movement_type='issue' AND sm.source_type='sale' AND sm.source_id=NEW.id
  ) OR
  EXISTS (
    SELECT 1 FROM sale_lines sl WHERE sl.sale_id=NEW.id AND sl.branch_id=NEW.branch_id
      AND sl.base_quantity<>COALESCE((
        SELECT SUM(sil.quantity_base) FROM sale_issue_lines sil
        JOIN sale_issues si ON si.id=sil.sale_issue_id AND si.branch_id=sil.branch_id
        WHERE si.sale_id=NEW.id AND si.branch_id=NEW.branch_id AND sil.sale_line_id=sl.id
      ),0)
  )
)
BEGIN
  SELECT RAISE(ABORT,'sale posting requires one complete matching stock issue');
END;

CREATE TRIGGER sales_status_transition_guard
BEFORE UPDATE OF status ON sales
WHEN NOT (OLD.status='draft' AND NEW.status IN ('posted','cancelled'))
BEGIN
  SELECT RAISE(ABORT,'invalid sale status transition');
END;
CREATE TRIGGER sales_posted_immutable
BEFORE UPDATE ON sales
WHEN OLD.status='posted'
BEGIN
  SELECT RAISE(ABORT,'posted sales are immutable');
END;
CREATE TRIGGER sales_no_delete_posted
BEFORE DELETE ON sales
WHEN OLD.status='posted'
BEGIN
  SELECT RAISE(ABORT,'posted sales cannot be deleted');
END;
CREATE TRIGGER sale_lines_insert_draft_only
BEFORE INSERT ON sale_lines
WHEN (SELECT status FROM sales WHERE id=NEW.sale_id AND branch_id=NEW.branch_id)<>'draft'
BEGIN
  SELECT RAISE(ABORT,'sale lines can only be added to draft sales');
END;
CREATE TRIGGER sale_lines_no_update
BEFORE UPDATE ON sale_lines BEGIN
  SELECT RAISE(ABORT,'sale lines are immutable; edit only by replacing a draft line through a controlled command');
END;
CREATE TRIGGER sale_lines_no_delete_posted
BEFORE DELETE ON sale_lines
WHEN (SELECT status FROM sales WHERE id=OLD.sale_id AND branch_id=OLD.branch_id)='posted'
BEGIN
  SELECT RAISE(ABORT,'posted sale lines are immutable');
END;
CREATE TRIGGER sale_events_no_update
BEFORE UPDATE ON sale_events BEGIN
  SELECT RAISE(ABORT,'sale events are immutable');
END;
CREATE TRIGGER sale_events_no_delete
BEFORE DELETE ON sale_events BEGIN
  SELECT RAISE(ABORT,'sale events are immutable');
END;
CREATE TRIGGER sale_issues_no_update
BEFORE UPDATE ON sale_issues BEGIN
  SELECT RAISE(ABORT,'sale issues are immutable');
END;
CREATE TRIGGER sale_issues_no_delete
BEFORE DELETE ON sale_issues BEGIN
  SELECT RAISE(ABORT,'sale issues are immutable');
END;
CREATE TRIGGER sale_issue_lines_no_update
BEFORE UPDATE ON sale_issue_lines BEGIN
  SELECT RAISE(ABORT,'sale issue lines are immutable');
END;
CREATE TRIGGER sale_issue_lines_no_delete
BEFORE DELETE ON sale_issue_lines BEGIN
  SELECT RAISE(ABORT,'sale issue lines are immutable');
END;
