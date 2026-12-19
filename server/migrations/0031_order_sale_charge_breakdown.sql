-- Order checkout charges (tax + delivery fee) must reach the converted sale and
-- the issued invoice so the invoice total equals the customer-approved checkout
-- total. Sales gain a header-level delivery_fee_minor; order tax is distributed
-- across sale_lines.tax_minor by the conversion service. Invoices are rebuilt
-- because their total CHECK constraint is embedded in the table definition, and
-- SQLite rewrites child FOREIGN KEY clauses on RENAME, so the four invoice
-- child tables are staged, dropped and recreated with their original schema.

ALTER TABLE sales ADD COLUMN delivery_fee_minor INTEGER NOT NULL DEFAULT 0
  CHECK(delivery_fee_minor>=0);

DROP TRIGGER sales_totals_match_lines;
CREATE TRIGGER sales_totals_match_lines
BEFORE UPDATE OF subtotal_minor,discount_minor,tax_minor,delivery_fee_minor,total_minor ON sales
WHEN OLD.status='draft' AND (NEW.subtotal_minor<>COALESCE((SELECT SUM(line_subtotal_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.discount_minor<>COALESCE((SELECT SUM(discount_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.tax_minor<>COALESCE((SELECT SUM(tax_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.total_minor<>COALESCE((SELECT SUM(line_total_minor) FROM sale_lines WHERE sale_id=NEW.id AND branch_id=NEW.branch_id),0)+NEW.delivery_fee_minor)
BEGIN
  SELECT RAISE(ABORT,'sale header totals must match sale line totals');
END;

-- Rebuild invoices with delivery_fee_minor and a fee-aware total CHECK.
-- legacy_alter_table keeps trigger/view bodies pointing at "invoices" while
-- child FOREIGN KEY clauses follow the rename; the four child tables are then
-- staged, dropped and recreated against the new invoices table.
PRAGMA legacy_alter_table=ON;
ALTER TABLE invoices RENAME TO invoices_legacy;
CREATE TABLE invoices (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL REFERENCES branches(id), invoice_number TEXT NOT NULL,
 sale_id TEXT NOT NULL, customer_id TEXT, currency_code TEXT NOT NULL REFERENCES currencies(code),
 currency_minor_scale INTEGER NOT NULL CHECK(currency_minor_scale BETWEEN 0 AND 6),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','issued')),
 settlement_status TEXT NOT NULL DEFAULT 'unsettled' CHECK(settlement_status IN ('unsettled','paid','credit')),
 subtotal_minor INTEGER NOT NULL CHECK(subtotal_minor>=0), discount_minor INTEGER NOT NULL CHECK(discount_minor>=0),
 tax_minor INTEGER NOT NULL CHECK(tax_minor>=0), delivery_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK(delivery_fee_minor>=0),
 total_minor INTEGER NOT NULL CHECK(total_minor>=0),
 paid_minor INTEGER NOT NULL DEFAULT 0 CHECK(paid_minor>=0), credit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_minor>=0),
 credit_override_id TEXT, issued_by TEXT, issued_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 base_currency TEXT NOT NULL DEFAULT 'YER' REFERENCES currencies(code),
 invoice_fx_rate_id TEXT, invoice_fx_rate_scaled INTEGER, invoice_fx_rate_scale INTEGER,
 invoice_fx_effective_at TEXT, total_base_minor INTEGER,
 UNIQUE(id,branch_id), UNIQUE(branch_id,invoice_number), UNIQUE(sale_id),
 FOREIGN KEY(sale_id,branch_id) REFERENCES sales(id,branch_id),
 FOREIGN KEY(branch_id,issued_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(customer_id,branch_id) REFERENCES customer_branch_access(customer_id,branch_id),
 CHECK(total_minor=subtotal_minor-discount_minor+tax_minor+delivery_fee_minor), CHECK(paid_minor+credit_minor<=total_minor),
 CHECK((status='issued' AND issued_by IS NOT NULL AND issued_at IS NOT NULL AND paid_minor+credit_minor=total_minor) OR
       (status='draft' AND issued_by IS NULL AND issued_at IS NULL AND paid_minor=0 AND credit_minor=0)),
 CHECK((settlement_status='unsettled' AND status='draft') OR
       (status='issued' AND ((settlement_status='paid' AND paid_minor=total_minor AND credit_minor=0) OR
                            (settlement_status='credit' AND paid_minor+credit_minor=total_minor AND credit_minor>0))))
) STRICT;
INSERT INTO invoices(id,branch_id,invoice_number,sale_id,customer_id,currency_code,currency_minor_scale,status,
 settlement_status,subtotal_minor,discount_minor,tax_minor,total_minor,paid_minor,credit_minor,credit_override_id,
 issued_by,issued_at,created_at,updated_at,base_currency,invoice_fx_rate_id,invoice_fx_rate_scaled,invoice_fx_rate_scale,
 invoice_fx_effective_at,total_base_minor)
SELECT id,branch_id,invoice_number,sale_id,customer_id,currency_code,currency_minor_scale,status,
 settlement_status,subtotal_minor,discount_minor,tax_minor,total_minor,paid_minor,credit_minor,credit_override_id,
 issued_by,issued_at,created_at,updated_at,base_currency,invoice_fx_rate_id,invoice_fx_rate_scaled,invoice_fx_rate_scale,
 invoice_fx_effective_at,total_base_minor
FROM invoices_legacy;

-- Stage child data, drop the children (their FK clauses now target the legacy
-- table), then drop the legacy table; surviving trigger bodies still resolve
-- "invoices" to the new table because legacy_alter_table left them untouched.
CREATE TABLE _mph_bak_invoice_lines AS SELECT * FROM invoice_lines;
CREATE TABLE _mph_bak_payment_allocations AS SELECT * FROM payment_allocations;
CREATE TABLE _mph_bak_customer_ledger_entries AS SELECT * FROM customer_ledger_entries;
CREATE TABLE _mph_bak_credit_limit_overrides AS SELECT * FROM credit_limit_overrides;
DROP TABLE invoice_lines;
DROP TABLE payment_allocations;
DROP TABLE customer_ledger_entries;
DROP TABLE credit_limit_overrides;
DROP TABLE invoices_legacy;
PRAGMA legacy_alter_table=OFF;
CREATE INDEX invoices_branch_status_time ON invoices(branch_id,status,issued_at);

-- Recreate invoice_lines with its original schema, restore rows, then guards.
CREATE TABLE invoice_lines (
 id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, branch_id TEXT NOT NULL, sale_line_id TEXT NOT NULL,
 line_no INTEGER NOT NULL CHECK(line_no>0), product_id TEXT NOT NULL REFERENCES products(id),
 product_unit_id TEXT NOT NULL, unit_version_no INTEGER NOT NULL,
 conversion_numerator INTEGER NOT NULL CHECK(conversion_numerator>0), conversion_denominator INTEGER NOT NULL CHECK(conversion_denominator>0),
 entered_quantity_numerator INTEGER NOT NULL CHECK(entered_quantity_numerator>0),
 entered_quantity_denominator INTEGER NOT NULL CHECK(entered_quantity_denominator>0),
 base_quantity INTEGER NOT NULL CHECK(base_quantity>0), sku_snapshot TEXT NOT NULL, product_name_snapshot TEXT NOT NULL,
 unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor>=0), line_subtotal_minor INTEGER NOT NULL CHECK(line_subtotal_minor>=0),
 discount_minor INTEGER NOT NULL CHECK(discount_minor>=0), tax_minor INTEGER NOT NULL CHECK(tax_minor>=0),
 line_total_minor INTEGER NOT NULL CHECK(line_total_minor>=0), currency_code TEXT NOT NULL REFERENCES currencies(code), created_at TEXT NOT NULL,
 FOREIGN KEY(invoice_id,branch_id) REFERENCES invoices(id,branch_id),
 FOREIGN KEY(sale_line_id,branch_id) REFERENCES sale_lines(id,branch_id),
 FOREIGN KEY(product_unit_id,product_id) REFERENCES product_units(id,product_id),
 UNIQUE(invoice_id,line_no), UNIQUE(sale_line_id),
 CHECK(line_total_minor=line_subtotal_minor-discount_minor+tax_minor), CHECK(discount_minor<=line_subtotal_minor)
) STRICT;
INSERT INTO invoice_lines(id,invoice_id,branch_id,sale_line_id,line_no,product_id,product_unit_id,unit_version_no,
 conversion_numerator,conversion_denominator,entered_quantity_numerator,entered_quantity_denominator,base_quantity,
 sku_snapshot,product_name_snapshot,unit_price_minor,line_subtotal_minor,discount_minor,tax_minor,line_total_minor,
 currency_code,created_at)
SELECT id,invoice_id,branch_id,sale_line_id,line_no,product_id,product_unit_id,unit_version_no,
 conversion_numerator,conversion_denominator,entered_quantity_numerator,entered_quantity_denominator,base_quantity,
 sku_snapshot,product_name_snapshot,unit_price_minor,line_subtotal_minor,discount_minor,tax_minor,line_total_minor,
 currency_code,created_at
FROM _mph_bak_invoice_lines;
DROP TABLE _mph_bak_invoice_lines;

CREATE TABLE payment_allocations (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, payment_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), created_by TEXT NOT NULL, created_at TEXT NOT NULL,
 tender_equivalent_minor INTEGER, base_cash_minor INTEGER, base_receivable_minor INTEGER,
 realized_fx_base_minor INTEGER, invoice_fx_rate_id TEXT, payment_fx_rate_id TEXT,
 FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(payment_id,branch_id) REFERENCES payments(id,branch_id),
 FOREIGN KEY(invoice_id,branch_id) REFERENCES invoices(id,branch_id), UNIQUE(payment_id,invoice_id)
) STRICT;
INSERT INTO payment_allocations(id,branch_id,payment_id,invoice_id,amount_minor,created_by,created_at,
 tender_equivalent_minor,base_cash_minor,base_receivable_minor,realized_fx_base_minor,invoice_fx_rate_id,payment_fx_rate_id)
SELECT id,branch_id,payment_id,invoice_id,amount_minor,created_by,created_at,
 tender_equivalent_minor,base_cash_minor,base_receivable_minor,realized_fx_base_minor,invoice_fx_rate_id,payment_fx_rate_id
FROM _mph_bak_payment_allocations;
DROP TABLE _mph_bak_payment_allocations;
CREATE INDEX payment_allocations_invoice ON payment_allocations(branch_id,invoice_id);

CREATE TABLE customer_ledger_entries (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, account_id TEXT NOT NULL,
 entry_type TEXT NOT NULL CHECK(entry_type IN ('invoice_debit','payment_credit')),
 invoice_id TEXT, payment_id TEXT, amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 actor_user_id TEXT NOT NULL, created_at TEXT NOT NULL,
 FOREIGN KEY(branch_id,actor_user_id) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(account_id,branch_id) REFERENCES customer_accounts(id,branch_id),
 FOREIGN KEY(invoice_id,branch_id) REFERENCES invoices(id,branch_id),
 FOREIGN KEY(payment_id,branch_id) REFERENCES payments(id,branch_id),
 UNIQUE(invoice_id,entry_type), UNIQUE(payment_id,entry_type),
 CHECK((entry_type='invoice_debit' AND invoice_id IS NOT NULL AND payment_id IS NULL) OR
       (entry_type='payment_credit' AND payment_id IS NOT NULL AND invoice_id IS NULL))
) STRICT;
INSERT INTO customer_ledger_entries(id,branch_id,account_id,entry_type,invoice_id,payment_id,amount_minor,actor_user_id,created_at)
SELECT id,branch_id,account_id,entry_type,invoice_id,payment_id,amount_minor,actor_user_id,created_at
FROM _mph_bak_customer_ledger_entries;
DROP TABLE _mph_bak_customer_ledger_entries;
CREATE INDEX customer_ledger_account_time ON customer_ledger_entries(branch_id,account_id,created_at);

CREATE TABLE credit_limit_overrides (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, account_id TEXT NOT NULL, sale_id TEXT NOT NULL,
 approved_amount_minor INTEGER NOT NULL CHECK(approved_amount_minor>0),
 reason TEXT NOT NULL CHECK(length(trim(reason))>0), approved_by TEXT NOT NULL,
 approved_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT, invoice_id TEXT,
 FOREIGN KEY(account_id,branch_id) REFERENCES customer_accounts(id,branch_id),
 FOREIGN KEY(branch_id,approved_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(sale_id,branch_id) REFERENCES sales(id,branch_id),
 FOREIGN KEY(invoice_id,branch_id) REFERENCES invoices(id,branch_id),
 UNIQUE(invoice_id),
 CHECK((used_at IS NULL AND invoice_id IS NULL) OR (used_at IS NOT NULL AND invoice_id IS NOT NULL))
) STRICT;
INSERT INTO credit_limit_overrides(id,branch_id,account_id,sale_id,approved_amount_minor,reason,approved_by,
 approved_at,expires_at,used_at,invoice_id)
SELECT id,branch_id,account_id,sale_id,approved_amount_minor,reason,approved_by,approved_at,expires_at,used_at,invoice_id
FROM _mph_bak_credit_limit_overrides;
DROP TABLE _mph_bak_credit_limit_overrides;

-- Invoice header guards (final versions incl. FX snapshot rules).
CREATE TRIGGER invoices_insert_draft_only
BEFORE INSERT ON invoices WHEN NEW.status<>'draft'
BEGIN SELECT RAISE(ABORT,'invoices must be created as drafts'); END;
CREATE TRIGGER invoices_status_transition_guard
BEFORE UPDATE OF status ON invoices
WHEN NOT (OLD.status='draft' AND NEW.status='issued')
BEGIN SELECT RAISE(ABORT,'invalid invoice status transition'); END;
CREATE TRIGGER invoice_totals_match_lines
BEFORE UPDATE OF subtotal_minor,discount_minor,tax_minor,delivery_fee_minor,total_minor ON invoices
WHEN NEW.subtotal_minor<>COALESCE((SELECT SUM(line_subtotal_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
 OR NEW.discount_minor<>COALESCE((SELECT SUM(discount_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
 OR NEW.tax_minor<>COALESCE((SELECT SUM(tax_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
 OR NEW.total_minor<>COALESCE((SELECT SUM(line_total_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)+NEW.delivery_fee_minor
BEGIN SELECT RAISE(ABORT,'invoice totals must match immutable invoice lines'); END;
CREATE TRIGGER invoice_issue_settlement_matches_ledger
BEFORE UPDATE OF status ON invoices
WHEN NEW.status='issued' AND (
  NEW.paid_minor<>COALESCE((
    SELECT SUM(pa.amount_minor) FROM payment_allocations pa
    JOIN payments p ON p.id=pa.payment_id AND p.branch_id=pa.branch_id
    WHERE pa.invoice_id=NEW.id AND pa.branch_id=NEW.branch_id AND p.status='posted'
  ),0)
  OR (NEW.credit_minor>0 AND (
    NEW.customer_id IS NULL OR
    NOT EXISTS(SELECT 1 FROM customer_accounts ca WHERE ca.branch_id=NEW.branch_id AND ca.customer_id=NEW.customer_id AND ca.currency_code=NEW.currency_code AND ca.is_active=1) OR
    NOT EXISTS(SELECT 1 FROM customer_ledger_entries cle WHERE cle.invoice_id=NEW.id AND cle.branch_id=NEW.branch_id AND cle.entry_type='invoice_debit')
  ))
)
BEGIN SELECT RAISE(ABORT,'invoice settlement must match posted payments and approved customer credit ledger'); END;
CREATE TRIGGER invoice_issue_requires_sale BEFORE UPDATE OF status ON invoices
WHEN NEW.status='issued' AND NOT EXISTS (
 SELECT 1 FROM sales s JOIN sale_issues si ON si.sale_id=s.id AND si.branch_id=s.branch_id
 JOIN stock_movements sm ON sm.id=si.stock_movement_id AND sm.branch_id=si.branch_id
 WHERE s.id=NEW.sale_id AND s.branch_id=NEW.branch_id AND s.status='posted' AND si.status='posted' AND sm.status='posted'
)
BEGIN SELECT RAISE(ABORT,'invoice requires a posted sale and stock issue'); END;
CREATE TRIGGER invoices_issued_immutable
BEFORE UPDATE ON invoices
WHEN OLD.status='issued' AND (
  NEW.status<>OLD.status OR NEW.id<>OLD.id OR NEW.branch_id<>OLD.branch_id OR NEW.invoice_number<>OLD.invoice_number
  OR NEW.sale_id<>OLD.sale_id OR NEW.customer_id IS NOT OLD.customer_id OR NEW.currency_code<>OLD.currency_code
  OR NEW.currency_minor_scale<>OLD.currency_minor_scale OR NEW.subtotal_minor<>OLD.subtotal_minor
  OR NEW.discount_minor<>OLD.discount_minor OR NEW.tax_minor<>OLD.tax_minor OR NEW.delivery_fee_minor<>OLD.delivery_fee_minor
  OR NEW.total_minor<>OLD.total_minor
  OR NEW.credit_override_id IS NOT OLD.credit_override_id OR NEW.issued_by IS NOT OLD.issued_by OR NEW.issued_at IS NOT OLD.issued_at
  OR NEW.base_currency<>OLD.base_currency OR NEW.invoice_fx_rate_id IS NOT OLD.invoice_fx_rate_id
  OR NEW.invoice_fx_rate_scaled IS NOT OLD.invoice_fx_rate_scaled OR NEW.invoice_fx_rate_scale IS NOT OLD.invoice_fx_rate_scale
  OR NEW.invoice_fx_effective_at IS NOT OLD.invoice_fx_effective_at OR NEW.total_base_minor IS NOT OLD.total_base_minor
  OR NEW.paid_minor<OLD.paid_minor OR NEW.credit_minor>OLD.credit_minor
)
BEGIN SELECT RAISE(ABORT,'issued invoice snapshots are immutable; only monotonic settlement fields may change'); END;
CREATE TRIGGER invoice_issue_credit_ledger_exact
BEFORE UPDATE OF status ON invoices
WHEN NEW.status='issued' AND (
  NEW.credit_minor<>NEW.total_minor-NEW.paid_minor
  OR (NEW.customer_id IS NOT NULL AND EXISTS(
    SELECT 1 FROM customer_accounts ca WHERE ca.branch_id=NEW.branch_id AND ca.customer_id=NEW.customer_id
      AND ca.currency_code=NEW.currency_code AND ca.is_active=1
  ) AND (
    COALESCE((SELECT SUM(amount_minor) FROM customer_ledger_entries cle
      WHERE cle.branch_id=NEW.branch_id AND cle.invoice_id=NEW.id AND cle.entry_type='invoice_debit'),0)<>NEW.total_minor
    OR COALESCE((SELECT SUM(cle.amount_minor) FROM customer_ledger_entries cle
      JOIN payments p ON p.id=cle.payment_id AND p.branch_id=cle.branch_id
      JOIN payment_allocations pa ON pa.payment_id=p.id AND pa.branch_id=p.branch_id AND pa.invoice_id=NEW.id
      WHERE cle.branch_id=NEW.branch_id AND cle.entry_type='payment_credit'),0)<>NEW.paid_minor
  ))
)
BEGIN SELECT RAISE(ABORT,'invoice credit and customer ledger must exactly reconcile'); END;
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
CREATE TRIGGER invoice_settlement_update_guard
BEFORE UPDATE OF paid_minor,credit_minor,settlement_status ON invoices
WHEN OLD.status='issued' AND (
  NEW.paid_minor+NEW.credit_minor<>NEW.total_minor
  OR NEW.paid_minor<>COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE invoice_id=NEW.id AND branch_id=NEW.branch_id),0)
  OR NEW.settlement_status<>CASE WHEN NEW.credit_minor=0 THEN 'paid' ELSE 'credit' END
  OR (NEW.customer_id IS NOT NULL AND NEW.credit_minor>0 AND
    (COALESCE((SELECT SUM(CASE WHEN entry_type='invoice_debit' THEN amount_minor WHEN entry_type='payment_credit' THEN -amount_minor ELSE 0 END)
      FROM customer_ledger_entries WHERE invoice_id=NEW.id AND branch_id=NEW.branch_id),0)<>NEW.credit_minor))
)
BEGIN SELECT RAISE(ABORT,'invoice settlement must reconcile to allocations and customer ledger'); END;

-- invoice_lines guards.
CREATE TRIGGER invoice_lines_insert_draft_only BEFORE INSERT ON invoice_lines
WHEN (SELECT status FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'invoice lines can only be added to draft invoices'); END;
CREATE TRIGGER invoice_lines_no_update BEFORE UPDATE ON invoice_lines BEGIN SELECT RAISE(ABORT,'invoice lines are immutable'); END;
CREATE TRIGGER invoice_lines_no_delete_issued BEFORE DELETE ON invoice_lines
WHEN (SELECT status FROM invoices WHERE id=OLD.invoice_id AND branch_id=OLD.branch_id)='issued'
BEGIN SELECT RAISE(ABORT,'issued invoice lines are immutable'); END;
CREATE TRIGGER invoice_lines_currency_matches_invoice BEFORE INSERT ON invoice_lines
WHEN NOT EXISTS(SELECT 1 FROM invoices i WHERE i.id=NEW.invoice_id AND i.branch_id=NEW.branch_id AND i.currency_code=NEW.currency_code)
BEGIN SELECT RAISE(ABORT,'invoice line currency must match invoice currency'); END;
CREATE TRIGGER invoice_lines_match_sale_line
BEFORE INSERT ON invoice_lines
WHEN NOT EXISTS(
  SELECT 1 FROM invoices i JOIN sales s ON s.id=i.sale_id AND s.branch_id=i.branch_id
  JOIN sale_lines sl ON sl.id=NEW.sale_line_id AND sl.branch_id=NEW.branch_id
  WHERE i.id=NEW.invoice_id AND i.branch_id=NEW.branch_id AND s.id=sl.sale_id
    AND s.status='posted' AND sl.product_id=NEW.product_id AND sl.product_unit_id=NEW.product_unit_id
    AND sl.base_quantity=NEW.base_quantity AND sl.unit_price_minor=NEW.unit_price_minor
    AND sl.line_total_minor=NEW.line_total_minor AND sl.line_subtotal_minor=NEW.line_subtotal_minor
    AND sl.discount_minor=NEW.discount_minor AND sl.tax_minor=NEW.tax_minor
    AND sl.conversion_numerator=NEW.conversion_numerator AND sl.conversion_denominator=NEW.conversion_denominator
    AND sl.entered_quantity_numerator=NEW.entered_quantity_numerator
    AND sl.entered_quantity_denominator=NEW.entered_quantity_denominator
    AND sl.sku_snapshot=NEW.sku_snapshot AND sl.product_name_snapshot=NEW.product_name_snapshot
)
BEGIN SELECT RAISE(ABORT,'invoice line must match immutable posted sale line'); END;

-- payment_allocations guards.
CREATE TRIGGER payment_allocation_amount_guard
BEFORE INSERT ON payment_allocations
WHEN NEW.tender_equivalent_minor IS NULL OR NEW.tender_equivalent_minor<=0
  OR COALESCE((SELECT SUM(tender_equivalent_minor) FROM payment_allocations WHERE payment_id=NEW.payment_id AND branch_id=NEW.branch_id),0)+NEW.tender_equivalent_minor>
    (SELECT amount_minor FROM payments WHERE id=NEW.payment_id AND branch_id=NEW.branch_id)
  OR COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE invoice_id=NEW.invoice_id AND branch_id=NEW.branch_id),0)+NEW.amount_minor>
    (SELECT total_minor FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'payment allocation exceeds tender or invoice amount'); END;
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
CREATE TRIGGER payment_allocation_no_update BEFORE UPDATE ON payment_allocations BEGIN SELECT RAISE(ABORT,'payment allocations are immutable'); END;
CREATE TRIGGER payment_allocation_no_delete BEFORE DELETE ON payment_allocations BEGIN SELECT RAISE(ABORT,'payment allocations are immutable'); END;

-- customer_ledger_entries guards.
CREATE TRIGGER customer_ledger_entry_matches_account
BEFORE INSERT ON customer_ledger_entries
WHEN (NEW.entry_type='invoice_debit' AND NOT EXISTS(
  SELECT 1 FROM invoices i JOIN customer_accounts ca ON ca.id=NEW.account_id AND ca.branch_id=NEW.branch_id
  WHERE i.id=NEW.invoice_id AND i.branch_id=NEW.branch_id AND i.customer_id=ca.customer_id AND i.currency_code=ca.currency_code
))
OR (NEW.entry_type='payment_credit' AND NOT EXISTS(
  SELECT 1 FROM payments p JOIN payment_allocations pa ON pa.payment_id=p.id AND pa.branch_id=p.branch_id
  JOIN invoices i ON i.id=pa.invoice_id AND i.branch_id=pa.branch_id
  JOIN customer_accounts ca ON ca.id=NEW.account_id AND ca.branch_id=NEW.branch_id
  WHERE p.id=NEW.payment_id AND p.branch_id=NEW.branch_id AND i.customer_id=ca.customer_id
    AND i.currency_code=ca.currency_code AND p.status='posted'
))
BEGIN SELECT RAISE(ABORT,'customer ledger entry must match the branch customer and currency'); END;
CREATE TRIGGER customer_ledger_no_update BEFORE UPDATE ON customer_ledger_entries BEGIN SELECT RAISE(ABORT,'customer ledger entries are immutable'); END;
CREATE TRIGGER customer_ledger_no_delete BEFORE DELETE ON customer_ledger_entries BEGIN SELECT RAISE(ABORT,'customer ledger entries are immutable'); END;

-- credit_limit_overrides guards.
CREATE TRIGGER credit_override_use_once
BEFORE UPDATE ON credit_limit_overrides
WHEN OLD.used_at IS NOT NULL OR NEW.id<>OLD.id OR NEW.branch_id<>OLD.branch_id OR NEW.account_id<>OLD.account_id
 OR NEW.sale_id<>OLD.sale_id OR NEW.approved_amount_minor<>OLD.approved_amount_minor OR NEW.reason<>OLD.reason
 OR NEW.approved_by<>OLD.approved_by OR NEW.approved_at<>OLD.approved_at OR NEW.expires_at<>OLD.expires_at
 OR NEW.used_at IS NULL OR NEW.invoice_id IS NULL
BEGIN SELECT RAISE(ABORT,'credit override may only be consumed once by its approved invoice'); END;
CREATE TRIGGER credit_overrides_no_delete
BEFORE DELETE ON credit_limit_overrides BEGIN SELECT RAISE(ABORT,'credit overrides are immutable'); END;

-- Dedicated revenue account for order delivery fees.
INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,
  is_system,is_active,version_no,created_at,updated_at)
SELECT lower(hex(randomblob(16))),b.id,'4010','إيرادات التوصيل','income','credit','delivery_revenue',
  1,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM branches b
WHERE NOT EXISTS(
  SELECT 1 FROM accounts a WHERE a.branch_id=b.id AND a.control_key='delivery_revenue'
);

CREATE TRIGGER branches_seed_delivery_revenue
AFTER INSERT ON branches
BEGIN
  INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,
    is_system,is_active,version_no,created_at,updated_at)
  VALUES(lower(hex(randomblob(16))),NEW.id,'4010','إيرادات التوصيل','income','credit','delivery_revenue',
    1,1,1,NEW.created_at,NEW.created_at);
END;
