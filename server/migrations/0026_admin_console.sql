-- M10 / 0026: executive admin console — branch working hours, per-user active branch,
-- storefront order controls on orders, audit indexes and admin console permissions.

ALTER TABLE branches ADD COLUMN hours_text TEXT;

-- Checkout controls applied to storefront orders (fee and tax are stored on the order).
ALTER TABLE orders ADD COLUMN delivery_fee_minor INTEGER NOT NULL DEFAULT 0
  CHECK (delivery_fee_minor >= 0);
ALTER TABLE orders ADD COLUMN tax_minor INTEGER NOT NULL DEFAULT 0
  CHECK (tax_minor >= 0);

-- Active branch switcher state for each signed-in staff user.
CREATE TABLE user_branch_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX audit_logs_actor_time ON audit_logs(actor_user_id, occurred_at);
CREATE INDEX audit_logs_action_time ON audit_logs(action, occurred_at);

INSERT INTO permissions(id, code, description, scope) VALUES
  ('reports-read', 'reports.read', 'Read branch reporting and analytics', 'branch'),
  ('settings-manage', 'settings.manage', 'Manage store and platform settings', 'branch'),
  ('roles-manage', 'roles.manage', 'Manage role permission templates', 'global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

-- System Owner receives every new capability through its global and branch assignments.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='owner' AND p.code IN ('reports.read', 'settings.manage', 'roles.manage');

-- Branch managers run their branch: reporting and store settings, never role templates.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='branch_manager' AND p.code IN ('reports.read', 'settings.manage');

-- Accountants read reports only.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='accountant' AND p.code='reports.read';
