-- M14 / 0037: one approved, versioned order plan plus a frozen plan version
-- per order.
--
-- The plan is a small, closed set of options (approval policy, partner routing
-- switch and the three time windows). Safety rules are NOT modelled here: the
-- prescription approval gate, partner wholesale approval, FEFO reservation and
-- the settled-sale requirement stay enforced in the service layer and are not
-- configurable. The plan never grants a permission or a role.
--
-- Additive only: no earlier table, trigger or grant is altered.

CREATE TABLE order_plan_versions (
  id TEXT PRIMARY KEY,
  -- NULL is the platform-wide plan. A branch row is reserved for a later
  -- per-branch override and is never written by the current UI.
  branch_id TEXT REFERENCES branches(id),
  version_no INTEGER NOT NULL CHECK(version_no>0),
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json) AND json_type(plan_json)='object'),
  summary TEXT NOT NULL CHECK(length(trim(summary)) BETWEEN 3 AND 300),
  -- NULL only for the seeded baseline row; every activation records its owner.
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT NOT NULL,
  diff_json TEXT CHECK(diff_json IS NULL OR json_valid(diff_json)),
  created_at TEXT NOT NULL,
  CHECK (approved_by IS NOT NULL OR version_no=1)
) STRICT;

-- COALESCE keeps the platform-wide scope unique despite NULL branch_id.
CREATE UNIQUE INDEX order_plan_versions_scoped
  ON order_plan_versions(COALESCE(branch_id,'platform'),version_no);
CREATE INDEX order_plan_versions_history
  ON order_plan_versions(created_at DESC,id);

CREATE TRIGGER order_plan_versions_no_update
BEFORE UPDATE ON order_plan_versions BEGIN
  SELECT RAISE(ABORT,'order plan versions are append-only');
END;
CREATE TRIGGER order_plan_versions_no_delete
BEFORE DELETE ON order_plan_versions BEGIN
  SELECT RAISE(ABORT,'order plan versions cannot be deleted');
END;

-- Baseline version 1 reproduces the behaviour of migrations 0036 and 0034 so an
-- upgrade changes no decision until an owner activates a new version.
INSERT INTO order_plan_versions
  (id,branch_id,version_no,plan_json,summary,approved_by,approved_at,diff_json,created_at)
VALUES(
  'order-plan-v1', NULL, 1,
  '{"orderApprovalPolicy":"manual_approval","partnerRoutingEnabled":true,"partnerResponseWindowHours":4,"exchangeWindowHours":24,"reservationTtlHours":24}',
  'الخطة الأساسية: موافقة الإدارة على كل الطلبات، وتوجيه الشركاء مفعّل بمهل 4 و24 ساعة، وحجز مخزون 24 ساعة.',
  NULL, '1970-01-01T00:00:00.000Z', NULL, '1970-01-01T00:00:00.000Z'
);

-- The version an order was created under never changes, so revisiting an open
-- order always shows the rules that actually decided it.
ALTER TABLE orders ADD COLUMN plan_version INTEGER NOT NULL DEFAULT 1
  CHECK (plan_version>0);

CREATE TRIGGER orders_plan_version_immutable
BEFORE UPDATE OF plan_version ON orders
WHEN NEW.plan_version IS NOT OLD.plan_version
BEGIN
  SELECT RAISE(ABORT,'order plan version is immutable');
END;

-- Approving/activating the plan is a platform-owner action, deliberately not
-- granted to branch_manager: the plan is one global document.
INSERT INTO permissions(id, code, description, scope) VALUES
  ('perm-orders-plan-manage', 'orders_plan.manage',
   'Approve and activate the platform order plan', 'global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='owner' AND p.code='orders_plan.manage';
