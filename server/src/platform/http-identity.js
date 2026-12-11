import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError } from './request-policy.js';
import { assignBranchRole, revokeBranchRole } from './roles.js';

function response(status, body) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }, body };
}

/**
 * Minimal branch-scoped identity administration API.
 * Role changes always pass through session, Origin, CSRF, branch-membership and permission checks.
 */
export function createIdentityHttpHandlers(db, {
  allowedOrigins,
  secureCookies = true,
  clock = () => new Date(),
  requestId = () => randomUUID(),
  onError = () => {}
}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  const cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session';

  return async function handleIdentity({ method, path, headers = {}, body = {} }) {
    const match = /^\/api\/v1\/branches\/([^/]+)\/users\/([^/]+)\/roles$/.exec(path);
    if (!match) return response(404, { error: 'NOT_FOUND' });
    if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
    const branchId = decodeURIComponent(match[1]);
    const targetUserId = decodeURIComponent(match[2]);
    const roleCode = typeof body.roleCode === 'string' ? body.roleCode.trim() : '';
    const action = body.action;
    if (!branchId || !targetUserId || !roleCode || !['assign', 'revoke'].includes(action)) {
      return response(400, { error: 'INVALID_ROLE_REQUEST' });
    }

    try {
      const { identity, branch } = authorizePlatformRequest(db, {
        method, headers, allowedOrigins, cookieName,
        permissionCode: 'roles.assign', requestedBranchId: branchId,
        now: clock().toISOString()
      });
      const input = {
        actorUserId: identity.userId, targetUserId, roleCode,
        branchId: branch.id, requestId: requestId()
      };
      const result = action === 'assign'
        ? assignBranchRole(db, input)
        : revokeBranchRole(db, input);
      return response(200, { success: true, result });
    } catch (error) {
      if (error instanceof PlatformPolicyError) {
        return response(error.status, { error: error.code, message: error.message });
      }
      onError(error);
      const message = String(error?.message || '');
      if (/already assigned|does not exist|Self-assignment|Self-revocation|System Owner|Role is unavailable|not an active member/.test(message)) {
        return response(409, { error: 'ROLE_CHANGE_REJECTED', message: 'تعذر تنفيذ تغيير الدور المطلوب.' });
      }
      return response(500, { error: 'INTERNAL_ERROR' });
    }
  };
}
