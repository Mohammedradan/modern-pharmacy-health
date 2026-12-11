-- M8 / 0010: double-entry journals, FX snapshots and moving weighted-average inventory costing.

INSERT INTO permissions(id,code,description,scope) VALUES
 ('accounting.account.read','accounting.account.read','Read chart of accounts','branch'),
 ('accounting.account.manage','accounting.account.manage','Manage chart of accounts','branch'),
 ('accounting.period.read','accounting.period.read','Read accounting periods','branch'),
 ('accounting.period.manage','accounting.period.manage','Manage accounting periods','branch'),
 ('accounting.period.close','accounting.period.close','Close accounting periods','branch'),
 ('accounting.period.reopen','accounting.period.reopen','Reopen accounting periods','branch'),
 ('accounting.journal.read','accounting.journal.read','Read posted journals','branch'),
 ('accounting.journal.post','accounting.journal.post','Post accounting journals','branch'),
 ('accounting.journal.reverse','accounting.journal.reverse','Reverse posted journals','branch'),
 ('accounting.reconcile','accounting.reconcile','Run financial and inventory valuation reconciliation','branch'),
 ('finance.payment.post','finance.payment.post','Post invoice balance payments','branch'),
 ('finance.fx.rate.read','finance.fx.rate.read','Read branch FX rates','branch'),
 ('finance.fx.rate.manage','finance.fx.rate.manage','Create branch FX rates','branch'),
 ('finance.fx.rate.approve','finance.fx.rate.approve','Approve branch FX rates','branch'),
 ('inventory.cost.read','inventory.cost.read','Read inventory WAC valuation','branch'),
 ('inventory.cost.reconcile','inventory.cost.reconcile','Reconcile inventory cost ledger','branch'),
 ('inventory.valuation.rebuild','inventory.valuation.rebuild','Rebuild inventory valuation projection','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN (
 'accounting.account.read','accounting.period.read','accounting.journal.read',
 'accounting.reconcile','inventory.cost.read','inventory.cost.reconcile','finance.fx.rate.read'
) WHERE r.code='accountant';
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN ('accounting.account.read','accounting.account.manage','accounting.period.read','accounting.period.manage','accounting.period.close','accounting.period.reopen','accounting.journal.read','accounting.journal.reverse','accounting.reconcile','finance.fx.rate.read','finance.fx.rate.manage','finance.fx.rate.approve','inventory.cost.read','inventory.cost.reconcile')
WHERE r.code='branch_manager';
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code IN ('accounting.account.read','accounting.account.manage','accounting.period.read','accounting.period.manage','accounting.period.close','accounting.period.reopen','accounting.journal.read','accounting.journal.post','accounting.journal.reverse','accounting.reconcile','finance.payment.post','finance.fx.rate.read','finance.fx.rate.manage','finance.fx.rate.approve','inventory.cost.read','inventory.cost.reconcile','inventory.valuation.rebuild')
WHERE r.code='owner';
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p ON p.code='finance.payment.post'
WHERE r.code IN ('owner','branch_manager','cashier');

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  account_code TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK(account_type IN ('asset','liability','equity','income','expense','contra_asset','contra_income','clearing')),
  normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
  control_key TEXT,
  parent_id TEXT,
  is_system INTEGER NOT NULL DEFAULT 0 CHECK(is_system IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  version_no INTEGER NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,account_code),
  UNIQUE(branch_id,control_key),
  FOREIGN KEY(parent_id,branch_id) REFERENCES accounts(id,branch_id)
) STRICT;
CREATE INDEX accounts_branch_type ON accounts(branch_id,account_type,is_active);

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


CREATE TABLE accounting_periods (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  period_code TEXT NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closing','closed')),
  closed_by TEXT,
  closed_at TEXT,
  reopened_by TEXT,
  reopened_at TEXT,
  close_reason TEXT,
  reopen_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,period_code),
  FOREIGN KEY(branch_id,closed_by) REFERENCES branch_users(branch_id,user_id),
  FOREIGN KEY(branch_id,reopened_by) REFERENCES branch_users(branch_id,user_id),
  CHECK(starts_on<=ends_on),
  CHECK((status='closed' AND closed_by IS NOT NULL AND closed_at IS NOT NULL) OR status<>'closed')
) STRICT;
CREATE INDEX accounting_periods_branch_dates ON accounting_periods(branch_id,starts_on,ends_on,status);

CREATE TABLE exchange_rates (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  from_currency TEXT NOT NULL REFERENCES currencies(code),
  to_currency TEXT NOT NULL REFERENCES currencies(code),
  rate_scaled INTEGER NOT NULL CHECK(rate_scaled>0),
  rate_scale INTEGER NOT NULL CHECK(rate_scale BETWEEN 0 AND 12),
  effective_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK(length(trim(source))>0),
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK(approval_status IN ('draft','approved','revoked')),
  created_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(id,branch_id),
  FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
  FOREIGN KEY(branch_id,approved_by) REFERENCES branch_users(branch_id,user_id),
  UNIQUE(branch_id,from_currency,to_currency,effective_at),
  CHECK(from_currency<>to_currency),
  CHECK((approval_status='approved' AND approved_by IS NOT NULL AND approved_at IS NOT NULL) OR approval_status<>'approved')
) STRICT;
CREATE INDEX exchange_rates_effective ON exchange_rates(branch_id,from_currency,to_currency,approval_status,effective_at DESC);

