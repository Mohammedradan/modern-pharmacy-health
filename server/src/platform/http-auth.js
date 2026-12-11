import { createHmac, randomUUID } from 'node:crypto';
import {
  authenticatePassword, authenticateSession, consumeCredentialEnrollment, createSession, revokeSession,
  revokeUserSessions, rotateSession, verifyCsrfToken, AuthenticationError
} from './authentication.js';
import { appendAuditEvent } from './audit.js';

const DEFAULT_LIMITS = Object.freeze({
  windowMs: 15 * 60 * 1000,
  identifierMax: 8,
  sourceMax: 30,
  absoluteLifetimeMs: 12 * 60 * 60 * 1000,
  idleLifetimeMs: 30 * 60 * 1000
});

function digest(secret, value) {
  return createHmac('sha256', secret).update(value).digest('hex');
}
function cookieValue(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}
function validOrigin(origin, allowedOrigins) {
  if (typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin && allowedOrigins.has(origin);
  } catch { return false; }
}
function response(status, body, headers = {}) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers }, body };
}
function publicError() {
  return response(401, { error: 'INVALID_CREDENTIALS', message: 'بيانات الدخول غير صحيحة.' });
}

/**
 * Versioned-platform authentication handlers. The legacy server does not import this module.
 * Callers must pass a trusted, normalized client address and a configured HMAC secret.
 */
