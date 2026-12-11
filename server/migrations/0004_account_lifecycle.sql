-- M2 / 0004: global account lifecycle permission.
INSERT INTO permissions(id, code, description, scope)
VALUES ('users-account-manage', 'users.account.manage', 'Activate and deactivate platform user accounts', 'global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description, scope=excluded.scope;

-- Only the global System Owner may manage account-wide activation.
INSERT OR IGNORE INTO role_permissions(role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE r.code='owner' AND p.code='users.account.manage';
