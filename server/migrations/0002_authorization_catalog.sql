-- M2 / 0002: stable permission vocabulary and default role templates.
ALTER TABLE permissions
  ADD COLUMN scope TEXT NOT NULL DEFAULT 'branch'
  CHECK (scope IN ('global', 'branch'));

INSERT INTO roles(id, code, name, is_system, is_active) VALUES
  ('role-owner', 'owner', 'System Owner', 1, 1),
  ('role-branch-manager', 'branch_manager', 'Branch Manager', 1, 1),
  ('role-pharmacist', 'pharmacist', 'Pharmacist', 1, 1),
  ('role-cashier', 'cashier', 'Cashier', 1, 1),
  ('role-inventory-officer', 'inventory_officer', 'Inventory Officer', 1, 1),
  ('role-accountant', 'accountant', 'Accountant', 1, 1),
  ('role-courier', 'courier', 'Courier', 1, 1),
  ('role-support-agent', 'support_agent', 'Support Agent', 1, 1),
  ('role-customer', 'customer', 'Customer', 1, 1)
ON CONFLICT(code) DO UPDATE SET name=excluded.name, is_system=1, is_active=1;

INSERT INTO permissions(id, code, description, scope) VALUES
  ('platform.setup.manage','platform.setup.manage','Manage initial platform setup','global'),
  ('branches.manage','branches.manage','Manage branch configuration','global'),
  ('users.read','users.read','Read authorized users','branch'),
  ('users.manage','users.manage','Create and manage branch users','branch'),
  ('roles.read','roles.read','Read role templates and assignments','branch'),
  ('roles.assign','roles.assign','Assign roles within a branch','branch'),
  ('audit.read','audit.read','Read branch audit records','branch'),
  ('catalog.product.read','catalog.product.read','Read product catalog','branch'),
  ('catalog.product.manage','catalog.product.manage','Manage product master data','branch'),
  ('catalog.price.change','catalog.price.change','Change effective product prices','branch'),
  ('inventory.read','inventory.read','Read branch inventory','branch'),
  ('inventory.receipt.post','inventory.receipt.post','Post goods receipts','branch'),
  ('inventory.count.create','inventory.count.create','Create stock counts','branch'),
  ('inventory.count.approve','inventory.count.approve','Approve stock count variances','branch'),
  ('inventory.adjust','inventory.adjust','Post controlled stock adjustments','branch'),
  ('purchasing.create','purchasing.create','Create purchase documents','branch'),
  ('purchasing.approve','purchasing.approve','Approve purchase documents','branch'),
  ('sales.sale.create','sales.sale.create','Create draft sales','branch'),
  ('sales.sale.post','sales.sale.post','Post sales and invoices','branch'),
  ('sales.discount.override','sales.discount.override','Approve exceptional discounts','branch'),
  ('sales.credit.override','sales.credit.override','Approve customer credit overrides','branch'),
  ('prescriptions.read','prescriptions.read','Read authorized prescriptions','branch'),
  ('prescriptions.review','prescriptions.review','Review prescriptions and restricted items','branch'),
  ('orders.read','orders.read','Read authorized orders','branch'),
  ('orders.review','orders.review','Review and accept orders','branch'),
  ('orders.reservation.manage','orders.reservation.manage','Create and release reservations','branch'),
  ('fulfillment.dispatch','fulfillment.dispatch','Dispatch branch fulfillment','branch'),
  ('fulfillment.deliver.assigned','fulfillment.deliver.assigned','Update assigned deliveries','branch'),
  ('cash.shift.manage','cash.shift.manage','Manage own cash shifts','branch'),
  ('cash.shift.close.any','cash.shift.close.any','Close another cashier shift','branch'),
  ('payments.post','payments.post','Post permitted payments','branch'),
  ('accounting.journal.read','accounting.journal.read','Read accounting journals','branch'),
  ('accounting.journal.post','accounting.journal.post','Post accounting journals','branch'),
  ('returns.inspect','returns.inspect','Inspect returned goods','branch'),
  ('returns.approve','returns.approve','Approve returns and credit notes','branch'),
  ('backup.manage','backup.manage','Run backup and restore operations','global'),
  ('support.manage','support.manage','Manage branch support tickets','branch'),
  ('support.reply','support.reply','Reply to permitted support tickets','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

-- System Owner receives all explicit capabilities. Operational use remains branch-scoped.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.code='owner';

-- Branch Manager: broad branch operations, without platform setup or backup administration.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='branch_manager' AND p.scope='branch'
  AND p.code NOT IN ('accounting.journal.post','backup.manage');

-- Pharmacist: medicine review, prescription access and inventory visibility.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='pharmacist' AND p.code IN (
  'catalog.product.read','inventory.read','prescriptions.read','prescriptions.review',
  'orders.read','orders.review','returns.inspect'
);

-- Cashier: POS and own-shift operations; exceptional approvals are not granted.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='cashier' AND p.code IN (
  'catalog.product.read','inventory.read','sales.sale.create','sales.sale.post',
  'orders.read','orders.reservation.manage','cash.shift.manage','payments.post'
);

-- Inventory Officer: purchasing preparation, receipts and count preparation.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='inventory_officer' AND p.code IN (
  'catalog.product.read','inventory.read','inventory.receipt.post',
  'inventory.count.create','purchasing.create','returns.inspect'
);

-- Accountant: financial read/review and journal posting, not physical stock operations.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='accountant' AND p.code IN (
  'catalog.product.read','inventory.read','purchasing.create','orders.read',
  'sales.sale.create','accounting.journal.read','accounting.journal.post',
  'returns.approve','audit.read'
);

-- Courier: delivery updates only; resource assignment is enforced by service layer.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='courier' AND p.code IN ('fulfillment.deliver.assigned');

-- Support Agent: limited order and ticket workflow.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='support_agent' AND p.code IN ('orders.read','support.manage','support.reply');

-- Customer permissions are intentionally not branch-staff permissions.