export function createAuthHttpHandlers(db, {
  allowedOrigins,
  throttleSecret,
  secureCookies = true,
  cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session',
  limits = {},
  clock = () => new Date(),
  requestId = () => randomUUID()
}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  if (typeof throttleSecret !== 'string' || throttleSecret.length < 32) {
    throw new TypeError('A random throttleSecret of at least 32 characters is required.');
  }
  if (secureCookies && !cookieName.startsWith('__Host-')) {
    throw new TypeError('Secure production cookies must use the __Host- prefix.');
  }
  const origins = new Set(allowedOrigins);
  const policy = { ...DEFAULT_LIMITS, ...limits };
  const nowIso = () => clock().toISOString();
  const nowMs = () => clock().getTime();
  const cookieBase = `${cookieName}=; Path=/; HttpOnly; SameSite=Lax${secureCookies ? '; Secure' : ''}`;

  function requireOrigin(headers) {
    if (!validOrigin(headers.origin, origins)) {
      return response(403, { error: 'ORIGIN_REJECTED', message: 'مصدر الطلب غير مسموح.' });
    }
    return null;
  }
  function sessionFrom(headers, now, { touch = true } = {}) {
    const token = cookieValue(headers.cookie, cookieName);
    if (!token) return null;
    try {
      return { token, identity: authenticateSession(db, { token, now, touch, idleLifetimeMs: policy.idleLifetimeMs }) };
    } catch { return null; }
  }
  function throttleState(identifierHash, sourceHash, now) {
    const since = new Date(nowMs() - policy.windowMs).toISOString();
    const identifierCount = db.prepare(`SELECT count(*) AS count FROM login_attempts
      WHERE identifier_hash = ? AND attempted_at > ? AND succeeded = 0`).get(identifierHash, since).count;
    const sourceCount = db.prepare(`SELECT count(*) AS count FROM login_attempts
      WHERE source_hash = ? AND attempted_at > ? AND succeeded = 0`).get(sourceHash, since).count;
    return { blocked: identifierCount >= policy.identifierMax || sourceCount >= policy.sourceMax };
  }
  function recordAttempt(identifierHash, sourceHash, succeeded, now) {
    const cutoff = new Date(nowMs() - policy.windowMs).toISOString();
    db.prepare('DELETE FROM login_attempts WHERE attempted_at <= ?').run(cutoff);
    db.prepare(`INSERT INTO login_attempts(id,identifier_hash,source_hash,attempted_at,succeeded)
      VALUES(?,?,?,?,?)`).run(randomUUID(), identifierHash, sourceHash, now, succeeded ? 1 : 0);
  }

  return async function handle({ method, path, headers = {}, body = {}, remoteAddress = 'unknown' }) {
    const now = nowIso();
    const reqId = requestId();
    if (method === 'POST' && path === '/api/v1/auth/enroll') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const userId = typeof body.userId === 'string' ? body.userId : '';
      const enrollmentToken = typeof body.enrollmentToken === 'string' ? body.enrollmentToken : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!userId || !enrollmentToken || password.length < 12 || password.length > 1024) {
        return response(400, { error: 'ENROLLMENT_INVALID', message: 'تعذر إكمال إعداد الحساب.' });
      }
      try {
        await consumeCredentialEnrollment(db, { userId, enrollmentToken, password, now });
        const session = createSession(db, {
          userId, now, absoluteLifetimeMs: policy.absoluteLifetimeMs,
          idleLifetimeMs: policy.idleLifetimeMs
        });
        appendAuditEvent(db, {
          actorUserId: userId, action: 'auth.enrollment.complete',
          entityType: 'session', entityId: session.sessionId,
          requestId: reqId, occurredAt: now
        });
        const maxAge = Math.floor(policy.absoluteLifetimeMs / 1000);
        const setCookie = `${cookieName}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
        return response(201, {
          authenticated: true, csrfToken: session.csrfToken,
          expiresAt: session.expiresAt
        }, { 'set-cookie': setCookie });
      } catch (error) {
        if (error instanceof AuthenticationError && error.code === 'ENROLLMENT_INVALID') {
          return response(400, { error: 'ENROLLMENT_INVALID', message: 'تعذر إكمال إعداد الحساب.' });
        }
        if (error instanceof TypeError) {
          return response(400, { error: 'ENROLLMENT_INVALID', message: 'تعذر إكمال إعداد الحساب.' });
        }
        throw error;
      }
    }

    if (method === 'POST' && path === '/api/v1/auth/login') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!identifier || !password || identifier.length > 254 || password.length > 1024) return publicError();
      const identifierHash = digest(throttleSecret, identifier);
      const sourceHash = digest(throttleSecret, String(remoteAddress).slice(0, 128));
      if (throttleState(identifierHash, sourceHash, now).blocked) {
        recordAttempt(identifierHash, sourceHash, false, now);
        return response(429, { error: 'LOGIN_THROTTLED', message: 'تعذر تسجيل الدخول مؤقتاً. حاول لاحقاً.' }, { 'retry-after': String(Math.ceil(policy.windowMs / 1000)) });
      }
      try {
        const { userId } = await authenticatePassword(db, { identifier, password, now });
        recordAttempt(identifierHash, sourceHash, true, now);
        const session = createSession(db, {
          userId, now, absoluteLifetimeMs: policy.absoluteLifetimeMs,
          idleLifetimeMs: policy.idleLifetimeMs
        });
        appendAuditEvent(db, {
          actorUserId: userId, action: 'auth.login', entityType: 'session',
          entityId: session.sessionId, requestId: reqId, occurredAt: now
        });
        const maxAge = Math.floor(policy.absoluteLifetimeMs / 1000);
        const setCookie = `${cookieName}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
        return response(200, {
          authenticated: true,
          csrfToken: session.csrfToken,
          expiresAt: session.expiresAt
        }, { 'set-cookie': setCookie });
      } catch (error) {
        if (!(error instanceof AuthenticationError) || error.code !== 'INVALID_CREDENTIALS') throw error;
        recordAttempt(identifierHash, sourceHash, false, now);
        return publicError();
      }
    }

    if (method === 'POST' && path === '/api/v1/auth/refresh') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const current = sessionFrom(headers, now, { touch: false });
      if (!current) return response(401, { error: 'SESSION_INVALID' });
      if (!verifyCsrfToken(db, {
        sessionId: current.identity.sessionId,
        csrfToken: headers['x-csrf-token']
      })) {
        return response(403, { error: 'CSRF_REJECTED', message: 'رمز حماية الطلب غير صالح.' });
      }
      const rotated = rotateSession(db, {
        token: current.token, now, idleLifetimeMs: policy.idleLifetimeMs
      });
      appendAuditEvent(db, {
        actorUserId: rotated.userId, action: 'auth.session.rotate',
        entityType: 'session', entityId: rotated.sessionId,
        requestId: reqId, occurredAt: now
      });
      const maxAge = Math.max(0, Math.floor((Date.parse(rotated.expiresAt) - Date.parse(now)) / 1000));
      const setCookie = `${cookieName}=${rotated.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
      return response(200, {
        authenticated: true, csrfToken: rotated.csrfToken,
        expiresAt: rotated.expiresAt
      }, { 'set-cookie': setCookie });
    }

    if (method === 'POST' && path === '/api/v1/auth/logout') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const current = sessionFrom(headers, now, { touch: false });
      if (!current) return response(204, null, { 'set-cookie': cookieBase + '; Max-Age=0' });
      const csrf = headers['x-csrf-token'];
      if (!verifyCsrfToken(db, { sessionId: current.identity.sessionId, csrfToken: csrf })) {
        return response(403, { error: 'CSRF_REJECTED', message: 'رمز حماية الطلب غير صالح.' });
      }
      revokeSession(db, { sessionId: current.identity.sessionId, now });
      appendAuditEvent(db, {
        actorUserId: current.identity.userId, action: 'auth.logout',
        entityType: 'session', entityId: current.identity.sessionId,
        requestId: reqId, occurredAt: now
      });
      return response(204, null, { 'set-cookie': cookieBase + '; Max-Age=0' });
    }

    if (method === 'GET' && path === '/api/v1/auth/session') {
      const current = sessionFrom(headers, now);
      if (!current) return response(200, { authenticated: false });
      const user = db.prepare('SELECT id,display_name,phone,email FROM users WHERE id = ? AND is_active = 1')
        .get(current.identity.userId);
      if (!user) return response(200, { authenticated: false });
      return response(200, { authenticated: true, user });
    }

    return response(404, { error: 'NOT_FOUND' });
  };
}

/**
 * Deactivation is a single transaction: access is disabled and every live session is revoked.
 * The caller supplies an authorization callback backed by the active session and permission model.
 */
export function setUserActive(db, {
  actorUserId, targetUserId, active, authorize, reason,
  now = new Date().toISOString(), requestId = randomUUID()
}) {
  if (typeof active !== 'boolean' || !actorUserId || !targetUserId || typeof authorize !== 'function') {
    throw new TypeError('Actor, target, boolean active state and authorization callback are required.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    authorize({ actorUserId, targetUserId, action: active ? 'activate' : 'deactivate' });
    const target = db.prepare('SELECT id,is_active FROM users WHERE id = ?').get(targetUserId);
    if (!target) throw new AuthenticationError('USER_NOT_FOUND', 'User does not exist.');
    db.prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?')
      .run(active ? 1 : 0, now, targetUserId);
    const revokedSessions = active ? 0 : revokeUserSessions(db, { userId: targetUserId, now });
    appendAuditEvent(db, {
      actorUserId, action: active ? 'user.activate' : 'user.deactivate',
      entityType: 'user', entityId: targetUserId,
      before: { isActive: target.is_active === 1 },
      after: { isActive: active, revokedSessions },
      reason, requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { userId: targetUserId, active, revokedSessions };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
