-- M7 operational invoices, payments, cashier shifts and customer credit ledgers.
INSERT INTO permissions(id,code,description,scope) VALUES
 ('finance.invoice.read','finance.invoice.read','Read branch invoices','branch'),
 ('finance.invoice.issue','finance.invoice.issue','Issue invoices from posted sales','branch'),
 ('finance.payment.read','finance.payment.read','Read branch payments','branch'),
 ('payment.method.manage','payment.method.manage','Configure branch payment methods','branch'),
 ('cashbox.manage','cashbox.manage','Manage branch cashboxes','branch'),
 ('cash.shift.open','cash.shift.open','Open cashier cash shifts','branch'),
 ('cash.shift.read','cash.shift.read','Read permitted cash shifts and movements','branch'),
 ('cash.shift.read.any','cash.shift.read.any','Read all cashier shifts in the branch','branch'),
 ('cash.shift.close','cash.shift.close','Close own cashier cash shifts','branch'),
 ('cash.shift.close.any','cash.shift.close.any','Close another cashier shift and approve variances','branch'),
 ('customer.account.read','customer.account.read','Read branch customer account ledgers','branch'),
 ('customer.account.manage','customer.account.manage','Manage branch customer credit accounts','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p
WHERE (r.code='owner' AND p.code IN ('finance.invoice.read','finance.invoice.issue','finance.payment.read','payment.method.manage','cashbox.manage','cash.shift.open','cash.shift.read','cash.shift.read.any','cash.shift.close','cash.shift.close.any','customer.account.read','customer.account.manage'))
OR (r.code='branch_manager' AND p.code IN ('finance.invoice.read','finance.invoice.issue','finance.payment.read','payment.method.manage','cashbox.manage','cash.shift.open','cash.shift.read','cash.shift.read.any','cash.shift.close','cash.shift.close.any','customer.account.read','customer.account.manage'))
OR (r.code='cashier' AND p.code IN ('finance.invoice.read','finance.invoice.issue','finance.payment.read','cash.shift.open','cash.shift.read','cash.shift.close'))
OR (r.code='accountant' AND p.code IN ('finance.invoice.read','finance.payment.read','cash.shift.read','cash.shift.read.any','customer.account.read','customer.account.manage'));

CREATE TABLE invoices (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL REFERENCES branches(id), invoice_number TEXT NOT NULL,
 sale_id TEXT NOT NULL, customer_id TEXT, currency_code TEXT NOT NULL REFERENCES currencies(code),
 currency_minor_scale INTEGER NOT NULL CHECK(currency_minor_scale BETWEEN 0 AND 6),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','issued')),
 settlement_status TEXT NOT NULL DEFAULT 'unsettled' CHECK(settlement_status IN ('unsettled','paid','credit')),
 subtotal_minor INTEGER NOT NULL CHECK(subtotal_minor>=0), discount_minor INTEGER NOT NULL CHECK(discount_minor>=0),
 tax_minor INTEGER NOT NULL CHECK(tax_minor>=0), total_minor INTEGER NOT NULL CHECK(total_minor>=0),
 paid_minor INTEGER NOT NULL DEFAULT 0 CHECK(paid_minor>=0), credit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_minor>=0),
 credit_override_id TEXT, issued_by TEXT, issued_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(id,branch_id), UNIQUE(branch_id,invoice_number), UNIQUE(sale_id),
 FOREIGN KEY(sale_id,branch_id) REFERENCES sales(id,branch_id),
 FOREIGN KEY(branch_id,issued_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(customer_id,branch_id) REFERENCES customer_branch_access(customer_id,branch_id),
 CHECK(total_minor=subtotal_minor-discount_minor+tax_minor), CHECK(paid_minor+credit_minor<=total_minor),
 CHECK((status='issued' AND issued_by IS NOT NULL AND issued_at IS NOT NULL AND paid_minor+credit_minor=total_minor) OR
       (status='draft' AND issued_by IS NULL AND issued_at IS NULL AND paid_minor=0 AND credit_minor=0)),
 CHECK((settlement_status='unsettled' AND status='draft') OR
       (status='issued' AND ((settlement_status='paid' AND paid_minor=total_minor AND credit_minor=0) OR
                            (settlement_status='credit' AND paid_minor+credit_minor=total_minor AND credit_minor>0))))
) STRICT;
CREATE INDEX invoices_branch_status_time ON invoices(branch_id,status,issued_at);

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

CREATE TABLE payment_methods (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL REFERENCES branches(id), code TEXT NOT NULL, name TEXT NOT NULL,
 method_type TEXT NOT NULL CHECK(method_type IN ('cash','bank_transfer','mobile_wallet','card','other')),
 requires_cash_shift INTEGER NOT NULL DEFAULT 0 CHECK(requires_cash_shift IN (0,1)),
 requires_external_reference INTEGER NOT NULL DEFAULT 0 CHECK(requires_external_reference IN (0,1)),
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)), created_by TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(id,branch_id), UNIQUE(branch_id,code),
 FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
 CHECK((method_type='cash' AND requires_cash_shift=1) OR method_type<>'cash')
) STRICT;