CREATE TABLE journal_entries (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  journal_number TEXT NOT NULL,
  posting_date TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  posting_kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','posted','reversed')),
  description TEXT NOT NULL,
  created_by TEXT NOT NULL,
  posted_by TEXT,
  created_at TEXT NOT NULL,
  posted_at TEXT,
  reversal_of_id TEXT,
  FOREIGN KEY(period_id,branch_id) REFERENCES accounting_periods(id,branch_id),
  FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
  FOREIGN KEY(branch_id,posted_by) REFERENCES branch_users(branch_id,user_id),
  FOREIGN KEY(reversal_of_id,branch_id) REFERENCES journal_entries(id,branch_id),
  UNIQUE(id,branch_id),
  UNIQUE(branch_id,journal_number),
  UNIQUE(branch_id,source_type,source_id,posting_kind),
  CHECK((status='posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL) OR
        (status<>'posted' AND posted_by IS NULL AND posted_at IS NULL))
) STRICT;
CREATE INDEX journal_entries_branch_date ON journal_entries(branch_id,posting_date,status);
CREATE INDEX journal_entries_source ON journal_entries(branch_id,source_type,source_id);

CREATE TABLE journal_lines (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  journal_entry_id TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK(line_no>0),
  account_id TEXT NOT NULL,
  transaction_currency TEXT NOT NULL REFERENCES currencies(code),
  transaction_amount_minor INTEGER NOT NULL CHECK(transaction_amount_minor>0),
  fx_rate_id TEXT,
  fx_rate_scaled INTEGER,
  fx_rate_scale INTEGER,
  debit_base_minor INTEGER NOT NULL DEFAULT 0 CHECK(debit_base_minor>=0),
  credit_base_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_base_minor>=0),
  memo TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(journal_entry_id,branch_id) REFERENCES journal_entries(id,branch_id),
  FOREIGN KEY(account_id,branch_id) REFERENCES accounts(id,branch_id),
  FOREIGN KEY(fx_rate_id,branch_id) REFERENCES exchange_rates(id,branch_id),
  UNIQUE(journal_entry_id,line_no),
  CHECK((debit_base_minor>0 AND credit_base_minor=0) OR (credit_base_minor>0 AND debit_base_minor=0)),
  CHECK((fx_rate_id IS NULL AND fx_rate_scaled IS NULL AND fx_rate_scale IS NULL) OR
        (fx_rate_id IS NOT NULL AND fx_rate_scaled>0 AND fx_rate_scale BETWEEN 0 AND 12))
) STRICT;
CREATE INDEX journal_lines_account ON journal_lines(branch_id,account_id,journal_entry_id);

CREATE TABLE journal_sources (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  journal_entry_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  posting_kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(journal_entry_id,branch_id) REFERENCES journal_entries(id,branch_id),
  UNIQUE(branch_id,source_type,source_id,posting_kind),
  UNIQUE(journal_entry_id)
) STRICT;

CREATE TABLE inventory_cost_balances (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity_base INTEGER NOT NULL DEFAULT 0 CHECK(quantity_base>=0),
  inventory_value_scaled INTEGER NOT NULL DEFAULT 0 CHECK(inventory_value_scaled>=0),
  wac_unit_cost_scaled INTEGER NOT NULL DEFAULT 0 CHECK(wac_unit_cost_scaled>=0),
  last_unit_cost_scaled INTEGER NOT NULL DEFAULT 0 CHECK(last_unit_cost_scaled>=0),
  updated_at TEXT NOT NULL,
  last_cost_event_id TEXT,
  PRIMARY KEY(branch_id,product_id)
) STRICT;

CREATE TABLE inventory_cost_events (
  id TEXT PRIMARY KEY,
  event_no INTEGER NOT NULL CHECK(event_no>0),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('opening_balance','receipt_in','issue_out','adjustment_in','adjustment_out','return_in','reversal')),
  quantity_delta_base INTEGER NOT NULL CHECK(quantity_delta_base<>0),
  unit_cost_scaled INTEGER NOT NULL CHECK(unit_cost_scaled>=0),
  value_delta_scaled INTEGER NOT NULL,
  balance_quantity_after INTEGER NOT NULL CHECK(balance_quantity_after>=0),
  balance_value_after INTEGER NOT NULL CHECK(balance_value_after>=0),
  wac_after_scaled INTEGER NOT NULL CHECK(wac_after_scaled>=0),
  occurred_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
  UNIQUE(branch_id,product_id,event_no),
  UNIQUE(branch_id,source_type,source_id,event_type)
) STRICT;
CREATE INDEX inventory_cost_events_product_time ON inventory_cost_events(branch_id,product_id,event_no);

CREATE UNIQUE INDEX sale_issue_lines_id_branch ON sale_issue_lines(id,branch_id);

CREATE TABLE inventory_issue_costs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  sale_issue_line_id TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity_base INTEGER NOT NULL CHECK(quantity_base>0),
  wac_unit_cost_scaled INTEGER NOT NULL CHECK(wac_unit_cost_scaled>=0),
  cogs_value_scaled INTEGER NOT NULL CHECK(cogs_value_scaled>=0),
  created_at TEXT NOT NULL,
  FOREIGN KEY(sale_issue_line_id,branch_id) REFERENCES sale_issue_lines(id,branch_id)
) STRICT;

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
WHEN
  COALESCE((SELECT SUM(quantity_base) FROM inventory_issue_cost_reversals r
    WHERE r.branch_id=NEW.branch_id AND r.sale_issue_line_id=NEW.sale_issue_line_id),0)+NEW.quantity_base>
    (SELECT quantity_base FROM inventory_issue_costs c WHERE c.branch_id=NEW.branch_id AND c.sale_issue_line_id=NEW.sale_issue_line_id)
  OR
  COALESCE((SELECT SUM(cogs_value_scaled) FROM inventory_issue_cost_reversals r
    WHERE r.branch_id=NEW.branch_id AND r.sale_issue_line_id=NEW.sale_issue_line_id),0)+NEW.cogs_value_scaled>
    (SELECT cogs_value_scaled FROM inventory_issue_costs c WHERE c.branch_id=NEW.branch_id AND c.sale_issue_line_id=NEW.sale_issue_line_id)
BEGIN SELECT RAISE(ABORT,'sale issue cost reversal exceeds its original WAC snapshot'); END;
CREATE TRIGGER inventory_issue_cost_reversals_no_update
BEFORE UPDATE ON inventory_issue_cost_reversals BEGIN SELECT RAISE(ABORT,'issue cost reversals are immutable'); END;
CREATE TRIGGER inventory_issue_cost_reversals_no_delete
BEFORE DELETE ON inventory_issue_cost_reversals BEGIN SELECT RAISE(ABORT,'issue cost reversals cannot be deleted'); END;

