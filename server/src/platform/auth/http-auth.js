import { resolveActiveBranchId } from '../services/branches.js';
import { createHmac, randomUUID } from 'node:crypto';
import {
  authenticatePassword, authenticateSession, consumeCredentialEnrollment, createSession, revokeSession,
  rotateSession, verifyCsrfToken, AuthenticationError, changeOwnPassword, loginIdentifier, resolveAccountIdentifier
} from './authentication.js';
import { appendAuditEvent } from '../services/audit.js';
import { registerStorefrontCustomer, normalizeYemeniPhone, CustomerRegistrationError } from '../customers/registration.js';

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
function safeJsonArray(text) {
  try { const parsed = JSON.parse(text ?? '[]'); return Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string') : []; }
  catch { return []; }
}

function publicError() {
  return response(401, { error: 'INVALID_CREDENTIALS', message: 'بيانات الدخول غير صحيحة.' });
}

// Navigation hints for the signed-in user only. Business endpoints still authorize
// every request independently. Catalog, stock, purchasing, staff, orders, delivery, sales, reports and accounting follow the active branch. Most
// other hints use the default branch; account management has its own picker.
function sessionNavigation(db, userId) {
  const rows = db.prepare(`
    SELECT DISTINCT r.code AS role, p.code AS permission
    FROM user_roles ur
    JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
    LEFT JOIN branch_users bu ON bu.user_id = ur.user_id AND bu.is_active = 1
      AND (ur.branch_id IS NULL OR ur.branch_id = bu.branch_id)
    LEFT JOIN branches b ON b.id = bu.branch_id AND b.is_active = 1
    LEFT JOIN role_permissions rp ON rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id AND (
      (p.scope = 'global' AND ur.branch_id IS NULL AND p.code IN (
        'customer.self.read', 'users.account.manage', 'branches.manage', 'roles.manage',
        'categories.manage', 'entities.manage', 'offers.publish', 'orders_plan.manage'
      )) OR
      (p.scope = 'branch' AND b.id IS NOT NULL AND p.code = 'customers.account.link') OR
      (p.scope = 'branch' AND b.id = ? AND p.code IN (
        'settings.manage', 'audit.read', 'storefront.manage',
        'support.manage', 'support.reply',
        'prescriptions.read', 'prescriptions.review', 'treatment_requests.read', 'treatment_requests.review',
        'reports.read', 'accounting.account.read', 'accounting.journal.read', 'accounting.reconcile',
        'accounting.period.read', 'accounting.period.manage', 'accounting.period.close', 'accounting.period.reopen',
        'inventory.receipt.post',
        'purchasing.invoice.read',
        'purchasing.invoice.post', 'purchasing.payment.read', 'purchasing.payment.post',
        'purchasing.return.read', 'purchasing.return.post',
        'orders.read', 'orders.review', 'orders.approve', 'fulfillment.dispatch', 'fulfillment.deliver.assigned',
        'partner_requests.route',
        'users.read', 'users.manage', 'roles.read', 'roles.assign',
        'inventory.read', 'inventory.adjust', 'purchasing.supplier.read', 'purchasing.supplier.manage',
        'catalog.product.read', 'catalog.product.manage', 'catalog.price.change',
        'customer.account.read', 'cash.shift.read', 'cash.shift.open', 'cash.shift.close', 'cash.shift.close.any',
        'sales.sale.read', 'sales.sale.create', 'sales.sale.post', 'finance.invoice.read', 'finance.invoice.issue'
      )) OR
      (p.scope = 'branch' AND b.is_default = 1 AND p.code IN (
        'orders.create'
      ))
    )
    WHERE ur.user_id = ? AND (ur.branch_id IS NULL OR b.id IS NOT NULL)
    ORDER BY r.code, p.code
  `).all(resolveActiveBranchId(db, userId), userId);
  return {
    roles: [...new Set(rows.map(row => row.role))],
    permissions: [...new Set(rows.map(row => row.permission).filter(Boolean))]
  };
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
  const csrfCookieName = secureCookies ? '__Host-pharmacy_csrf' : 'pharmacy_csrf';
  const cookieBase = `${cookieName}=; Path=/; HttpOnly; SameSite=Lax${secureCookies ? '; Secure' : ''}`;
  const csrfCookieBase = `${csrfCookieName}=; Path=/; SameSite=Lax${secureCookies ? '; Secure' : ''}`;
  const sessionCookies = (token, csrfToken, maxAge) => [
    `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`,
    `${csrfCookieName}=${csrfToken}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`
  ];
  const clearSessionCookies = () => [cookieBase + '; Max-Age=0', csrfCookieBase + '; Max-Age=0'];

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
      const userId = typeof body.userId === 'string' ? body.userId :
        typeof body.identifier === 'string' && body.identifier.trim() && body.identifier.length <= 254
          ? resolveAccountIdentifier(db, body.identifier) : null;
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
        return response(201, {
          authenticated: true, csrfToken: session.csrfToken,
          expiresAt: session.expiresAt
        }, { 'set-cookie': sessionCookies(session.token, session.csrfToken, maxAge) });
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

    if (method === 'POST' && path === '/api/v1/auth/register') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const allowedFields = new Set(['displayName','phone','email','password','branchId']);
      if (Object.keys(body).some(key => !allowedFields.has(key))) {
        return response(400, { error: 'INVALID_REGISTRATION', message: 'بيانات التسجيل غير صالحة.' });
      }
      const normalizedPhone = normalizeYemeniPhone(body.phone);
      const identifier = normalizedPhone || String(body.phone || '').trim().slice(0, 64);
      const identifierHash = digest(throttleSecret, 'register:' + identifier);
      const sourceHash = digest(throttleSecret, 'register-source:' + String(remoteAddress).slice(0, 128));
      const since = new Date(nowMs() - policy.windowMs).toISOString();
      const attempts = db.prepare(`SELECT
        (SELECT count(*) FROM customer_registration_attempts WHERE identifier_hash=? AND attempted_at>?) AS by_identifier,
        (SELECT count(*) FROM customer_registration_attempts WHERE source_hash=? AND attempted_at>?) AS by_source`)
        .get(identifierHash, since, sourceHash, since);
      if (attempts.by_identifier >= policy.identifierMax || attempts.by_source >= policy.sourceMax) {
        return response(429, { error: 'REGISTRATION_THROTTLED', message: 'محاولات التسجيل كثيرة. حاول لاحقاً.' },
          { 'retry-after': String(Math.ceil(policy.windowMs / 1000)) });
      }
      db.prepare('DELETE FROM customer_registration_attempts WHERE attempted_at<=?').run(since);
      db.prepare('INSERT INTO customer_registration_attempts(id,identifier_hash,source_hash,attempted_at) VALUES(?,?,?,?)')
        .run(randomUUID(), identifierHash, sourceHash, now);
      try {
        const result = await registerStorefrontCustomer(db, {
          displayName: body.displayName, phone: body.phone, email: body.email,
          password: body.password, branchId: body.branchId, requestId: reqId, now
        });
        if (!result.authenticated) {
          return response(202, { authenticated: false, approvalRequired: true,
            registrationStatus: 'pending', message: 'تم استلام طلب التسجيل وهو بانتظار موافقة الإدارة.' });
        }
        const session = createSession(db, {
          userId: result.userId, now, absoluteLifetimeMs: policy.absoluteLifetimeMs,
          idleLifetimeMs: policy.idleLifetimeMs
        });
        appendAuditEvent(db, {
          actorUserId: result.userId, branchId: result.branchId,
          action: 'auth.customer_registration.session_started', entityType: 'session',
          entityId: session.sessionId, requestId: reqId, occurredAt: now
        });
        const maxAge = Math.floor(policy.absoluteLifetimeMs / 1000);
        return response(201, { authenticated: true, csrfToken: session.csrfToken,
          expiresAt: session.expiresAt }, {
          'set-cookie': sessionCookies(session.token, session.csrfToken, maxAge)
        });
      } catch (error) {
        if (error instanceof CustomerRegistrationError) {
          const status = error.code === 'REGISTRATION_DISABLED' ? 403 :
            ['ACCOUNT_ALREADY_EXISTS','CUSTOMER_ALREADY_EXISTS'].includes(error.code) ? 409 : 400;
          return response(status, { error: error.code, message: 'تعذر إكمال التسجيل. تحقق من البيانات أو تواصل مع الصيدلية.' });
        }
        if (error instanceof TypeError) return response(400, { error: 'INVALID_REGISTRATION' });
        throw error;
      }
    }

    if (method === 'POST' && path === '/api/v1/auth/login') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!identifier || !password || identifier.length > 254 || password.length > 1024) return publicError();
      const identifierHash = digest(throttleSecret, loginIdentifier(identifier));
      const sourceHash = digest(throttleSecret, String(remoteAddress).slice(0, 128));
      if (throttleState(identifierHash, sourceHash, now).blocked) {
        // Do not append blocked requests: otherwise each retry extends the rolling lockout window.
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
        return response(200, {
          authenticated: true,
          csrfToken: session.csrfToken,
          expiresAt: session.expiresAt
        }, { 'set-cookie': sessionCookies(session.token, session.csrfToken, maxAge) });
      } catch (error) {
        if (!(error instanceof AuthenticationError) || error.code !== 'INVALID_CREDENTIALS') throw error;
        recordAttempt(identifierHash, sourceHash, false, now);
        return publicError();
      }
    }

    if (method === 'POST' && path === '/api/v1/auth/password') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const current = sessionFrom(headers, now, { touch: false });
      if (!current) return response(401, { error: 'SESSION_INVALID' });
      const { sessionId, userId } = current.identity;
      if (!verifyCsrfToken(db, { sessionId, csrfToken: headers['x-csrf-token'] })) {
        return response(403, { error: 'CSRF_REJECTED', message: 'رمز حماية الطلب غير صالح.' });
      }
      const { currentPassword, password } = body;
      if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 1024 ||
          typeof password !== 'string' || password.length < 12 || password.length > 1024 || password === currentPassword) {
        return response(400, { error: 'INVALID_PASSWORD', message: 'اختر كلمة مرور جديدة مختلفة من 12 حرفاً على الأقل.' });
      }
      const identifierHash = digest(throttleSecret, 'change:' + userId);
      const sourceHash = digest(throttleSecret, String(remoteAddress).slice(0, 128));
      if (throttleState(identifierHash, sourceHash, now).blocked) {
        return response(429, { error: 'LOGIN_THROTTLED', message: 'عدد المحاولات كبير. حاول لاحقاً.' });
      }
      try {
        await changeOwnPassword(db, { userId, currentPassword, password, now, authorize() {
          if (sessionFrom(headers, nowIso(), { touch: false })?.identity.sessionId !== sessionId) {
            throw new AuthenticationError('SESSION_INVALID');
          }
        } });
        return response(200, { changed: true }, { 'set-cookie': clearSessionCookies() });
      } catch (error) {
        if (error.code === 'SESSION_INVALID') return response(401, { error: error.code });
        if (error.code !== 'CURRENT_PASSWORD_INVALID') throw error;
        recordAttempt(identifierHash, sourceHash, false, now);
        return response(403, { error: error.code, message: 'كلمة المرور الحالية غير صحيحة.' });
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
      return response(200, {
        authenticated: true, csrfToken: rotated.csrfToken,
        expiresAt: rotated.expiresAt
      }, { 'set-cookie': sessionCookies(rotated.token, rotated.csrfToken, maxAge) });
    }

    if (method === 'POST' && path === '/api/v1/auth/logout') {
      const rejected = requireOrigin(headers);
      if (rejected) return rejected;
      const current = sessionFrom(headers, now, { touch: false });
      if (!current) return response(204, null, { 'set-cookie': clearSessionCookies() });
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
      return response(204, null, { 'set-cookie': clearSessionCookies() });
    }

    if (method === 'GET' && path === '/api/v1/auth/session') {
      const current = sessionFrom(headers, now);
      if (!current) return response(200, { authenticated: false });
      const user = db.prepare('SELECT id,display_name,phone,email FROM users WHERE id = ? AND is_active = 1')
        .get(current.identity.userId);
      if (!user) return response(200, { authenticated: false });
      const entityRow = db.prepare(`SELECT p.id AS profile_id, p.category_code, p.status, p.business_name,
        c.name_ar AS category_name, c.default_landing_route, c.enabled_modules, c.theme_accent, c.icon
        FROM entity_profiles p JOIN entity_categories c ON c.code = p.category_code WHERE p.user_id = ?`)
        .get(user.id);
      let entity = null;
      if (entityRow) {
        entity = {
          profileId: entityRow.profile_id,
          categoryCode: entityRow.category_code,
          categoryName: entityRow.category_name,
          status: entityRow.status,
          businessName: entityRow.business_name,
          landingRoute: entityRow.default_landing_route,
          enabledModules: safeJsonArray(entityRow.enabled_modules),
          themeAccent: entityRow.theme_accent,
          icon: entityRow.icon
        };
      }
      return response(200, { authenticated: true, user: { ...user, ...sessionNavigation(db, user.id), entity } });
    }

    return response(404, { error: 'NOT_FOUND' });
  };
}

