-- Add a durable per-branch/product sequence to the immutable WAC event ledger.
-- SQLite rowid preserves the original insertion order when backfilling the existing M9 ledger.
ALTER TABLE inventory_cost_events ADD COLUMN event_no INTEGER;

DROP TRIGGER inventory_cost_events_no_update;

WITH numbered AS (
  SELECT id,ROW_NUMBER() OVER(PARTITION BY branch_id,product_id ORDER BY rowid) AS sequence_no
  FROM inventory_cost_events
)
UPDATE inventory_cost_events
SET event_no=(SELECT sequence_no FROM numbered WHERE numbered.id=inventory_cost_events.id);

CREATE UNIQUE INDEX inventory_cost_events_branch_product_sequence
ON inventory_cost_events(branch_id,product_id,event_no);

CREATE TRIGGER inventory_cost_events_no_explicit_sequence
BEFORE INSERT ON inventory_cost_events
WHEN NEW.event_no IS NOT NULL
BEGIN SELECT RAISE(ABORT,'WAC event sequence is assigned by the ledger'); END;

CREATE TRIGGER inventory_cost_events_assign_sequence
AFTER INSERT ON inventory_cost_events
WHEN NEW.event_no IS NULL
BEGIN
  UPDATE inventory_cost_events
  SET event_no=COALESCE((
    SELECT MAX(event_no) FROM inventory_cost_events
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id AND id<>NEW.id
  ),0)+1
  WHERE id=NEW.id;
END;

-- Permit only the one-time NULL -> next-sequence assignment performed by the trigger above.
-- All business fields remain immutable.
CREATE TRIGGER inventory_cost_events_no_update
BEFORE UPDATE ON inventory_cost_events
WHEN NOT (
  OLD.event_no IS NULL AND NEW.event_no IS NOT NULL
  AND NEW.event_no=COALESCE((
    SELECT MAX(event_no) FROM inventory_cost_events
    WHERE branch_id=OLD.branch_id AND product_id=OLD.product_id AND id<>OLD.id
  ),0)+1
  AND NEW.id IS OLD.id
  AND NEW.branch_id IS OLD.branch_id
  AND NEW.product_id IS OLD.product_id
  AND NEW.source_type IS OLD.source_type
  AND NEW.source_id IS OLD.source_id
  AND NEW.event_type IS OLD.event_type
  AND NEW.quantity_delta_base IS OLD.quantity_delta_base
  AND NEW.unit_cost_scaled IS OLD.unit_cost_scaled
  AND NEW.value_delta_scaled IS OLD.value_delta_scaled
  AND NEW.balance_quantity_after IS OLD.balance_quantity_after
  AND NEW.balance_value_after IS OLD.balance_value_after
  AND NEW.wac_after_scaled IS OLD.wac_after_scaled
  AND NEW.occurred_at IS OLD.occurred_at
  AND NEW.created_by IS OLD.created_by
)
BEGIN SELECT RAISE(ABORT,'inventory cost events are immutable'); END;
