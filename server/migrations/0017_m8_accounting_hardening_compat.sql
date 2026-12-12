-- M8 accounting hardening compatibility layer for the M9 schema.
ALTER TABLE accounting_periods ADD COLUMN reopen_reason TEXT;
-- This migration is additive: it preserves the M9 WAC event ledger and supplier-return extensions.

CREATE TABLE account_versions (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  version_no INTEGER NOT NULL CHECK(version_no>0),
  account_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_type TEXT NOT NULL,
  normal_balance TEXT NOT NULL,
  control_key TEXT,
  parent_id TEXT,
  is_active INTEGER NOT NULL CHECK(is_active IN (0,1)),
  changed_by TEXT,
  changed_at TEXT NOT NULL,
  change_reason TEXT NOT NULL,
  UNIQUE(account_id,version_no),
  FOREIGN KEY(account_id,branch_id) REFERENCES accounts(id,branch_id),
  FOREIGN KEY(parent_id,branch_id) REFERENCES accounts(id,branch_id),
  FOREIGN KEY(branch_id,changed_by) REFERENCES branch_users(branch_id,user_id)
) STRICT;
CREATE INDEX account_versions_history ON account_versions(branch_id,account_id,version_no DESC);

-- Preserve a baseline snapshot for every account already created by M8/M9.
INSERT INTO account_versions(id,branch_id,account_id,version_no,account_code,account_name,account_type,
  normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason)
SELECT lower(hex(randomblob(16))),branch_id,id,version_no,account_code,account_name,account_type,
  normal_balance,control_key,parent_id,is_active,NULL,created_at,'M8 compatibility baseline'
FROM accounts;

CREATE TRIGGER account_versions_insert_guard
BEFORE INSERT ON account_versions
WHEN NOT EXISTS(
  SELECT 1 FROM accounts a WHERE a.id=NEW.account_id AND a.branch_id=NEW.branch_id
    AND ((NEW.version_no=a.version_no AND NOT EXISTS(
      SELECT 1 FROM account_versions v WHERE v.account_id=a.id AND v.branch_id=a.branch_id))
      OR NEW.version_no=a.version_no+1)
)
BEGIN SELECT RAISE(ABORT,'account version must be the initial snapshot or the next sequential version'); END;

CREATE TRIGGER account_versions_no_update
BEFORE UPDATE ON account_versions
BEGIN SELECT RAISE(ABORT,'account versions are immutable'); END;
CREATE TRIGGER account_versions_no_delete
BEFORE DELETE ON account_versions
BEGIN SELECT RAISE(ABORT,'account versions cannot be deleted'); END;

CREATE TRIGGER accounts_update_requires_version
BEFORE UPDATE ON accounts
WHEN NEW.version_no<>OLD.version_no+1 OR NOT EXISTS(
  SELECT 1 FROM account_versions v WHERE v.account_id=NEW.id AND v.branch_id=NEW.branch_id
    AND v.version_no=NEW.version_no AND v.account_code=NEW.account_code AND v.account_name=NEW.account_name
    AND v.account_type=NEW.account_type AND v.normal_balance=NEW.normal_balance
    AND v.control_key IS NEW.control_key AND v.parent_id IS NEW.parent_id AND v.is_active=NEW.is_active
)
BEGIN SELECT RAISE(ABORT,'account updates require a matching immutable version snapshot'); END;

CREATE TRIGGER accounts_system_identity_immutable
BEFORE UPDATE OF branch_id,account_code,account_type,normal_balance,control_key,parent_id,is_active,is_system ON accounts
WHEN OLD.is_system=1 AND (
  NEW.branch_id<>OLD.branch_id OR NEW.account_code<>OLD.account_code OR NEW.account_type<>OLD.account_type
  OR NEW.normal_balance<>OLD.normal_balance OR NEW.control_key IS NOT OLD.control_key
  OR NEW.parent_id IS NOT OLD.parent_id OR NEW.is_active<>OLD.is_active OR NEW.is_system<>OLD.is_system
)
BEGIN SELECT RAISE(ABORT,'system account identity and control mapping are immutable'); END;

CREATE TRIGGER accounts_no_delete
BEFORE DELETE ON accounts
BEGIN SELECT RAISE(ABORT,'chart accounts cannot be deleted'); END;

-- New branches are seeded by the existing M9 trigger. Capture their system-account
-- versions without affecting user-created accounts (which are versioned by the service).
CREATE TRIGGER accounts_seed_system_version
AFTER INSERT ON accounts
WHEN NEW.is_system=1
BEGIN
  INSERT INTO account_versions(id,branch_id,account_id,version_no,account_code,account_name,account_type,
    normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason)
  VALUES(lower(hex(randomblob(16))),NEW.branch_id,NEW.id,NEW.version_no,NEW.account_code,NEW.account_name,
    NEW.account_type,NEW.normal_balance,NEW.control_key,NEW.parent_id,NEW.is_active,NULL,NEW.created_at,
    'Initial system chart seed');