-- FX snapshots are attached to the immutable M7 business documents by M8.
ALTER TABLE invoices ADD COLUMN base_currency TEXT NOT NULL DEFAULT 'YER' REFERENCES currencies(code);
ALTER TABLE invoices ADD COLUMN invoice_fx_rate_id TEXT;
ALTER TABLE invoices ADD COLUMN invoice_fx_rate_scaled INTEGER;
ALTER TABLE invoices ADD COLUMN invoice_fx_rate_scale INTEGER;
ALTER TABLE invoices ADD COLUMN invoice_fx_effective_at TEXT;
ALTER TABLE invoices ADD COLUMN total_base_minor INTEGER;
ALTER TABLE payments ADD COLUMN payment_fx_rate_id TEXT;
ALTER TABLE payments ADD COLUMN payment_fx_rate_scaled INTEGER;
ALTER TABLE payments ADD COLUMN payment_fx_rate_scale INTEGER;
ALTER TABLE payments ADD COLUMN payment_fx_effective_at TEXT;
ALTER TABLE payments ADD COLUMN amount_base_minor INTEGER;
ALTER TABLE payment_allocations ADD COLUMN tender_equivalent_minor INTEGER;
ALTER TABLE payment_allocations ADD COLUMN base_cash_minor INTEGER;
ALTER TABLE payment_allocations ADD COLUMN base_receivable_minor INTEGER;
ALTER TABLE payment_allocations ADD COLUMN realized_fx_base_minor INTEGER;
ALTER TABLE payment_allocations ADD COLUMN invoice_fx_rate_id TEXT;
ALTER TABLE payment_allocations ADD COLUMN payment_fx_rate_id TEXT;

-- Default accounting period and a minimal system chart for every existing branch.
INSERT INTO accounting_periods(id,branch_id,period_code,starts_on,ends_on,status,created_at,updated_at)
SELECT lower(hex(randomblob(16))),id,strftime('%Y','now')||'-OPENING',date('now','start of year'),date('now','start of year','+1 year','-1 day'),'open',
       strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM branches;

INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,is_system,created_at,updated_at)
SELECT lower(hex(randomblob(16))),b.id,a.code,a.name,a.type,a.normal,a.control,1,
       strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM branches b CROSS JOIN (
  SELECT '1000' code,'الصندوق النقدي' name,'asset' type,'debit' normal,'cash_on_hand' control UNION ALL
  SELECT '1010','البنك والتحويلات','asset','debit','bank_clearing' UNION ALL
  SELECT '1100','ذمم العملاء','asset','debit','accounts_receivable' UNION ALL
  SELECT '1200','المخزون','asset','debit','inventory' UNION ALL
  SELECT '2000','بضاعة مستلمة غير مفوترة','liability','credit','grni' UNION ALL
  SELECT '2100','ضرائب مستحقة','liability','credit','tax_payable' UNION ALL
  SELECT '3000','رأس المال','equity','credit','owner_equity' UNION ALL
  SELECT '3100','أرباح مبقاة','equity','credit','retained_earnings' UNION ALL
  SELECT '4000','إيرادات المبيعات','income','credit','sales_revenue' UNION ALL
  SELECT '4050','خصومات المبيعات','contra_income','debit','sales_discounts' UNION ALL
  SELECT '5000','تكلفة البضاعة المباعة','expense','debit','cost_of_goods_sold' UNION ALL
  SELECT '5100','فروقات المخزون','expense','debit','inventory_variance' UNION ALL
    SELECT '5150','فروقات الصندوق','expense','debit','cash_over_short' UNION ALL
  SELECT '5200','أرباح فروقات العملة','income','credit','fx_gain' UNION ALL
  SELECT '5210','خسائر فروقات العملة','expense','debit','fx_loss' UNION ALL
  SELECT '6000','تسوية الأرصدة الافتتاحية','clearing','credit','opening_balance_clearing'
) a;

INSERT INTO account_versions(id,branch_id,account_id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason)
SELECT lower(hex(randomblob(16))),branch_id,id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,
  NULL,created_at,'Initial M8 system chart seed' FROM accounts WHERE is_system=1;

CREATE TRIGGER branches_seed_accounting_setup
AFTER INSERT ON branches
BEGIN
  INSERT INTO accounting_periods(id,branch_id,period_code,starts_on,ends_on,status,created_at,updated_at)
  VALUES(lower(hex(randomblob(16))),NEW.id,strftime('%Y','now')||'-OPENING',date('now','start of year'),date('now','start of year','+1 year','-1 day'),'open',NEW.created_at,NEW.created_at);
  INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,is_system,created_at,updated_at)
  SELECT lower(hex(randomblob(16))),NEW.id,a.code,a.name,a.type,a.normal,a.control,1,NEW.created_at,NEW.created_at
  FROM (
    SELECT '1000' code,'الصندوق النقدي' name,'asset' type,'debit' normal,'cash_on_hand' control UNION ALL
    SELECT '1010','البنك والتحويلات','asset','debit','bank_clearing' UNION ALL
    SELECT '1100','ذمم العملاء','asset','debit','accounts_receivable' UNION ALL
    SELECT '1200','المخزون','asset','debit','inventory' UNION ALL
    SELECT '2000','بضاعة مستلمة غير مفوترة','liability','credit','grni' UNION ALL
    SELECT '2100','ضرائب مستحقة','liability','credit','tax_payable' UNION ALL
    SELECT '3000','رأس المال','equity','credit','owner_equity' UNION ALL
    SELECT '3100','أرباح مبقاة','equity','credit','retained_earnings' UNION ALL
    SELECT '4000','إيرادات المبيعات','income','credit','sales_revenue' UNION ALL
    SELECT '4050','خصومات المبيعات','contra_income','debit','sales_discounts' UNION ALL
    SELECT '5000','تكلفة البضاعة المباعة','expense','debit','cost_of_goods_sold' UNION ALL
    SELECT '5100','فروقات المخزون','expense','debit','inventory_variance' UNION ALL
    SELECT '5150','فروقات الصندوق','expense','debit','cash_over_short' UNION ALL
    SELECT '5200','أرباح فروقات العملة','income','credit','fx_gain' UNION ALL
    SELECT '5210','خسائر فروقات العملة','expense','debit','fx_loss' UNION ALL
    SELECT '6000','تسوية الأرصدة الافتتاحية','clearing','credit','opening_balance_clearing'
  ) a;
  INSERT INTO account_versions(id,branch_id,account_id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason)
  SELECT lower(hex(randomblob(16))),branch_id,id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,
    NULL,created_at,'Initial M8 system chart seed' FROM accounts WHERE branch_id=NEW.id AND is_system=1;
END;

