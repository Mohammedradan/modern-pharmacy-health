-- M13 / 0036: order approval policy, orders.approval_required (management
-- approval only, separate from prescription review), orders.approve permission,
-- and migration of any legacy submitted orders to under_review.
-- Additive and fully compatible with partner pharmacist migrations 0033-0035:
-- partner_profile_id, partner_routed_profile_id and partner_return_badge stay untouched.

ALTER TABLE orders ADD COLUMN approval_required INTEGER NOT NULL DEFAULT 1
  CHECK (approval_required IN (0,1));

CREATE TRIGGER orders_approval_required_immutable
BEFORE UPDATE OF approval_required ON orders
WHEN NEW.approval_required IS NOT OLD.approval_required
BEGIN
  SELECT RAISE(ABORT,'order approval requirement is immutable');
END;

CREATE TRIGGER orders_partner_requires_approval
BEFORE INSERT ON orders
WHEN NEW.partner_profile_id IS NOT NULL AND NEW.approval_required <> 1
BEGIN
  SELECT RAISE(ABORT,'partner wholesale orders always require management approval');
END;

-- Explicit management approval permission, intentionally NOT granted to pharmacist.
INSERT INTO permissions(id, code, description, scope) VALUES
  ('perm-orders-approve', 'orders.approve',
   'Approve or reject orders that require management approval', 'branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('owner','branch_manager') AND p.code='orders.approve';

-- Let pharmacists prepare and hand over orders after accepting prescription orders.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='pharmacist' AND p.code='fulfillment.dispatch';

-- Record append-only transition events before moving legacy submitted orders to under_review.
INSERT INTO order_events(id, order_id, branch_id, event_type, from_status, to_status, reason, event_json, actor_user_id, occurred_at)
SELECT lower(
    hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
  ),
  id, branch_id, 'under_review', 'submitted', 'under_review',
  'migration_0036_order_approval_policy', '{}', updated_by, updated_at
FROM orders
WHERE status = 'submitted';

UPDATE orders
SET status = 'under_review',
    reviewed_at = COALESCE(reviewed_at, updated_at, submitted_at)
WHERE status = 'submitted';

-- Allow atomic auto-acceptance (submitted -> accepted) inside order creation transactions.
DROP TRIGGER orders_status_transition_guard;
CREATE TRIGGER orders_status_transition_guard
BEFORE UPDATE OF status ON orders
WHEN NOT (
  (OLD.status='submitted' AND NEW.status IN ('under_review','accepted','cancelled')) OR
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
