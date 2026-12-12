-- M9.28: snapshot prescription requirements on catalog products and order lines.
ALTER TABLE products ADD COLUMN requires_prescription INTEGER NOT NULL DEFAULT 0
  CHECK(requires_prescription IN (0,1));
ALTER TABLE order_lines ADD COLUMN requires_prescription INTEGER NOT NULL DEFAULT 0
  CHECK(requires_prescription IN (0,1));
CREATE INDEX order_lines_prescription_required ON order_lines(order_id,requires_prescription);