-- Seed one opening cost event per batch, aggregated across all saleable locations.
-- Cumulative snapshots are ordered by receipt timestamp and batch ID for deterministic replay.
WITH batch_costs AS (
  SELECT ib.branch_id,ib.product_id,b.id AS batch_id,b.original_unit_cost_scaled,
    gr.created_by,gr.received_at,SUM(ib.on_hand_base) AS quantity_base
  FROM inventory_balances ib
  JOIN batches b ON b.id=ib.batch_id AND b.branch_id=ib.branch_id AND b.product_id=ib.product_id
  JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id
  JOIN goods_receipt_lines grl ON grl.id=b.receipt_line_id
  JOIN goods_receipts gr ON gr.id=grl.receipt_id AND gr.branch_id=grl.branch_id
  WHERE ib.on_hand_base>0 AND sl.location_type='saleable' AND b.status='active'
  GROUP BY ib.branch_id,ib.product_id,b.id,b.original_unit_cost_scaled,gr.created_by,gr.received_at
), ordered_costs AS (
  SELECT *,ROW_NUMBER() OVER(PARTITION BY branch_id,product_id ORDER BY received_at,batch_id) AS event_no,
    quantity_base*original_unit_cost_scaled AS value_delta_scaled,
    SUM(quantity_base) OVER(PARTITION BY branch_id,product_id ORDER BY received_at,batch_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_quantity_after,
    SUM(quantity_base*original_unit_cost_scaled) OVER(PARTITION BY branch_id,product_id ORDER BY received_at,batch_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_value_after
  FROM batch_costs
)
INSERT INTO inventory_cost_events(id,event_no,branch_id,product_id,source_type,source_id,event_type,quantity_delta_base,
  unit_cost_scaled,value_delta_scaled,balance_quantity_after,balance_value_after,wac_after_scaled,occurred_at,created_by)
SELECT lower(hex(randomblob(16))),event_no,branch_id,product_id,'migration_opening',batch_id,'opening_balance',
  quantity_base,original_unit_cost_scaled,value_delta_scaled,balance_quantity_after,balance_value_after,
  CASE
    WHEN (2*(balance_value_after%balance_quantity_after))<balance_quantity_after THEN balance_value_after/balance_quantity_after
    WHEN (2*(balance_value_after%balance_quantity_after))>balance_quantity_after THEN balance_value_after/balance_quantity_after+1
    WHEN (balance_value_after/balance_quantity_after)%2=0 THEN balance_value_after/balance_quantity_after
    ELSE balance_value_after/balance_quantity_after+1
  END,
  received_at,created_by
FROM ordered_costs;

INSERT INTO inventory_cost_balances(branch_id,product_id,quantity_base,inventory_value_scaled,wac_unit_cost_scaled,last_unit_cost_scaled,updated_at,last_cost_event_id)
SELECT e.branch_id,e.product_id,SUM(e.quantity_delta_base),SUM(e.value_delta_scaled),
  CASE
    WHEN (2*(SUM(e.value_delta_scaled)%SUM(e.quantity_delta_base)))<SUM(e.quantity_delta_base) THEN SUM(e.value_delta_scaled)/SUM(e.quantity_delta_base)
    WHEN (2*(SUM(e.value_delta_scaled)%SUM(e.quantity_delta_base)))>SUM(e.quantity_delta_base) THEN SUM(e.value_delta_scaled)/SUM(e.quantity_delta_base)+1
    WHEN (SUM(e.value_delta_scaled)/SUM(e.quantity_delta_base))%2=0 THEN SUM(e.value_delta_scaled)/SUM(e.quantity_delta_base)
    ELSE SUM(e.value_delta_scaled)/SUM(e.quantity_delta_base)+1
  END,
  (SELECT latest.unit_cost_scaled FROM inventory_cost_events latest
    WHERE latest.branch_id=e.branch_id AND latest.product_id=e.product_id
    ORDER BY latest.occurred_at DESC,latest.source_id DESC LIMIT 1),
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  (SELECT latest.id FROM inventory_cost_events latest
    WHERE latest.branch_id=e.branch_id AND latest.product_id=e.product_id
    ORDER BY latest.occurred_at DESC,latest.source_id DESC LIMIT 1)
FROM inventory_cost_events e
GROUP BY e.branch_id,e.product_id;

CREATE TRIGGER accounting_periods_no_overlap_insert
BEFORE INSERT ON accounting_periods
WHEN EXISTS(SELECT 1 FROM accounting_periods p WHERE p.branch_id=NEW.branch_id
  AND NEW.starts_on<=p.ends_on AND NEW.ends_on>=p.starts_on)
BEGIN SELECT RAISE(ABORT,'accounting periods cannot overlap'); END;

CREATE TRIGGER accounting_periods_no_overlap_update
BEFORE UPDATE OF starts_on,ends_on ON accounting_periods
WHEN EXISTS(SELECT 1 FROM accounting_periods p WHERE p.branch_id=NEW.branch_id AND p.id<>NEW.id
  AND NEW.starts_on<=p.ends_on AND NEW.ends_on>=p.starts_on)
BEGIN SELECT RAISE(ABORT,'accounting periods cannot overlap'); END;
CREATE TRIGGER accounting_periods_close_guard
BEFORE UPDATE OF status ON accounting_periods
WHEN NEW.status='closed' AND (
  OLD.status<>'open' OR NEW.closed_by IS NULL OR NEW.closed_at IS NULL OR length(trim(COALESCE(NEW.close_reason,'')))=0
  OR EXISTS(SELECT 1 FROM journal_entries j WHERE j.period_id=NEW.id AND j.branch_id=NEW.branch_id AND j.status='draft')
)
BEGIN SELECT RAISE(ABORT,'period close requires an open period, reason and no draft journals'); END;
CREATE TRIGGER accounting_periods_reopen_guard
BEFORE UPDATE OF status ON accounting_periods
WHEN NEW.status='open' AND OLD.status='closed' AND
  (NEW.reopened_by IS NULL OR NEW.reopened_at IS NULL OR length(trim(COALESCE(NEW.reopen_reason,'')))=0)
BEGIN SELECT RAISE(ABORT,'period reopen requires an authorized actor, timestamp and reason'); END;
CREATE TRIGGER accounting_periods_status_transition
BEFORE UPDATE OF status ON accounting_periods
WHEN NOT ((OLD.status='open' AND NEW.status='closed') OR (OLD.status='closed' AND NEW.status='open'))
BEGIN SELECT RAISE(ABORT,'invalid accounting period status transition'); END;
CREATE TRIGGER accounting_periods_no_delete
BEFORE DELETE ON accounting_periods
BEGIN SELECT RAISE(ABORT,'accounting periods cannot be deleted'); END;

CREATE TRIGGER exchange_rates_immutable
BEFORE UPDATE ON exchange_rates
WHEN OLD.approval_status='approved'
BEGIN SELECT RAISE(ABORT,'approved exchange rates are immutable'); END;
CREATE TRIGGER exchange_rates_no_delete
BEFORE DELETE ON exchange_rates
BEGIN SELECT RAISE(ABORT,'exchange rates cannot be deleted'); END;

CREATE TRIGGER journal_entries_insert_draft
BEFORE INSERT ON journal_entries WHEN NEW.status<>'draft'
BEGIN SELECT RAISE(ABORT,'journals must be created as drafts'); END;
CREATE TRIGGER journal_entries_post_guard
BEFORE UPDATE OF status ON journal_entries
WHEN NEW.status='posted' AND (
  OLD.status<>'draft'
  OR NOT EXISTS(SELECT 1 FROM accounting_periods p WHERE p.id=NEW.period_id AND p.branch_id=NEW.branch_id
    AND p.status='open' AND NEW.posting_date BETWEEN p.starts_on AND p.ends_on)
  OR (SELECT COUNT(*) FROM journal_lines l WHERE l.journal_entry_id=NEW.id AND l.branch_id=NEW.branch_id)<2
  OR COALESCE((SELECT SUM(debit_base_minor-credit_base_minor) FROM journal_lines l
      WHERE l.journal_entry_id=NEW.id AND l.branch_id=NEW.branch_id),0)<>0
  OR NOT EXISTS(SELECT 1 FROM journal_sources js WHERE js.journal_entry_id=NEW.id AND js.branch_id=NEW.branch_id
      AND js.source_type=NEW.source_type AND js.source_id=NEW.source_id AND js.posting_kind=NEW.posting_kind)
)
BEGIN SELECT RAISE(ABORT,'journal must balance and post in an open period'); END;
CREATE TRIGGER journal_entries_posted_immutable
BEFORE UPDATE ON journal_entries WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted journals are immutable'); END;
CREATE TRIGGER journal_entries_no_delete
BEFORE DELETE ON journal_entries BEGIN SELECT RAISE(ABORT,'journals cannot be deleted'); END;

CREATE TRIGGER journal_lines_draft_only
BEFORE INSERT ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id AND branch_id=NEW.branch_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'journal lines can only be added to draft journals'); END;
CREATE TRIGGER journal_lines_no_update
BEFORE UPDATE ON journal_lines BEGIN SELECT RAISE(ABORT,'journal lines are immutable'); END;
CREATE TRIGGER journal_lines_no_delete
BEFORE DELETE ON journal_lines BEGIN SELECT RAISE(ABORT,'journal lines are immutable'); END;

CREATE TRIGGER accounts_system_identity_immutable
BEFORE UPDATE OF branch_id,account_code,account_type,normal_balance,control_key,parent_id,is_active,is_system ON accounts
WHEN OLD.is_system=1 AND (
  NEW.branch_id<>OLD.branch_id OR NEW.account_code<>OLD.account_code OR NEW.account_type<>OLD.account_type
  OR NEW.normal_balance<>OLD.normal_balance OR NEW.control_key IS NOT OLD.control_key OR NEW.parent_id IS NOT OLD.parent_id
  OR NEW.is_active<>OLD.is_active OR NEW.is_system<>OLD.is_system
)
BEGIN SELECT RAISE(ABORT,'system account identity and control mapping are immutable'); END;
CREATE TRIGGER accounts_update_requires_version
BEFORE UPDATE ON accounts
WHEN NEW.version_no<>OLD.version_no+1 OR NOT EXISTS(
  SELECT 1 FROM account_versions v WHERE v.account_id=NEW.id AND v.branch_id=NEW.branch_id AND v.version_no=NEW.version_no
    AND v.account_code=NEW.account_code AND v.account_name=NEW.account_name AND v.account_type=NEW.account_type
    AND v.normal_balance=NEW.normal_balance AND v.control_key IS NEW.control_key AND v.parent_id IS NEW.parent_id
    AND v.is_active=NEW.is_active
)
BEGIN SELECT RAISE(ABORT,'account updates require a matching immutable version snapshot'); END;
CREATE TRIGGER accounts_no_delete
BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT,'chart accounts cannot be deleted'); END;

