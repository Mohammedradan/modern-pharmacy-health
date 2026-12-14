import { authenticateSession, verifyCsrfToken, AuthenticationError } from '../auth/authentication.js';
import { assertPermission, AuthorizationError } from '../services/authorization.js';
import { resolveBranchContext, BranchAccessError } from '../services/branches.js';

export class PlatformPolicyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'PlatformPolicyError';
    this.status = status;
    this.code = code;
  }
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function originAllowed(origin, allowlist) {
  if (typeof origin !== 'string') return false;
  try {
    return new URL(origin).origin === origin && allowlist.includes(origin);
  } catch {
    return false;
  }
}

// Session only; a read model with multiple independently authorized sections
// must still check branch membership and every permission it uses.
export function readSessionIdentity(db, { headers, cookieName, idleLifetimeMs, now, touch = true }) {
  const token = readCookie(headers.cookie, cookieName);
  if (!token) throw new PlatformPolicyError(401, 'UNAUTHENTICATED', 'تسجيل الدخول مطلوب.');
  let identity;
  try {
    identity = authenticateSession(db, { token, now, idleLifetimeMs, touch });
  } catch (error) {
    if (error instanceof AuthenticationError) {
      throw new PlatformPolicyError(401, 'SESSION_INVALID', 'انتهت الجلسة أو لم تعد صالحة.');
    }
    throw error;
  }
  return identity;
}

/**
 * Shared policy gate for future business API handlers.
 * Authentication identity comes only from the verified opaque session cookie.
 * The requested branch is accepted only after active membership resolution.
 * Mutating requests require exact Origin allowlisting and a synchronizer CSRF token.
 * Resource-level checks are mandatory for handlers that access an individual record.
 */
export function authorizePlatformRequest(db, {
  method,
  headers = {},
  allowedOrigins,
  cookieName = '__Host-pharmacy_session',
  permissionCode,
  requestedBranchId = null,
  touch = true,
  idleLifetimeMs = 30 * 60 * 1000,
  resourceCheck = null,
  requireResourceCheck = false,
  now = new Date().toISOString()
}) {
  if (!db || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ||
      !Array.isArray(allowedOrigins) || allowedOrigins.length === 0 ||
      typeof permissionCode !== 'string' || !permissionCode.trim()) {
    throw new TypeError('Database, supported method, origin allowlist and permissionCode are required.');
  }
  if (requireResourceCheck && typeof resourceCheck !== 'function') {
    throw new TypeError('A resource-level authorization callback is required for this operation.');
  }

  const identity = readSessionIdentity(db, { headers, cookieName, idleLifetimeMs, now, touch });

  const mutating = !['GET'].includes(method);
  if (mutating) {
    if (!originAllowed(headers.origin, allowedOrigins)) {
      throw new PlatformPolicyError(403, 'ORIGIN_REJECTED', 'مصدر الطلب غير مسموح.');
    }
    if (!verifyCsrfToken(db, {
      sessionId: identity.sessionId,
      csrfToken: headers['x-csrf-token']
    })) {
      throw new PlatformPolicyError(403, 'CSRF_REJECTED', 'رمز حماية الطلب غير صالح.');
    }
  }

  let branch = null;
  try {
    if (requestedBranchId !== null || permissionScope(db, permissionCode) === 'branch') {
      branch = resolveBranchContext(db, {
        userId: identity.userId,
        requestedBranchId
      });
    }
    assertPermission(db, {
      userId: identity.userId,
      permissionCode,
      branchId: branch?.id ?? null
    });
  } catch (error) {
    if (error instanceof BranchAccessError) {
      throw new PlatformPolicyError(403, error.code, 'لا تملك صلاحية الوصول إلى هذا الفرع.');
    }
    if (error instanceof AuthorizationError) {
      throw new PlatformPolicyError(403, 'FORBIDDEN', 'لا تملك صلاحية تنفيذ هذا الإجراء.');
    }
    throw error;
  }

  // Optional preconditions for private workspaces, never a source of identity or access.
  if ((headers['x-expected-viewer'] !== undefined && headers['x-expected-viewer'] !== identity.userId) ||
      (headers['x-expected-branch'] !== undefined && headers['x-expected-branch'] !== branch?.id)) {
    throw new PlatformPolicyError(409, 'CONTEXT_CHANGED', 'تغيّر الحساب أو الفرع. أعد تحميل الصفحة.');
  }

  if (typeof resourceCheck === 'function') {
    let allowed = false;
    try {
      allowed = resourceCheck({
        db, userId: identity.userId, branchId: branch?.id ?? null,
        method, permissionCode
      }) === true;
    } catch {
      allowed = false;
    }
    if (!allowed) throw new PlatformPolicyError(404, 'RESOURCE_NOT_FOUND', 'السجل غير موجود أو غير متاح لك.');
  }

  return { identity, branch };
}

function permissionScope(db, permissionCode) {
  const row = db.prepare('SELECT scope FROM permissions WHERE code = ?').get(permissionCode);
  if (!row) throw new PlatformPolicyError(403, 'FORBIDDEN', 'لا تملك صلاحية تنفيذ هذا الإجراء.');
  return row.scope;
}
