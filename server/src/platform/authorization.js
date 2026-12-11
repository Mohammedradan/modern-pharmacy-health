export class AuthorizationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
  }
}

/**
 * Checks an authenticated user's permission.
 * The caller must derive userId from a verified server-side session, never from request JSON.
 */
export function hasPermission(db, { userId, permissionCode, branchId = null }) {
  if (!userId || !permissionCode) return false;

  const user = db.prepare('SELECT is_active FROM users WHERE id = ?').get(userId);
  if (!user || user.is_active !== 1) return false;

  const permission = db.prepare('SELECT id, scope FROM permissions WHERE code = ?').get(permissionCode);
  if (!permission) return false;

  if (permission.scope === 'global') {
    return db.prepare(`
      SELECT 1
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
      JOIN role_permissions rp ON rp.role_id = r.id
      WHERE ur.user_id = ?
        AND ur.branch_id IS NULL
        AND rp.permission_id = ?
      LIMIT 1
    `).get(userId, permission.id) !== undefined;
  }

  if (!branchId) return false;
  const membership = db.prepare(`
    SELECT 1 FROM branch_users
    WHERE user_id = ? AND branch_id = ? AND is_active = 1
  `).get(userId, branchId);
  if (!membership) return false;

  return db.prepare(`
    SELECT 1
    FROM user_roles ur
    JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
    JOIN role_permissions rp ON rp.role_id = r.id
    WHERE ur.user_id = ?
      AND (ur.branch_id = ? OR ur.branch_id IS NULL)
      AND rp.permission_id = ?
    LIMIT 1
  `).get(userId, branchId, permission.id) !== undefined;
}

export function assertPermission(db, input) {
  if (!hasPermission(db, input)) {
    throw new AuthorizationError('FORBIDDEN', 'The requested action is not permitted in this scope.');
  }
  return true;
}