CREATE TRIGGER account_versions_insert_guard
BEFORE INSERT ON account_versions
WHEN NOT EXISTS(SELECT 1 FROM accounts a WHERE a.id=NEW.account_id AND a.branch_id=NEW.branch_id
  AND ((NEW.version_no=a.version_no AND NOT EXISTS(SELECT 1 FROM account_versions v WHERE v.account_id=a.id AND v.branch_id=a.branch_id))
    OR NEW.version_no=a.version_no+1))
BEGIN SELECT RAISE(ABORT,'account version must be the initial snapshot or the next sequential version'); END;
CREATE TRIGGER account_versions_no_update
BEFORE UPDATE ON account_versions BEGIN SELECT RAISE(ABORT,'account versions are immutable'); END;
CREATE TRIGGER account_versions_no_delete
BEFORE DELETE ON account_versions BEGIN SELECT RAISE(ABORT,'account versions cannot be deleted'); END;
CREATE TRIGGER accounts_system_no_delete
BEFORE DELETE ON accounts WHEN OLD.is_system=1
BEGIN SELECT RAISE(ABORT,'system accounts cannot be deleted'); END;
CREATE TRIGGER journal_source_matches_header
BEFORE INSERT ON journal_sources
WHEN NOT EXISTS(SELECT 1 FROM journal_entries je WHERE je.id=NEW.journal_entry_id AND je.branch_id=NEW.branch_id
  AND je.source_type=NEW.source_type AND je.source_id=NEW.source_id AND je.posting_kind=NEW.posting_kind
  AND je.status='draft')
BEGIN SELECT RAISE(ABORT,'journal source must match a draft journal header'); END;

