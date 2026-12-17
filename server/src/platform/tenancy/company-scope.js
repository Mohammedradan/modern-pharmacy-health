import { AuthorizationError, hasPermission } from '../services/authorization.js';

/**
 * Foundation for future tenant-aware services, NOT an HTTP isolation layer.
 * All values must come from a verified session and trusted server context.
 * Invoke and use the result inside the same transaction as the protected work.
 * Existing handlers do not call this function and remain single-tenant only.
 */
export function assertCompanyBranchPermission(db, { userId, companyId, branchId, permissionCode } = {}) {
  const deny = () => { throw new AuthorizationError('FORBIDDEN', 'The requested action is not permitted in this scope.'); };
  if (![userId, companyId, branchId, permissionCode].every(value => typeof value === 'string' && value.trim())) deny();

  // A global platform grant must not be treated as a tenant-scoped permission.
  const permission = db.prepare('SELECT scope FROM permissions WHERE code=?').get(permissionCode);
  if (permission?.scope !== 'branch') deny();
  const scope = db.prepare(`SELECT 1 FROM tenant_companies c
    JOIN tenant_company_branches cb ON cb.company_id=c.id
    JOIN branches b ON b.id=cb.branch_id AND b.is_active=1
    JOIN tenant_company_members cm ON cm.company_id=c.id AND cm.user_id=? AND cm.is_active=1
    JOIN users u ON u.id=cm.user_id AND u.is_active=1
    JOIN branch_users bu ON bu.user_id=u.id AND bu.branch_id=b.id AND bu.is_active=1
    WHERE c.id=? AND c.is_active=1 AND b.id=?`).get(userId, companyId, branchId);
  if (!scope || !hasPermission(db, { userId, branchId, permissionCode })) deny();
  return { companyId, branchId };
}
