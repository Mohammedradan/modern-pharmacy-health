export class BranchAccessError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BranchAccessError';
    this.code = code;
  }
}

export function listUserBranches(db, userId) {
  if (!userId) return [];
  return db.prepare(`
    SELECT b.id, b.code, b.name, b.timezone, b.is_default
    FROM branch_users bu
    JOIN branches b ON b.id = bu.branch_id
    WHERE bu.user_id = ? AND bu.is_active = 1 AND b.is_active = 1
    ORDER BY b.is_default DESC, b.code ASC
  `).all(userId);
}

/**
 * The branch every branch-scoped screen should open on: the user's explicit
 * switcher choice first, then their default branch. Both are validated as
 * active memberships so a stale preference can never widen access.
 */
export function resolveActiveBranchId(db, userId) {
  if (!userId) return null;
  const preferred = db.prepare(`
    SELECT p.branch_id AS id
    FROM user_branch_preferences p
    JOIN branches b ON b.id = p.branch_id AND b.is_active = 1
    JOIN branch_users bu ON bu.branch_id = p.branch_id AND bu.user_id = p.user_id AND bu.is_active = 1
    JOIN users u ON u.id = p.user_id AND u.is_active = 1
    WHERE p.user_id = ?
    LIMIT 1
  `).get(userId)?.id;
  if (preferred) return preferred;
  return db.prepare(`
    SELECT b.id
    FROM branches b
    JOIN branch_users bu ON bu.branch_id = b.id
    WHERE bu.user_id = ? AND bu.is_active = 1 AND b.is_active = 1 AND b.is_default = 1
    LIMIT 1
  `).get(userId)?.id ?? null;
}

export function resolveBranchContext(db, { userId, requestedBranchId = null }) {
  if (!userId) throw new BranchAccessError('UNAUTHENTICATED', 'An authenticated user is required.');
  const user = db.prepare('SELECT is_active FROM users WHERE id = ?').get(userId);
  if (!user || user.is_active !== 1) {
    throw new BranchAccessError('USER_INACTIVE', 'The user is not active.');
  }

  const branchId = requestedBranchId ?? resolveActiveBranchId(db, userId);

  if (!branchId) throw new BranchAccessError('BRANCH_REQUIRED', 'No accessible default branch is available.');
  const branch = db.prepare(`
    SELECT b.id, b.code, b.name, b.timezone, b.is_default
    FROM branches b
    JOIN branch_users bu ON bu.branch_id = b.id
    WHERE b.id = ? AND b.is_active = 1 AND bu.user_id = ? AND bu.is_active = 1
  `).get(branchId, userId);

  if (!branch) throw new BranchAccessError('BRANCH_FORBIDDEN', 'The user is not an active member of the requested branch.');
  return branch;
}