CREATE TRIGGER journal_sources_no_update
BEFORE UPDATE ON journal_sources BEGIN SELECT RAISE(ABORT,'journal sources are immutable'); END;
CREATE TRIGGER journal_sources_no_delete
BEFORE DELETE ON journal_sources BEGIN SELECT RAISE(ABORT,'journal sources are immutable'); END;
-- Convert any pre-M8 saleable stock valuation into one balanced opening journal per branch.
-- WAC is stored at six decimals; GL opening value is rounded half-even to base minor units.
WITH branch_values AS (
  SELECT branch_id,SUM(inventory_value_scaled) AS value_scaled
  FROM inventory_cost_balances GROUP BY branch_id
), base_scale AS (
  SELECT code,minor_unit_scale,
    CASE minor_unit_scale WHEN 0 THEN 1000000 WHEN 1 THEN 100000 WHEN 2 THEN 10000
      WHEN 3 THEN 1000 WHEN 4 THEN 100 WHEN 5 THEN 10 ELSE 1 END AS divisor
  FROM currencies WHERE is_base=1 AND is_active=1
), rounded AS (
  SELECT v.branch_id,b.code,
    CASE
      WHEN (2*(v.value_scaled%b.divisor))<b.divisor THEN v.value_scaled/b.divisor
      WHEN (2*(v.value_scaled%b.divisor))>b.divisor THEN v.value_scaled/b.divisor+1
      WHEN (v.value_scaled/b.divisor)%2=0 THEN v.value_scaled/b.divisor
      ELSE v.value_scaled/b.divisor+1
    END AS amount_minor
  FROM branch_values v CROSS JOIN base_scale b
)
INSERT INTO journal_entries(id,branch_id,period_id,journal_number,posting_date,source_type,source_id,posting_kind,
  status,description,created_by,created_at)
SELECT lower(hex(randomblob(16))),r.branch_id,p.id,'JRN-OPEN-'||r.branch_id,date('now'),
  'migration_opening',r.branch_id,'inventory_opening','draft','M8 opening inventory valuation',
  (SELECT bu.user_id FROM branch_users bu WHERE bu.branch_id=r.branch_id ORDER BY bu.assigned_at,bu.user_id LIMIT 1),
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM rounded r JOIN accounting_periods p ON p.branch_id=r.branch_id AND p.period_code=strftime('%Y','now')||'-OPENING'
WHERE r.amount_minor>0;

INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,
  transaction_amount_minor,debit_base_minor,credit_base_minor,memo,created_at)
SELECT lower(hex(randomblob(16))),je.branch_id,je.id,1,a.id,c.code,je_amount.amount_minor,
  je_amount.amount_minor,0,'Opening inventory valuation',strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM journal_entries je
JOIN accounts a ON a.branch_id=je.branch_id AND a.control_key='inventory'
JOIN currencies c ON c.is_base=1
JOIN (
  SELECT v.branch_id,
    CASE
      WHEN (2*(v.value_scaled%b.divisor))<b.divisor THEN v.value_scaled/b.divisor
      WHEN (2*(v.value_scaled%b.divisor))>b.divisor THEN v.value_scaled/b.divisor+1
      WHEN (v.value_scaled/b.divisor)%2=0 THEN v.value_scaled/b.divisor
      ELSE v.value_scaled/b.divisor+1
    END AS amount_minor
  FROM (SELECT branch_id,SUM(inventory_value_scaled) AS value_scaled FROM inventory_cost_balances GROUP BY branch_id) v
  CROSS JOIN (SELECT CASE minor_unit_scale WHEN 0 THEN 1000000 WHEN 1 THEN 100000 WHEN 2 THEN 10000
    WHEN 3 THEN 1000 WHEN 4 THEN 100 WHEN 5 THEN 10 ELSE 1 END AS divisor FROM currencies WHERE is_base=1 AND is_active=1) b
) je_amount ON je_amount.branch_id=je.branch_id
WHERE je.source_type='migration_opening' AND je.posting_kind='inventory_opening';

INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,
  transaction_amount_minor,debit_base_minor,credit_base_minor,memo,created_at)
SELECT lower(hex(randomblob(16))),je.branch_id,je.id,2,a.id,c.code,je_amount.amount_minor,
  0,je_amount.amount_minor,'Opening balance clearing',strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM journal_entries je
JOIN accounts a ON a.branch_id=je.branch_id AND a.control_key='opening_balance_clearing'
JOIN currencies c ON c.is_base=1
JOIN (
  SELECT v.branch_id,
    CASE
      WHEN (2*(v.value_scaled%b.divisor))<b.divisor THEN v.value_scaled/b.divisor
      WHEN (2*(v.value_scaled%b.divisor))>b.divisor THEN v.value_scaled/b.divisor+1
      WHEN (v.value_scaled/b.divisor)%2=0 THEN v.value_scaled/b.divisor
      ELSE v.value_scaled/b.divisor+1
    END AS amount_minor
  FROM (SELECT branch_id,SUM(inventory_value_scaled) AS value_scaled FROM inventory_cost_balances GROUP BY branch_id) v
  CROSS JOIN (SELECT CASE minor_unit_scale WHEN 0 THEN 1000000 WHEN 1 THEN 100000 WHEN 2 THEN 10000
    WHEN 3 THEN 1000 WHEN 4 THEN 100 WHEN 5 THEN 10 ELSE 1 END AS divisor FROM currencies WHERE is_base=1 AND is_active=1) b
) je_amount ON je_amount.branch_id=je.branch_id
WHERE je.source_type='migration_opening' AND je.posting_kind='inventory_opening';

INSERT INTO journal_sources(id,branch_id,journal_entry_id,source_type,source_id,posting_kind,created_at)
SELECT lower(hex(randomblob(16))),branch_id,id,'migration_opening',source_id,posting_kind,
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM journal_entries WHERE source_type='migration_opening' AND posting_kind='inventory_opening';

UPDATE journal_entries SET status='posted',posted_by=created_by,posted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE source_type='migration_opening' AND posting_kind='inventory_opening';



CREATE TRIGGER inventory_cost_events_no_update
BEFORE UPDATE ON inventory_cost_events BEGIN SELECT RAISE(ABORT,'inventory cost events are immutable'); END;
CREATE TRIGGER inventory_cost_events_no_delete
BEFORE DELETE ON inventory_cost_events BEGIN SELECT RAISE(ABORT,'inventory cost events are immutable'); END;
CREATE TRIGGER inventory_issue_costs_no_update
BEFORE UPDATE ON inventory_issue_costs BEGIN SELECT RAISE(ABORT,'inventory issue costs are immutable'); END;
CREATE TRIGGER inventory_issue_costs_no_delete
BEFORE DELETE ON inventory_issue_costs BEGIN SELECT RAISE(ABORT,'inventory issue costs are immutable'); END;

