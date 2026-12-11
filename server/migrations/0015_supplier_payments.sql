-- M9.17: supplier payments and immutable supplier payment ledger.
INSERT INTO permissions(id,code,description,scope) VALUES
 ('purchasing.payment.read','purchasing.payment.read','Read supplier payments and balances','branch'),
 ('purchasing.payment.post','purchasing.payment.post','Post supplier payments','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p
WHERE (r.code IN ('owner','branch_manager') AND p.code IN ('purchasing.payment.read','purchasing.payment.post'))
 OR (r.code='accountant' AND p.code IN ('purchasing.payment.read','purchasing.payment.post'));

CREATE TABLE supplier_payments (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_id TEXT NOT NULL,
 payment_method_id TEXT NOT NULL,
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 currency_minor_scale INTEGER NOT NULL CHECK(currency_minor_scale BETWEEN 0 AND 6),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 external_reference TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','posted')),
 cash_shift_id TEXT,
 paid_by TEXT NOT NULL,
 paid_at TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(id,branch_id),
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 FOREIGN KEY(payment_method_id,branch_id) REFERENCES payment_methods(id,branch_id),
 FOREIGN KEY(cash_shift_id,branch_id) REFERENCES cash_shifts(id,branch_id),
 FOREIGN KEY(branch_id,paid_by) REFERENCES branch_users(branch_id,user_id),
 CHECK((cash_shift_id IS NOT NULL) OR external_reference IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX supplier_payment_external_reference
 ON supplier_payments(branch_id,payment_method_id,external_reference)
 WHERE external_reference IS NOT NULL;
CREATE INDEX supplier_payments_branch_date ON supplier_payments(branch_id,paid_at DESC);

CREATE TABLE supplier_payment_allocations (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_payment_id TEXT NOT NULL,
 supplier_invoice_id TEXT NOT NULL,
 supplier_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 created_at TEXT NOT NULL,
 FOREIGN KEY(supplier_payment_id,branch_id) REFERENCES supplier_payments(id,branch_id),
 FOREIGN KEY(supplier_invoice_id,branch_id) REFERENCES supplier_invoices(id,branch_id),
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 UNIQUE(supplier_payment_id,supplier_invoice_id)
) STRICT;
CREATE INDEX supplier_payment_allocations_invoice
 ON supplier_payment_allocations(branch_id,supplier_invoice_id);

CREATE TABLE supplier_payment_ledger_entries (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_id TEXT NOT NULL,
 supplier_payment_id TEXT NOT NULL,
 allocation_id TEXT NOT NULL UNIQUE,
 entry_type TEXT NOT NULL CHECK(entry_type='payment_debit'),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 actor_user_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 FOREIGN KEY(supplier_payment_id,branch_id) REFERENCES supplier_payments(id,branch_id),
 FOREIGN KEY(allocation_id) REFERENCES supplier_payment_allocations(id),
 FOREIGN KEY(branch_id,actor_user_id) REFERENCES branch_users(branch_id,user_id)
) STRICT;
CREATE INDEX supplier_payment_ledger_supplier
 ON supplier_payment_ledger_entries(branch_id,supplier_id,created_at);

ALTER TABLE cash_movements ADD COLUMN supplier_payment_id TEXT
 REFERENCES supplier_payments(id);
CREATE UNIQUE INDEX cash_movements_supplier_payment
 ON cash_movements(supplier_payment_id) WHERE supplier_payment_id IS NOT NULL;

CREATE TRIGGER supplier_payments_insert_pending_only BEFORE INSERT ON supplier_payments
WHEN NEW.status<>'pending'
BEGIN SELECT RAISE(ABORT,'supplier payments must be created pending'); END;
CREATE TRIGGER supplier_payments_post_guard BEFORE UPDATE OF status ON supplier_payments
WHEN NEW.status='posted' AND (
 OLD.status<>'pending' OR
 COALESCE((SELECT SUM(amount_minor) FROM supplier_payment_allocations WHERE supplier_payment_id=NEW.id AND branch_id=NEW.branch_id),0)<>NEW.amount_minor
)
BEGIN SELECT RAISE(ABORT,'supplier payment must be fully allocated before posting'); END;
CREATE TRIGGER supplier_payments_no_update BEFORE UPDATE ON supplier_payments
WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted supplier payments are immutable'); END;
CREATE TRIGGER supplier_payments_no_delete BEFORE DELETE ON supplier_payments
BEGIN SELECT RAISE(ABORT,'posted supplier payments cannot be deleted'); END;
CREATE TRIGGER supplier_payment_allocations_no_update BEFORE UPDATE ON supplier_payment_allocations
BEGIN SELECT RAISE(ABORT,'supplier payment allocations are immutable'); END;
CREATE TRIGGER supplier_payment_allocations_no_delete BEFORE DELETE ON supplier_payment_allocations
BEGIN SELECT RAISE(ABORT,'supplier payment allocations cannot be deleted'); END;
CREATE TRIGGER supplier_payment_ledger_no_update BEFORE UPDATE ON supplier_payment_ledger_entries
BEGIN SELECT RAISE(ABORT,'supplier payment ledger entries are immutable'); END;
CREATE TRIGGER supplier_payment_ledger_no_delete BEFORE DELETE ON supplier_payment_ledger_entries
BEGIN SELECT RAISE(ABORT,'supplier payment ledger entries cannot be deleted'); END;

CREATE TRIGGER supplier_payment_allocation_matches
BEFORE INSERT ON supplier_payment_allocations
WHEN NOT EXISTS(
 SELECT 1 FROM supplier_payments p
 JOIN supplier_invoices i ON i.id=NEW.supplier_invoice_id AND i.branch_id=NEW.branch_id
 WHERE p.id=NEW.supplier_payment_id AND p.branch_id=NEW.branch_id
 AND p.status='pending' AND p.currency_code=NEW.currency_code AND p.supplier_id=NEW.supplier_id
 AND i.currency_code=NEW.currency_code AND i.supplier_id=NEW.supplier_id
)
BEGIN SELECT RAISE(ABORT,'supplier payment allocation must match payment and invoice'); END;

CREATE TRIGGER supplier_payment_allocation_amount_guard
BEFORE INSERT ON supplier_payment_allocations
WHEN COALESCE((SELECT SUM(amount_minor) FROM supplier_payment_allocations WHERE supplier_payment_id=NEW.supplier_payment_id AND branch_id=NEW.branch_id),0)+NEW.amount_minor>
 (SELECT amount_minor FROM supplier_payments WHERE id=NEW.supplier_payment_id AND branch_id=NEW.branch_id)
 OR COALESCE((SELECT SUM(amount_minor) FROM supplier_payment_allocations WHERE supplier_invoice_id=NEW.supplier_invoice_id AND branch_id=NEW.branch_id),0)+NEW.amount_minor>
 (SELECT total_minor FROM supplier_invoices WHERE id=NEW.supplier_invoice_id AND branch_id=NEW.branch_id)
BEGIN SELECT RAISE(ABORT,'supplier payment allocation exceeds payment or invoice balance'); END;

CREATE TRIGGER supplier_payment_ledger_matches_allocation
BEFORE INSERT ON supplier_payment_ledger_entries
WHEN NOT EXISTS(
 SELECT 1 FROM supplier_payment_allocations a
 WHERE a.id=NEW.allocation_id AND a.branch_id=NEW.branch_id
 AND a.supplier_id=NEW.supplier_id AND a.supplier_payment_id=NEW.supplier_payment_id
 AND a.amount_minor=NEW.amount_minor AND a.currency_code=NEW.currency_code
)
BEGIN SELECT RAISE(ABORT,'supplier payment ledger entry must match its allocation'); END;

CREATE TRIGGER cash_movements_supplier_payment_matches
BEFORE INSERT ON cash_movements
WHEN NEW.supplier_payment_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM supplier_payments p
 WHERE p.id=NEW.supplier_payment_id AND p.branch_id=NEW.branch_id AND p.status='posted'
 AND p.cash_shift_id=NEW.cash_shift_id AND p.amount_minor=NEW.amount_minor
 AND NEW.direction='out' AND NEW.movement_type='payment_receipt'
 AND NEW.source_type='supplier_payment' AND NEW.source_id=p.id
 AND NEW.payment_id IS NULL
)
BEGIN SELECT RAISE(ABORT,'supplier cash movement must match a posted cash supplier payment'); END;