CREATE TABLE cashboxes (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL REFERENCES branches(id), code TEXT NOT NULL, name TEXT NOT NULL,
 currency_code TEXT NOT NULL REFERENCES currencies(code), is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(id,branch_id), UNIQUE(branch_id,code), FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id)
) STRICT;

CREATE TABLE cash_shifts (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, cashbox_id TEXT NOT NULL, cashier_user_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')), opened_by TEXT NOT NULL,
 opened_at TEXT NOT NULL, opening_float_minor INTEGER NOT NULL CHECK(opening_float_minor>=0),
 closed_by TEXT, closed_at TEXT, expected_cash_minor INTEGER, counted_cash_minor INTEGER,
 variance_minor INTEGER, close_reason TEXT, UNIQUE(id,branch_id),
 FOREIGN KEY(cashbox_id,branch_id) REFERENCES cashboxes(id,branch_id),
 FOREIGN KEY(branch_id,cashier_user_id) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(branch_id,opened_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(branch_id,closed_by) REFERENCES branch_users(branch_id,user_id),
 CHECK((status='open' AND closed_by IS NULL AND closed_at IS NULL AND expected_cash_minor IS NULL AND counted_cash_minor IS NULL AND variance_minor IS NULL) OR
       (status='closed' AND closed_by IS NOT NULL AND closed_at IS NOT NULL AND expected_cash_minor>=0 AND counted_cash_minor>=0 AND variance_minor=counted_cash_minor-expected_cash_minor AND (variance_minor=0 OR length(trim(close_reason))>0)))
) STRICT;
CREATE UNIQUE INDEX one_open_shift_per_cashier_box ON cash_shifts(branch_id,cashbox_id,cashier_user_id) WHERE status='open';
CREATE INDEX cash_shifts_branch_status ON cash_shifts(branch_id,status,opened_at);

CREATE TABLE payments (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, payment_method_id TEXT NOT NULL, currency_code TEXT NOT NULL REFERENCES currencies(code), currency_minor_scale INTEGER NOT NULL CHECK(currency_minor_scale BETWEEN 0 AND 6),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), external_reference TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted')), cash_shift_id TEXT,
 received_by TEXT NOT NULL, created_at TEXT NOT NULL, posted_at TEXT,
 UNIQUE(id,branch_id), FOREIGN KEY(payment_method_id,branch_id) REFERENCES payment_methods(id,branch_id),
 FOREIGN KEY(cash_shift_id,branch_id) REFERENCES cash_shifts(id,branch_id),
 FOREIGN KEY(branch_id,received_by) REFERENCES branch_users(branch_id,user_id),
 CHECK((status='posted' AND posted_at IS NOT NULL) OR (status='pending' AND posted_at IS NULL))
) STRICT;
CREATE UNIQUE INDEX unique_payment_external_reference ON payments(branch_id,payment_method_id,external_reference) WHERE external_reference IS NOT NULL;
CREATE INDEX payments_branch_status_time ON payments(branch_id,status,created_at);

