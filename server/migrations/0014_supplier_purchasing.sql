-- M9.16 supplier master and supplier invoices matched to posted goods receipts.
INSERT INTO permissions(id,code,description,scope) VALUES
 ('purchasing.supplier.read','purchasing.supplier.read','Read branch suppliers','branch'),
 ('purchasing.supplier.manage','purchasing.supplier.manage','Create and manage branch suppliers','branch'),
 ('purchasing.invoice.read','purchasing.invoice.read','Read supplier purchase invoices','branch'),
 ('purchasing.invoice.post','purchasing.invoice.post','Post supplier invoices against goods receipts','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r JOIN permissions p
WHERE (r.code='owner' AND p.code IN ('purchasing.supplier.read','purchasing.supplier.manage','purchasing.invoice.read','purchasing.invoice.post'))
 OR (r.code='branch_manager' AND p.code IN ('purchasing.supplier.read','purchasing.supplier.manage','purchasing.invoice.read','purchasing.invoice.post'))
 OR (r.code='inventory_officer' AND p.code IN ('purchasing.supplier.read'))
 OR (r.code='accountant' AND p.code IN ('purchasing.supplier.read','purchasing.invoice.read','purchasing.invoice.post'));

CREATE TABLE suppliers (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL REFERENCES branches(id),
 supplier_code TEXT NOT NULL,
 name TEXT NOT NULL,
 phone TEXT,
 email TEXT,
 tax_number TEXT,
 address TEXT,
 is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(id,branch_id),
 UNIQUE(branch_id,supplier_code),
 FOREIGN KEY(branch_id,created_by) REFERENCES branch_users(branch_id,user_id)
) STRICT;
CREATE INDEX suppliers_branch_active ON suppliers(branch_id,is_active,supplier_code);

CREATE TABLE supplier_invoices (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL REFERENCES branches(id),
 supplier_id TEXT NOT NULL,
 goods_receipt_id TEXT NOT NULL,
 invoice_number TEXT NOT NULL,
 invoice_date TEXT NOT NULL,
 due_date TEXT,
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 currency_minor_scale INTEGER NOT NULL CHECK(currency_minor_scale BETWEEN 0 AND 6),
 total_minor INTEGER NOT NULL CHECK(total_minor>0),
 base_currency TEXT NOT NULL REFERENCES currencies(code),
 total_base_minor INTEGER NOT NULL CHECK(total_base_minor>0),
 status TEXT NOT NULL DEFAULT 'posted' CHECK(status='posted'),
 posted_by TEXT NOT NULL,
 posted_at TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(id,branch_id),
 UNIQUE(branch_id,supplier_id,invoice_number),
 UNIQUE(branch_id,goods_receipt_id),
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 FOREIGN KEY(goods_receipt_id,branch_id) REFERENCES goods_receipts(id,branch_id),
 FOREIGN KEY(branch_id,posted_by) REFERENCES branch_users(branch_id,user_id),
 CHECK(due_date IS NULL OR due_date>=invoice_date),
 CHECK(currency_code=base_currency)
) STRICT;
CREATE INDEX supplier_invoices_branch_date ON supplier_invoices(branch_id,invoice_date DESC);

CREATE TABLE supplier_ledger_entries (
 id TEXT PRIMARY KEY,
 branch_id TEXT NOT NULL,
 supplier_id TEXT NOT NULL,
 supplier_invoice_id TEXT NOT NULL,
 entry_type TEXT NOT NULL CHECK(entry_type='invoice_credit'),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
 currency_code TEXT NOT NULL REFERENCES currencies(code),
 actor_user_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 FOREIGN KEY(supplier_id,branch_id) REFERENCES suppliers(id,branch_id),
 FOREIGN KEY(supplier_invoice_id,branch_id) REFERENCES supplier_invoices(id,branch_id),
 FOREIGN KEY(branch_id,actor_user_id) REFERENCES branch_users(branch_id,user_id),
 UNIQUE(supplier_invoice_id,entry_type)
) STRICT;
CREATE INDEX supplier_ledger_supplier ON supplier_ledger_entries(branch_id,supplier_id,created_at);

INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,is_system,created_at,updated_at)
SELECT lower(hex(randomblob(16))),b.id,'2010','ذمم الموردين','liability','credit','accounts_payable',1,
 strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM branches b
WHERE NOT EXISTS(SELECT 1 FROM accounts a WHERE a.branch_id=b.id AND a.control_key='accounts_payable');

CREATE TRIGGER branches_seed_accounts_payable
AFTER INSERT ON branches
BEGIN
 INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,is_system,created_at,updated_at)
 VALUES(lower(hex(randomblob(16))),NEW.id,'2010','ذمم الموردين','liability','credit','accounts_payable',1,NEW.created_at,NEW.created_at);
END;

CREATE TRIGGER supplier_invoices_no_update BEFORE UPDATE ON supplier_invoices
BEGIN SELECT RAISE(ABORT,'posted supplier invoices are immutable'); END;
CREATE TRIGGER supplier_invoices_no_delete BEFORE DELETE ON supplier_invoices
BEGIN SELECT RAISE(ABORT,'posted supplier invoices cannot be deleted'); END;
CREATE TRIGGER supplier_ledger_no_update BEFORE UPDATE ON supplier_ledger_entries
BEGIN SELECT RAISE(ABORT,'supplier ledger entries are immutable'); END;
CREATE TRIGGER supplier_ledger_no_delete BEFORE DELETE ON supplier_ledger_entries
BEGIN SELECT RAISE(ABORT,'supplier ledger entries are immutable'); END;
CREATE TRIGGER supplier_ledger_matches_invoice
BEFORE INSERT ON supplier_ledger_entries
WHEN NOT EXISTS(SELECT 1 FROM supplier_invoices i WHERE i.id=NEW.supplier_invoice_id AND i.branch_id=NEW.branch_id
 AND i.supplier_id=NEW.supplier_id AND i.total_minor=NEW.amount_minor AND i.currency_code=NEW.currency_code)
BEGIN SELECT RAISE(ABORT,'supplier ledger entry must match its posted invoice'); END;