END;

-- The M9 schema originally used a single 2000-2099 catch-all period. Narrow it to
-- the current calendar year so later accounting periods can be created without overlap.
UPDATE accounting_periods
SET period_code=strftime('%Y','now')||'-OPENING',
    starts_on=date('now','start of year'),
    ends_on=date('now','start of year','+1 year','-1 day'),
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE period_code='OPENING-2000-2099' AND status='open';

CREATE TRIGGER accounting_periods_no_overlap_update
BEFORE UPDATE OF starts_on,ends_on ON accounting_periods
WHEN EXISTS(
  SELECT 1 FROM accounting_periods p WHERE p.branch_id=NEW.branch_id AND p.id<>NEW.id
    AND NEW.starts_on<=p.ends_on AND NEW.ends_on>=p.starts_on
)
BEGIN SELECT RAISE(ABORT,'accounting periods cannot overlap'); END;

-- Keep future branches on the same bounded opening-period policy as existing branches.
CREATE TRIGGER accounting_periods_bound_new_branch_opening
AFTER INSERT ON accounting_periods
WHEN NEW.period_code='OPENING-2000-2099'
BEGIN
  UPDATE accounting_periods
  SET period_code=strftime('%Y','now')||'-OPENING',
      starts_on=date('now','start of year'),
      ends_on=date('now','start of year','+1 year','-1 day'),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id=NEW.id AND branch_id=NEW.branch_id;
END;

-- M8's reconciliation reads immutable cost reversals. Add the branch-safe table
-- against the current M9 stock movement and sale issue line keys.
CREATE UNIQUE INDEX sale_issue_lines_id_branch ON sale_issue_lines(id,branch_id);
CREATE UNIQUE INDEX stock_movements_id_branch ON stock_movements(id,branch_id);

CREATE TABLE inventory_issue_cost_reversals (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  reversal_movement_id TEXT NOT NULL,
  sale_issue_line_id TEXT NOT NULL,
  quantity_base INTEGER NOT NULL CHECK(quantity_base>0),
  cogs_value_scaled INTEGER NOT NULL CHECK(cogs_value_scaled>=0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(reversal_movement_id,branch_id) REFERENCES stock_movements(id,branch_id),
  FOREIGN KEY(sale_issue_line_id,branch_id) REFERENCES sale_issue_lines(id,branch_id),
  FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
  UNIQUE(branch_id,reversal_movement_id,sale_issue_line_id)
) STRICT;
CREATE INDEX inventory_issue_cost_reversals_line ON inventory_issue_cost_reversals(branch_id,sale_issue_line_id);

CREATE TRIGGER inventory_issue_cost_reversals_amount_guard
BEFORE INSERT ON inventory_issue_cost_reversals
WHEN NOT EXISTS(
    SELECT 1 FROM inventory_issue_costs c
    WHERE c.branch_id=NEW.branch_id AND c.sale_issue_line_id=NEW.sale_issue_line_id
  )
  OR COALESCE((SELECT SUM(quantity_base) FROM inventory_issue_cost_reversals r
    WHERE r.branch_id=NEW.branch_id AND r.sale_issue_line_id=NEW.sale_issue_line_id),0)+NEW.quantity_base>
    (SELECT quantity_base FROM inventory_issue_costs c WHERE c.branch_id=NEW.branch_id AND c.sale_issue_line_id=NEW.sale_issue_line_id)
  OR COALESCE((SELECT SUM(cogs_value_scaled) FROM inventory_issue_cost_reversals r
    WHERE r.branch_id=NEW.branch_id AND r.sale_issue_line_id=NEW.sale_issue_line_id),0)+NEW.cogs_value_scaled>
    (SELECT cogs_value_scaled FROM inventory_issue_costs c WHERE c.branch_id=NEW.branch_id AND c.sale_issue_line_id=NEW.sale_issue_line_id)
BEGIN SELECT RAISE(ABORT,'sale issue cost reversal exceeds its original WAC snapshot'); END;

CREATE TRIGGER inventory_issue_cost_reversals_no_update
BEFORE UPDATE ON inventory_issue_cost_reversals
BEGIN SELECT RAISE(ABORT,'issue cost reversals are immutable'); END;
CREATE TRIGGER inventory_issue_cost_reversals_no_delete
BEFORE DELETE ON inventory_issue_cost_reversals
BEGIN SELECT RAISE(ABORT,'issue cost reversals cannot be deleted'); END;

-- Only the owner may rebuild the valuation projection; managers may reconcile/read it.
DELETE FROM role_permissions
WHERE permission_id=(SELECT id FROM permissions WHERE code='inventory.valuation.rebuild')
  AND role_id=(SELECT id FROM roles WHERE code='branch_manager');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='inventory.valuation.rebuild'
WHERE r.code='owner';