CREATE TABLE payment_allocations (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, payment_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0), created_by TEXT NOT NULL, created_at TEXT NOT NULL,
 FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(payment_id,branch_id) REFERENCES payments(id,branch_id),
 FOREIGN KEY(invoice_id,branch_id) REFERENCES invoices(id,branch_id), UNIQUE(payment_id,invoice_id)
) STRICT;
CREATE INDEX payment_allocations_invoice ON payment_allocations(branch_id,invoice_id);

CREATE TABLE customer_accounts (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, customer_id TEXT NOT NULL, currency_code TEXT NOT NULL REFERENCES currencies(code),
 credit_limit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_limit_minor>=0),
 balance_minor INTEGER NOT NULL DEFAULT 0 CHECK(balance_minor>=0), is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(id,branch_id), UNIQUE(branch_id,customer_id,currency_code),
 FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(customer_id,branch_id) REFERENCES customer_branch_access(customer_id,branch_id)
) STRICT;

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

CREATE TABLE cash_movements (
 id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, cashbox_id TEXT NOT NULL, cash_shift_id TEXT NOT NULL,
 payment_id TEXT, movement_type TEXT NOT NULL CHECK(movement_type IN ('opening_float','payment_receipt','variance_in','variance_out')),
 direction TEXT NOT NULL CHECK(direction IN ('in','out')), amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 source_type TEXT NOT NULL, source_id TEXT NOT NULL, actor_user_id TEXT NOT NULL, occurred_at TEXT NOT NULL,
 FOREIGN KEY(branch_id,actor_user_id) REFERENCES branch_users(branch_id,user_id),
 FOREIGN KEY(cashbox_id,branch_id) REFERENCES cashboxes(id,branch_id),
 FOREIGN KEY(cash_shift_id,branch_id) REFERENCES cash_shifts(id,branch_id),
 FOREIGN KEY(payment_id,branch_id) REFERENCES payments(id,branch_id),
 UNIQUE(source_type,source_id,movement_type), UNIQUE(payment_id)
) STRICT;
CREATE INDEX cash_movements_shift_time ON cash_movements(branch_id,cash_shift_id,occurred_at);
CREATE UNIQUE INDEX one_variance_movement_per_shift ON cash_movements(branch_id,cash_shift_id)
 WHERE movement_type IN ('variance_in','variance_out');

CREATE TRIGGER invoices_insert_draft_only
BEFORE INSERT ON invoices WHEN NEW.status<>'draft'
BEGIN SELECT RAISE(ABORT,'invoices must be created as drafts'); END;
CREATE TRIGGER invoices_status_transition_guard
BEFORE UPDATE OF status ON invoices
WHEN NOT (OLD.status='draft' AND NEW.status='issued')
BEGIN SELECT RAISE(ABORT,'invalid invoice status transition'); END;
CREATE TRIGGER payments_insert_pending_only
BEFORE INSERT ON payments WHEN NEW.status<>'pending'
BEGIN SELECT RAISE(ABORT,'payments must be created pending'); END;
CREATE TRIGGER cash_shifts_insert_open_only
BEFORE INSERT ON cash_shifts WHEN NEW.status<>'open'
BEGIN SELECT RAISE(ABORT,'cash shifts must be created open'); END;