CREATE TRIGGER inventory_cost_event_snapshot_guard
BEFORE INSERT ON inventory_cost_events
WHEN NEW.event_no<>COALESCE((SELECT MAX(event_no) FROM inventory_cost_events WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)+1
  OR NEW.balance_quantity_after<>COALESCE((SELECT quantity_base FROM inventory_cost_balances
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)+NEW.quantity_delta_base
  OR NEW.balance_value_after<>COALESCE((SELECT inventory_value_scaled FROM inventory_cost_balances
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)+NEW.value_delta_scaled
  OR NEW.balance_quantity_after<0 OR NEW.balance_value_after<0
  OR NEW.wac_after_scaled<>CASE
    WHEN NEW.balance_quantity_after=0 THEN 0
    WHEN NEW.event_type IN ('issue_out','adjustment_out') THEN COALESCE((SELECT wac_unit_cost_scaled
      FROM inventory_cost_balances WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)
    ELSE CASE
      WHEN (2*(NEW.balance_value_after%NEW.balance_quantity_after))<NEW.balance_quantity_after THEN NEW.balance_value_after/NEW.balance_quantity_after
      WHEN (2*(NEW.balance_value_after%NEW.balance_quantity_after))>NEW.balance_quantity_after THEN NEW.balance_value_after/NEW.balance_quantity_after+1
      WHEN (NEW.balance_value_after/NEW.balance_quantity_after)%2=0 THEN NEW.balance_value_after/NEW.balance_quantity_after
      ELSE NEW.balance_value_after/NEW.balance_quantity_after+1 END
  END
BEGIN SELECT RAISE(ABORT,'inventory cost event after-snapshot must continue the prior valuation balance'); END;

CREATE TRIGGER inventory_cost_balance_insert_matches_ledger
BEFORE INSERT ON inventory_cost_balances
WHEN NEW.quantity_base<>COALESCE((SELECT SUM(quantity_delta_base) FROM inventory_cost_events
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)
  OR NEW.inventory_value_scaled<>COALESCE((SELECT SUM(value_delta_scaled) FROM inventory_cost_events
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)
  
  OR NOT EXISTS(SELECT 1 FROM inventory_cost_events e WHERE e.id=NEW.last_cost_event_id
    AND e.branch_id=NEW.branch_id AND e.product_id=NEW.product_id AND e.unit_cost_scaled=NEW.last_unit_cost_scaled
    AND e.wac_after_scaled=NEW.wac_unit_cost_scaled)
BEGIN SELECT RAISE(ABORT,'inventory cost projection must match immutable cost events'); END;

CREATE TRIGGER inventory_cost_balance_update_matches_ledger
BEFORE UPDATE ON inventory_cost_balances
WHEN NEW.branch_id<>OLD.branch_id OR NEW.product_id<>OLD.product_id
  OR NEW.quantity_base<>COALESCE((SELECT SUM(quantity_delta_base) FROM inventory_cost_events
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)
  OR NEW.inventory_value_scaled<>COALESCE((SELECT SUM(value_delta_scaled) FROM inventory_cost_events
    WHERE branch_id=NEW.branch_id AND product_id=NEW.product_id),0)
  
  OR NOT EXISTS(SELECT 1 FROM inventory_cost_events e WHERE e.id=NEW.last_cost_event_id
    AND e.branch_id=NEW.branch_id AND e.product_id=NEW.product_id AND e.unit_cost_scaled=NEW.last_unit_cost_scaled
    AND e.wac_after_scaled=NEW.wac_unit_cost_scaled)
BEGIN SELECT RAISE(ABORT,'inventory cost projection must match immutable cost events'); END;
CREATE TRIGGER inventory_cost_balance_no_delete
BEFORE DELETE ON inventory_cost_balances
BEGIN SELECT RAISE(ABORT,'inventory cost projection cannot be deleted directly'); END;

CREATE TRIGGER inventory_cost_event_nonnegative
BEFORE INSERT ON inventory_cost_events
WHEN NEW.balance_quantity_after<0 OR NEW.balance_value_after<0 OR
  (NEW.event_type IN ('issue_out','adjustment_out') AND NEW.quantity_delta_base>=0) OR
  (NEW.event_type IN ('receipt_in','adjustment_in','return_in','opening_balance') AND NEW.quantity_delta_base<=0)
BEGIN SELECT RAISE(ABORT,'invalid inventory cost event direction or balance'); END;


-- M8 replaces M7's same-currency/draft-invoice allocation rule with issued-invoice settlement.
-- Cross-currency collection is permitted only after the FX snapshots and exact tender allocation
-- are validated by the new M8 triggers below.
DROP TRIGGER IF EXISTS payment_allocation_matches_currency;

-- M7 assumed tender currency equals invoice currency. M8 stores both amounts and
-- requires the tender-equivalent sum to match the immutable payment amount.
DROP TRIGGER IF EXISTS payment_allocation_amount_guard;
CREATE TRIGGER payment_allocation_amount_guard
BEFORE INSERT ON payment_allocations
WHEN NEW.tender_equivalent_minor IS NULL OR NEW.tender_equivalent_minor<=0
  OR COALESCE((SELECT SUM(tender_equivalent_minor) FROM payment_allocations WHERE payment_id=NEW.payment_id AND branch_id=NEW.branch_id),0)+NEW.tender_equivalent_minor>
    (SELECT amount_minor FROM payments WHERE id=NEW.payment_id AND branch_id=NEW.branch_id)
  OR COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE invoice_id=NEW.invoice_id AND branch_id=NEW.branch_id),0)+NEW.amount_minor>
    (SELECT total_minor FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'payment allocation exceeds tender or invoice amount'); END;

DROP TRIGGER IF EXISTS payment_post_requires_full_allocation;
CREATE TRIGGER payment_post_requires_full_allocation
BEFORE UPDATE OF status ON payments
WHEN NEW.status='posted' AND COALESCE((SELECT SUM(tender_equivalent_minor) FROM payment_allocations
  WHERE payment_id=NEW.id AND branch_id=NEW.branch_id),0)<>NEW.amount_minor
BEGIN SELECT RAISE(ABORT,'posted payment must be fully allocated in tender currency'); END;

CREATE TRIGGER invoice_fx_snapshot_guard
BEFORE UPDATE OF status ON invoices
WHEN NEW.status='issued' AND (
  NEW.total_base_minor IS NULL OR NEW.invoice_fx_rate_scaled IS NULL OR NEW.invoice_fx_rate_scale IS NULL
  OR (NEW.currency_code=(SELECT code FROM currencies WHERE is_base=1)
      AND (NEW.invoice_fx_rate_id IS NOT NULL OR NEW.invoice_fx_rate_scaled<>1 OR NEW.invoice_fx_rate_scale<>0 OR NEW.total_base_minor<>NEW.total_minor))
  OR (NEW.currency_code<>(SELECT code FROM currencies WHERE is_base=1)
      AND NOT EXISTS(SELECT 1 FROM exchange_rates r WHERE r.id=NEW.invoice_fx_rate_id AND r.branch_id=NEW.branch_id
        AND r.from_currency=NEW.currency_code AND r.to_currency=NEW.base_currency AND r.approval_status='approved'
        AND r.rate_scaled=NEW.invoice_fx_rate_scaled AND r.rate_scale=NEW.invoice_fx_rate_scale
        AND r.effective_at=NEW.invoice_fx_effective_at))
)
BEGIN SELECT RAISE(ABORT,'issued invoice requires a valid immutable base-currency FX snapshot'); END;

CREATE TRIGGER payment_fx_snapshot_guard
BEFORE UPDATE OF status ON payments
WHEN NEW.status='posted' AND (
  NEW.amount_base_minor IS NULL OR NEW.payment_fx_rate_scaled IS NULL OR NEW.payment_fx_rate_scale IS NULL
  OR (NEW.currency_code=(SELECT code FROM currencies WHERE is_base=1)
      AND (NEW.payment_fx_rate_id IS NOT NULL OR NEW.payment_fx_rate_scaled<>1 OR NEW.payment_fx_rate_scale<>0 OR NEW.amount_base_minor<>NEW.amount_minor))
  OR (NEW.currency_code<>(SELECT code FROM currencies WHERE is_base=1)
      AND NOT EXISTS(SELECT 1 FROM exchange_rates r WHERE r.id=NEW.payment_fx_rate_id AND r.branch_id=NEW.branch_id
        AND r.from_currency=NEW.currency_code AND r.to_currency=(SELECT code FROM currencies WHERE is_base=1)
        AND r.approval_status='approved' AND r.rate_scaled=NEW.payment_fx_rate_scaled
        AND r.rate_scale=NEW.payment_fx_rate_scale AND r.effective_at=NEW.payment_fx_effective_at))
)
BEGIN SELECT RAISE(ABORT,'posted payment requires a valid immutable base-currency FX snapshot'); END;

CREATE TRIGGER payment_allocation_fx_snapshot_guard
BEFORE INSERT ON payment_allocations
WHEN
  (SELECT currency_code FROM payments WHERE id=NEW.payment_id AND branch_id=NEW.branch_id)=
  (SELECT currency_code FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)
  AND (NEW.tender_equivalent_minor<>NEW.amount_minor OR NEW.realized_fx_base_minor IS NULL
    OR NEW.base_cash_minor IS NULL OR NEW.base_receivable_minor IS NULL)
  OR
  (SELECT currency_code FROM payments WHERE id=NEW.payment_id AND branch_id=NEW.branch_id)<>
  (SELECT currency_code FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)
  AND (NEW.realized_fx_base_minor IS NULL OR NEW.base_cash_minor IS NULL OR NEW.base_receivable_minor IS NULL)
BEGIN SELECT RAISE(ABORT,'payment allocation requires complete FX settlement snapshots'); END;

CREATE UNIQUE INDEX one_journal_reversal_per_entry
ON journal_entries(branch_id,reversal_of_id) WHERE reversal_of_id IS NOT NULL;


DROP TRIGGER IF EXISTS invoices_issued_immutable;
CREATE TRIGGER invoices_issued_immutable
BEFORE UPDATE ON invoices
WHEN OLD.status='issued' AND (
  NEW.status<>OLD.status OR NEW.id<>OLD.id OR NEW.branch_id<>OLD.branch_id OR NEW.invoice_number<>OLD.invoice_number
  OR NEW.sale_id<>OLD.sale_id OR NEW.customer_id IS NOT OLD.customer_id OR NEW.currency_code<>OLD.currency_code
  OR NEW.currency_minor_scale<>OLD.currency_minor_scale OR NEW.subtotal_minor<>OLD.subtotal_minor
  OR NEW.discount_minor<>OLD.discount_minor OR NEW.tax_minor<>OLD.tax_minor OR NEW.total_minor<>OLD.total_minor
  OR NEW.credit_override_id IS NOT OLD.credit_override_id OR NEW.issued_by IS NOT OLD.issued_by OR NEW.issued_at IS NOT OLD.issued_at
  OR NEW.base_currency<>OLD.base_currency OR NEW.invoice_fx_rate_id IS NOT OLD.invoice_fx_rate_id
  OR NEW.invoice_fx_rate_scaled IS NOT OLD.invoice_fx_rate_scaled OR NEW.invoice_fx_rate_scale IS NOT OLD.invoice_fx_rate_scale
  OR NEW.invoice_fx_effective_at IS NOT OLD.invoice_fx_effective_at OR NEW.total_base_minor IS NOT OLD.total_base_minor
  OR NEW.paid_minor<OLD.paid_minor OR NEW.credit_minor>OLD.credit_minor
)
BEGIN SELECT RAISE(ABORT,'issued invoice snapshots are immutable; only monotonic settlement fields may change'); END;

CREATE TRIGGER invoice_settlement_update_guard
BEFORE UPDATE OF paid_minor,credit_minor,settlement_status ON invoices
WHEN OLD.status='issued' AND (
  NEW.paid_minor+NEW.credit_minor<>NEW.total_minor
  OR NEW.paid_minor<>COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE invoice_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.settlement_status<>CASE WHEN NEW.credit_minor=0 THEN 'paid' ELSE 'credit' END
  OR (NEW.customer_id IS NOT NULL AND NEW.credit_minor>0 AND
    (COALESCE((
      SELECT SUM(CASE WHEN cle.entry_type='invoice_debit' THEN cle.amount_minor ELSE -cle.amount_minor END)
      FROM customer_ledger_entries cle
      LEFT JOIN payment_allocations pa ON pa.payment_id=cle.payment_id AND pa.branch_id=cle.branch_id
      WHERE cle.branch_id=NEW.branch_id
        AND cle.account_id=(SELECT ca.id FROM customer_accounts ca WHERE ca.branch_id=NEW.branch_id
          AND ca.customer_id=NEW.customer_id AND ca.currency_code=NEW.currency_code)
        AND (cle.invoice_id=NEW.id OR (cle.entry_type='payment_credit' AND pa.invoice_id=NEW.id))
    ),0)<>NEW.credit_minor))
)
BEGIN SELECT RAISE(ABORT,'invoice settlement must reconcile to allocations and customer ledger'); END;