CREATE TRIGGER invoice_lines_insert_draft_only BEFORE INSERT ON invoice_lines
WHEN (SELECT status FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'invoice lines can only be added to draft invoices'); END;
CREATE TRIGGER invoice_lines_no_update BEFORE UPDATE ON invoice_lines BEGIN SELECT RAISE(ABORT,'invoice lines are immutable'); END;
CREATE TRIGGER invoice_lines_no_delete_issued BEFORE DELETE ON invoice_lines
WHEN (SELECT status FROM invoices WHERE id=OLD.invoice_id AND branch_id=OLD.branch_id)='issued'
BEGIN SELECT RAISE(ABORT,'issued invoice lines are immutable'); END;
CREATE TRIGGER invoice_totals_match_lines BEFORE UPDATE OF subtotal_minor,discount_minor,tax_minor,total_minor ON invoices
WHEN NEW.subtotal_minor<>COALESCE((SELECT SUM(line_subtotal_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
 OR NEW.discount_minor<>COALESCE((SELECT SUM(discount_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
 OR NEW.tax_minor<>COALESCE((SELECT SUM(tax_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
 OR NEW.total_minor<>COALESCE((SELECT SUM(line_total_minor) FROM invoice_lines WHERE invoice_id=NEW.id),0)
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
CREATE TRIGGER invoices_issued_immutable BEFORE UPDATE ON invoices WHEN OLD.status='issued'
BEGIN SELECT RAISE(ABORT,'issued invoices are immutable'); END;
CREATE TRIGGER invoice_lines_currency_matches_invoice BEFORE INSERT ON invoice_lines
WHEN NOT EXISTS(SELECT 1 FROM invoices i WHERE i.id=NEW.invoice_id AND i.branch_id=NEW.branch_id AND i.currency_code=NEW.currency_code)
BEGIN SELECT RAISE(ABORT,'invoice line currency must match invoice currency'); END;

CREATE TRIGGER payments_currency_scale_matches_currency
BEFORE INSERT ON payments
WHEN NOT EXISTS(SELECT 1 FROM currencies c WHERE c.code=NEW.currency_code AND c.minor_unit_scale=NEW.currency_minor_scale)
BEGIN SELECT RAISE(ABORT,'payment currency scale must match configured currency'); END;
CREATE TRIGGER payments_require_valid_cash_shift
BEFORE INSERT ON payments
WHEN EXISTS(
  SELECT 1 FROM payment_methods pm WHERE pm.id=NEW.payment_method_id AND pm.branch_id=NEW.branch_id
    AND pm.requires_cash_shift=1
    AND NOT EXISTS(
      SELECT 1 FROM cash_shifts cs JOIN cashboxes cb ON cb.id=cs.cashbox_id AND cb.branch_id=cs.branch_id
      WHERE cs.id=NEW.cash_shift_id AND cs.branch_id=NEW.branch_id AND cs.status='open'
        AND cs.cashier_user_id=NEW.received_by AND cb.currency_code=NEW.currency_code
    )
)
BEGIN SELECT RAISE(ABORT,'cash payment requires the cashier own open shift and matching cashbox currency'); END;
CREATE TRIGGER cash_movement_matches_payment
BEFORE INSERT ON cash_movements
WHEN NEW.payment_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM payments p JOIN payment_methods pm ON pm.id=p.payment_method_id AND pm.branch_id=p.branch_id
  JOIN cash_shifts cs ON cs.id=p.cash_shift_id AND cs.branch_id=p.branch_id
  WHERE p.id=NEW.payment_id AND p.branch_id=NEW.branch_id AND p.status='pending'
    AND pm.requires_cash_shift=1 AND cs.status='open' AND NEW.cash_shift_id=p.cash_shift_id
    AND NEW.cashbox_id=cs.cashbox_id AND NEW.movement_type='payment_receipt' AND NEW.direction='in'
    AND NEW.amount_minor=p.amount_minor AND NEW.actor_user_id=p.received_by
    AND NEW.source_type='payment' AND NEW.source_id=p.id
)
BEGIN SELECT RAISE(ABORT,'cash receipt movement must match a pending cash payment and open shift'); END;
CREATE TRIGGER payment_allocation_amount_guard
BEFORE INSERT ON payment_allocations
WHEN
  COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE payment_id=NEW.payment_id),0)+NEW.amount_minor>
    (SELECT amount_minor FROM payments WHERE id=NEW.payment_id AND branch_id=NEW.branch_id)
  OR
  COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE invoice_id=NEW.invoice_id),0)+NEW.amount_minor>
    (SELECT total_minor FROM invoices WHERE id=NEW.invoice_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'payment allocation exceeds payment or invoice amount'); END;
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

CREATE TRIGGER payment_allocation_matches_currency BEFORE INSERT ON payment_allocations
WHEN NOT EXISTS (
 SELECT 1 FROM payments p JOIN invoices i ON i.id=NEW.invoice_id AND i.branch_id=NEW.branch_id
 WHERE p.id=NEW.payment_id AND p.branch_id=NEW.branch_id AND p.currency_code=i.currency_code
 AND p.status='pending' AND i.status='draft'
)
BEGIN SELECT RAISE(ABORT,'payment allocation must match pending payment and draft invoice currency'); END;
CREATE TRIGGER payment_allocation_no_update BEFORE UPDATE ON payment_allocations BEGIN SELECT RAISE(ABORT,'payment allocations are immutable'); END;
CREATE TRIGGER payment_allocation_no_delete BEFORE DELETE ON payment_allocations BEGIN SELECT RAISE(ABORT,'payment allocations are immutable'); END;
CREATE TRIGGER payment_post_requires_full_allocation BEFORE UPDATE OF status ON payments
WHEN NEW.status='posted' AND COALESCE((SELECT SUM(amount_minor) FROM payment_allocations WHERE payment_id=NEW.id AND branch_id=NEW.branch_id),0)<>NEW.amount_minor
BEGIN SELECT RAISE(ABORT,'posted payment must be fully allocated'); END;
CREATE TRIGGER payments_posted_immutable BEFORE UPDATE ON payments WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted payments are immutable'); END;
CREATE TRIGGER payments_no_delete_posted BEFORE DELETE ON payments WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted payments cannot be deleted'); END;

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
CREATE TRIGGER customer_account_balance_matches_ledger
BEFORE UPDATE OF balance_minor ON customer_accounts
WHEN NEW.balance_minor<>COALESCE((
  SELECT SUM(CASE WHEN cle.entry_type='invoice_debit' THEN cle.amount_minor ELSE -cle.amount_minor END)
  FROM customer_ledger_entries cle WHERE cle.account_id=NEW.id AND cle.branch_id=NEW.branch_id
),0)
BEGIN SELECT RAISE(ABORT,'customer account balance must equal immutable ledger entries'); END;

CREATE TRIGGER customer_ledger_no_update BEFORE UPDATE ON customer_ledger_entries BEGIN SELECT RAISE(ABORT,'customer ledger entries are immutable'); END;
CREATE TRIGGER customer_ledger_no_delete BEFORE DELETE ON customer_ledger_entries BEGIN SELECT RAISE(ABORT,'customer ledger entries are immutable'); END;

CREATE TRIGGER credit_override_use_once
BEFORE UPDATE ON credit_limit_overrides
WHEN OLD.used_at IS NOT NULL OR NEW.id<>OLD.id OR NEW.branch_id<>OLD.branch_id OR NEW.account_id<>OLD.account_id
 OR NEW.sale_id<>OLD.sale_id OR NEW.approved_amount_minor<>OLD.approved_amount_minor OR NEW.reason<>OLD.reason
 OR NEW.approved_by<>OLD.approved_by OR NEW.approved_at<>OLD.approved_at OR NEW.expires_at<>OLD.expires_at
 OR NEW.used_at IS NULL OR NEW.invoice_id IS NULL
BEGIN SELECT RAISE(ABORT,'credit override may only be consumed once by its approved invoice'); END;
CREATE TRIGGER credit_overrides_no_delete
BEFORE DELETE ON credit_limit_overrides BEGIN SELECT RAISE(ABORT,'credit overrides are immutable'); END;
CREATE TRIGGER cash_movements_no_update BEFORE UPDATE ON cash_movements BEGIN SELECT RAISE(ABORT,'cash movements are immutable'); END;
CREATE TRIGGER cash_movements_no_delete BEFORE DELETE ON cash_movements BEGIN SELECT RAISE(ABORT,'cash movements are immutable'); END;
CREATE TRIGGER cash_shifts_open_fields_immutable BEFORE UPDATE OF branch_id,cashbox_id,cashier_user_id,opened_by,opened_at,opening_float_minor ON cash_shifts
BEGIN SELECT RAISE(ABORT,'cash shift opening snapshot is immutable'); END;
CREATE TRIGGER cash_shifts_closed_immutable BEFORE UPDATE ON cash_shifts WHEN OLD.status='closed'
BEGIN SELECT RAISE(ABORT,'closed cash shifts are immutable'); END;
CREATE TRIGGER cash_shifts_status_transition BEFORE UPDATE OF status ON cash_shifts
WHEN NOT (OLD.status='open' AND NEW.status='closed')
BEGIN SELECT RAISE(ABORT,'invalid cash shift transition'); END;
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

CREATE TRIGGER cash_movement_shift_must_be_open
BEFORE INSERT ON cash_movements
WHEN NOT EXISTS(SELECT 1 FROM cash_shifts cs WHERE cs.id=NEW.cash_shift_id AND cs.branch_id=NEW.branch_id AND cs.status='open')
BEGIN SELECT RAISE(ABORT,'cash movements can only be posted to an open shift'); END;

CREATE TRIGGER cash_movement_opening_float_guard
BEFORE INSERT ON cash_movements
WHEN NEW.movement_type='opening_float' AND NOT EXISTS(
  SELECT 1 FROM cash_shifts cs WHERE cs.id=NEW.cash_shift_id AND cs.branch_id=NEW.branch_id
    AND cs.cashbox_id=NEW.cashbox_id AND cs.status='open' AND cs.opening_float_minor=NEW.amount_minor
    AND NEW.direction='in' AND NEW.source_type='cash_shift' AND NEW.source_id=cs.id
)
BEGIN SELECT RAISE(ABORT,'opening float must match the shift opening snapshot'); END;
CREATE TRIGGER cash_shift_close_amount_reconciles
BEFORE UPDATE OF status ON cash_shifts
WHEN NEW.status='closed' AND NEW.expected_cash_minor+NEW.variance_minor<>
  COALESCE((SELECT SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END)
    FROM cash_movements WHERE cash_shift_id=NEW.id AND branch_id=NEW.branch_id),0)
BEGIN SELECT RAISE(ABORT,'cash shift close amounts must reconcile to immutable movements'); END;

CREATE TRIGGER cash_shift_close_variance_guard
BEFORE UPDATE OF status ON cash_shifts
WHEN NEW.status='closed' AND NEW.variance_minor<>0 AND NOT EXISTS(
  SELECT 1 FROM cash_movements cm WHERE cm.cash_shift_id=NEW.id AND cm.branch_id=NEW.branch_id
    AND cm.source_type='cash_shift' AND cm.source_id=NEW.id
    AND cm.amount_minor=ABS(NEW.variance_minor)
    AND cm.movement_type=CASE WHEN NEW.variance_minor>0 THEN 'variance_in' ELSE 'variance_out' END
    AND cm.direction=CASE WHEN NEW.variance_minor>0 THEN 'in' ELSE 'out' END
)
BEGIN SELECT RAISE(ABORT,'cash shift variance must have a matching immutable movement'); END;

CREATE TRIGGER cash_shift_opening_float_required BEFORE UPDATE OF status ON cash_shifts
WHEN NEW.status='closed' AND OLD.opening_float_minor>0 AND NOT EXISTS(SELECT 1 FROM cash_movements WHERE cash_shift_id=NEW.id AND branch_id=NEW.branch_id AND movement_type='opening_float')
BEGIN SELECT RAISE(ABORT,'cash shift must contain an opening float'); END;
