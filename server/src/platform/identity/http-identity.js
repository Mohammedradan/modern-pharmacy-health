import { resolveActiveBranchId } from '../services/branches.js';
import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError, readSessionIdentity } from '../runtime/request-policy.js';
import { assignBranchRole, revokeBranchRole } from './roles.js';
import { addBranchMember, listBranchMembers, setBranchMemberActive } from './branch-memberships.js';
import { setUserActive, AuthenticationError, hashPassword } from '../auth/authentication.js';
import { hasPermission, AuthorizationError } from '../services/authorization.js';
import { readDashboard } from '../services/dashboard.js';
import {
  linkCustomerAccount, revokeCustomerAccountLink, provisionCustomerAccount,
  issueCustomerAccountEnrollment, listBranchCustomersForAccountManagement, CustomerAccountLinkError,
  createManagedCustomer, setCustomerActive, updateManagedCustomer, resetCustomerPassword,
  getBranchCustomerManagementDetails
} from '../customers/accounts.js';
import { getCustomerRegistrationMode, updateCustomerRegistrationMode, listCustomerRegistrationRequests,
        decideCustomerRegistration, setRegisteredCustomerActive, CustomerRegistrationError 
       } from '../customers/registration.js';
function response(status, body) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }, body };
}

/**
 * Minimal branch-scoped identity administration API.
 * Role changes always pass through session, Origin, CSRF, branch-membership and permission checks.
 */

function mapIdentityError(error, onError) {
  if (error instanceof AuthorizationError) {
    return response(403, { error: 'FORBIDDEN', message: 'لا تملك صلاحية تنفيذ هذا الإجراء.' });
  }
  if (error instanceof AuthenticationError) {
    return response(409, { error: error.code, message: 'تعذر إصدار رمز تفعيل الحساب.' });
  }
  if (error instanceof CustomerRegistrationError) {
    const status = error.code === 'REGISTRATION_NOT_FOUND' || error.code === 'APPROVED_CUSTOMER_NOT_FOUND' ? 404 :
      ['REGISTRATION_ALREADY_REVIEWED','INVALID_REGISTRATION_MODE','SETTINGS_CHANGED'].includes(error.code) ? 409 : 400;
    return response(status, { error: error.code, message: 'تعذر تنفيذ إجراء تسجيل العميل.' });
  }
  if (error instanceof CustomerAccountLinkError) {
    const status = error.code === 'ACTIVE_LINK_NOT_FOUND' ? 404 : 409;
    return response(status, { error: error.code, message: error.message });
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    return response(400, { error: 'INVALID_IDENTITY_REQUEST', message: error.message });
  }
  if (error instanceof PlatformPolicyError) {
    return response(error.status, { error: error.code, message: error.message });
  }
  if (error?.code === 'LAST_ACTIVE_SYSTEM_OWNER') return response(409, { error: error.code, message: 'لا يمكن تعطيل آخر مالك نشط للنظام.' });
  if (error?.code === 'LAST_ACTIVE_BRANCH_MEMBER') return response(409, { error: error.code, message: 'لا يمكن تعطيل آخر مستخدم نشط في الفرع.' });
  if (error?.code === 'USER_NOT_FOUND') return response(404, { error: error.code });
  onError(error);
  const message = String(error?.message || '');
  if (/already assigned|already an active member|does not exist|Self-assignment|Self-revocation|System Owner|Role is unavailable|not an active member|Branch is unavailable|Target user is unavailable|last active branch member|membership is unavailable/.test(message)) {
    return response(409, { error: 'IDENTITY_CHANGE_REJECTED', message: 'تعذر تنفيذ تغيير بيانات العضوية أو الدور.' });
  }
  return response(500, { error: 'INTERNAL_ERROR' });
}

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

  return async function handleIdentity({ method, path, headers = {}, body = {}, query = {} }) {
    if (path === '/api/v1/identity/customer-registration-settings' || path === '/api/v1/storefront/registration-settings') {
      if (!['GET','PATCH'].includes(method)) return response(405, { error: 'METHOD_NOT_ALLOWED' });
      try {
        const { identity } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'branches.manage', now: clock().toISOString()
        });
        if (method === 'GET') return response(200, { mode: getCustomerRegistrationMode(db) });
        const result = updateCustomerRegistrationMode(db, {
          actorUserId: identity.userId, mode: body.mode, expectedMode: body.expectedMode,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { result });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const registrationQueue = /^\/api\/v1\/branches\/([^/]+)\/customer-registrations$/.exec(path);
    if (registrationQueue) {
      if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId;
      try { branchId = decodeURIComponent(registrationQueue[1]); }
      catch { return response(400, { error: 'INVALID_BRANCH_ID' }); }
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'customers.account.link', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        const result = listCustomerRegistrationRequests(db, {
          actorUserId: identity.userId, branchId: branch.id,
          status: typeof query.status === 'string' ? query.status : 'pending',
          limit: query.limit === undefined ? 50 : Number(query.limit)
        });
        return response(200, result);
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const registrationDecision = /^\/api\/v1\/branches\/([^/]+)\/customer-registrations\/([^/]+)\/decision$/.exec(path);
    if (registrationDecision) {
      if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, registrationId;
      try { branchId = decodeURIComponent(registrationDecision[1]); registrationId = decodeURIComponent(registrationDecision[2]); }
      catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'customers.account.link', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        const result = decideCustomerRegistration(db, {
          actorUserId: identity.userId, branchId: branch.id, registrationId,
          decision: body.decision, note: body.note,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { result });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const customerAccountStatus = /^\/api\/v1\/branches\/([^/]+)\/customers\/([^/]+)\/account-status$/.exec(path);
    if (customerAccountStatus) {
      if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, customerId;
      try { branchId = decodeURIComponent(customerAccountStatus[1]); customerId = decodeURIComponent(customerAccountStatus[2]); }
      catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'customers.account.link', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        const result = setRegisteredCustomerActive(db, {
          actorUserId: identity.userId, branchId: branch.id, customerId,
          isActive: body.isActive, note: body.note,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { result });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    if (path === '/api/v1/dashboard') {
      if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      try {
        const now = clock().toISOString();
        const { userId } = readSessionIdentity(db, { headers, cookieName, now });
        return response(200, readDashboard(db, { userId, now }));
      } catch (error) { return mapIdentityError(error, onError); }
    }
    if (path === '/api/v1/branches') {
      if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      try {
        const rows = db.prepare('SELECT id,code,name,is_default FROM branches WHERE is_active=1 ORDER BY is_default DESC,name,code').all();
        const branches = [];
        for (const row of rows) {
          try {
            const { identity } = authorizePlatformRequest(db, {
              method, headers, allowedOrigins, cookieName,
              permissionCode: 'customers.account.link', requestedBranchId: row.id,
              now: clock().toISOString()
            });
            const can = permissionCode => hasPermission(db, { userId: identity.userId, branchId: row.id, permissionCode });
            branches.push({
              id: row.id, code: row.code, name: row.name, isDefault: row.is_default === 1,
              canManageAccounts: can('users.account.manage'), canCreate: can('orders.create'),
              canManageStorefront: can('storefront.manage')
            });
          } catch (error) {
            if (!(error instanceof PlatformPolicyError) || error.status !== 403) throw error;
          }
        }
        return response(200, { branches });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const customerDetails = /^\/api\/v1\/branches\/([^/]+)\/customers\/([^/]+)\/details$/.exec(path);
    if (customerDetails) {
      if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, customerId;
      try { branchId = decodeURIComponent(customerDetails[1]); customerId = decodeURIComponent(customerDetails[2]); }
      catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'customers.account.link', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        const result = getBranchCustomerManagementDetails(db, {
          actorUserId: identity.userId, branchId: branch.id, customerId
        });
        if (result && query.finance === '1' && hasPermission(db, {
          userId: identity.userId, branchId: branch.id, permissionCode: 'customer.account.read'
        })) {
          result.accounts = db.prepare(`SELECT a.id,a.currency_code AS currency,c.minor_unit_scale AS scale,
            CAST(a.balance_minor AS TEXT) AS balance,CAST(a.credit_limit_minor AS TEXT) AS creditLimit
            FROM customer_accounts a JOIN currencies c ON c.code=a.currency_code
            WHERE a.branch_id=? AND a.customer_id=? ORDER BY a.currency_code`).all(branch.id, customerId);
          const recent = db.prepare(`SELECT id,entry_type AS type,CAST(amount_minor AS TEXT) AS amount,created_at AS date
            FROM customer_ledger_entries WHERE branch_id=? AND account_id=? ORDER BY created_at DESC,id DESC LIMIT 10`);
          for (const account of result.accounts) account.entries = recent.all(branch.id, account.id);
          // Invoice history for the same branch only; the receipt link is not exposed.
          if (hasPermission(db, {
            userId: identity.userId, branchId: branch.id, permissionCode: 'finance.invoice.read'
          })) {
            result.invoices = db.prepare(`SELECT i.id,i.invoice_number AS invoiceNumber,i.sale_id AS saleId,
              s.sale_number AS saleNumber,i.status,i.settlement_status AS settlementStatus,
              COALESCE(i.issued_at,i.created_at) AS issuedAt,CAST(i.total_minor AS TEXT) AS totalMinor,
              CAST(i.paid_minor AS TEXT) AS paidMinor,CAST(i.credit_minor AS TEXT) AS creditMinor,
              i.currency_code AS currencyCode,i.currency_minor_scale AS scale
              FROM invoices i JOIN sales s ON s.id=i.sale_id AND s.branch_id=i.branch_id
              WHERE i.branch_id=? AND i.customer_id=? ORDER BY i.created_at DESC,i.id DESC LIMIT 10`)
              .all(branch.id, customerId);
          }
        }
        return result ? response(200, result) : response(404, { error: 'CUSTOMER_NOT_FOUND', message: 'العميل غير موجود في الفرع المحدد.' });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const account = /^\/api\/v1\/branches\/([^/]+)\/customers(?:\/([^/]+)(?:\/(status|password))?)?$/.exec(path);
    if (account) {
      const [, branchKey, customerKey, action] = account;
      const allowed = !customerKey ? ['GET', 'POST'] : [action === 'password' ? 'POST' : 'PATCH'];
      if (!allowed.includes(method)) return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, customerId;
      try {
        branchId = decodeURIComponent(branchKey);
        customerId = customerKey && decodeURIComponent(customerKey);
      } catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      try {
        const authorize = () => {
          const context = authorizePlatformRequest(db, {
            method, headers, allowedOrigins, cookieName,
            permissionCode: 'customers.account.link', requestedBranchId: branchId,
            now: clock().toISOString()
          });
          if (method !== 'GET' && body.expectedBranchId !== undefined &&
              (body.expectedBranchId !== branchId || resolveActiveBranchId(db, context.identity.userId) !== branchId)) {
            throw new PlatformPolicyError(409, 'BRANCH_CHANGED', 'تغيّر الفرع النشط. أعد تحميل الدليل.');
          }
          return context;
        };
        const { identity, branch } = authorize();
        const context = {
          actorUserId: identity.userId, branchId: branch.id, customerId,
          requestId: requestId(), now: clock().toISOString(), reauthorize: authorize
        };
        if (method === 'GET') {
          return response(200, listBranchCustomersForAccountManagement(db, {
            ...context, search: query.search ?? '', status: query.status ?? null,
            limit: query.limit === undefined ? 50 : Number(query.limit), afterId: query.afterId ?? null
          }));
        }
        if (customerId && !hasPermission(db, { userId: identity.userId, permissionCode: 'users.account.manage' })) {
          throw new AuthorizationError('FORBIDDEN');
        }
        if (action === 'status') {
          return response(200, { result: setCustomerActive(db, context, body.isActive) });
        }
        if (customerId && !action) {
          return response(200, { result: updateManagedCustomer(db, context, body) });
        }
        // Hash before taking the lock; verify session and grants again at write time.
        const passwordHash = body.password === undefined ? null : await hashPassword(body.password);
        if (action === 'password') {
          return response(200, { result: resetCustomerPassword(db, context, passwordHash) });
        }
        return response(201, { result: createManagedCustomer(db, {
          ...context, displayName: body.displayName, phone: body.phone, passwordHash,
          verificationNote: body.verificationNote
        }) });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const identityPathParts = path.split('/');
    const isCustomerProvision = identityPathParts.length === 8 &&
      identityPathParts[1] === 'api' && identityPathParts[2] === 'v1' &&
      identityPathParts[3] === 'branches' && identityPathParts[5] === 'customers' &&
      identityPathParts[7] === 'account-provision';
    const isCustomerEnrollment = identityPathParts.length === 8 &&
      identityPathParts[1] === 'api' && identityPathParts[2] === 'v1' &&
      identityPathParts[3] === 'branches' && identityPathParts[5] === 'customers' &&
      identityPathParts[7] === 'credential-enrollment';
    if (isCustomerProvision || isCustomerEnrollment) {
      if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, customerId;
      try {
        branchId = decodeURIComponent(identityPathParts[4]);
        customerId = decodeURIComponent(identityPathParts[6]);
      } catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'customers.account.link', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        const request = {
          actorUserId: identity.userId, branchId: branch.id, customerId,
          requestId: requestId(), now: clock().toISOString()
        };
        if (isCustomerProvision) {
          const result = provisionCustomerAccount(db, {
            ...request, verificationNote: body.verificationNote
          });
          return response(result.enrollmentPending ? 202 : result.enrollmentIssued ? 201 : 200, { result });
        }
        const link = db.prepare(`SELECT l.user_id AS userId FROM customer_user_links l
          JOIN customer_branch_access a ON a.customer_id=l.customer_id AND a.branch_id=?
          WHERE l.customer_id=? AND l.revoked_at IS NULL`).get(branch.id, customerId);
        if (!link) throw new CustomerAccountLinkError('ACTIVE_LINK_NOT_FOUND');
        const enrollment = issueCustomerAccountEnrollment(db, {
          ...request, userId: link.userId
        });
        return response(201, { result: { userId: link.userId, ...enrollment } });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    const customerLinkMatch = /^\/api\/v1\/branches\/([^/]+)\/customers\/([^/]+)\/account-link(\/revoke)?$/.exec(path);
    if (customerLinkMatch) {
      if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, customerId;
      try {
        branchId = decodeURIComponent(customerLinkMatch[1]);
        customerId = decodeURIComponent(customerLinkMatch[2]);
      } catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'customers.account.link', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        if (customerLinkMatch[3]) {
          return response(200, { result: revokeCustomerAccountLink(db, {
            actorUserId: identity.userId, branchId: branch.id, customerId,
            reason: body.reason, requestId: requestId(), now: clock().toISOString()
          }) });
        }
        return response(201, { result: linkCustomerAccount(db, {
          actorUserId: identity.userId, branchId: branch.id, customerId,
          userId: body.userId, verificationNote: body.verificationNote,
          requestId: requestId(), now: clock().toISOString()
        }) });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    let accountMatch = /^\/api\/v1\/users\/([^/]+)\/status$/.exec(path);
    if (accountMatch) {
      if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let userId;
      try { userId = decodeURIComponent(accountMatch[1]); }
      catch { return response(400, { error: 'INVALID_USER_ID' }); }
      if (typeof body.isActive !== 'boolean') return response(400, { error: 'INVALID_ACCOUNT_STATUS' });
      try {
        const { identity } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'users.account.manage',
          now: clock().toISOString()
        });
        const result = setUserActive(db, {
          actorUserId: identity.userId, userId,
          isActive: body.isActive, requestId: requestId(),
          now: clock().toISOString()
        });
        return response(200, { success: true, result });
      } catch (error) { return mapIdentityError(error, onError); }
    }
    let match = /^\/api\/v1\/branches\/([^/]+)\/users$/.exec(path);
    if (match) {
      let branchId;
      try { branchId = decodeURIComponent(match[1]); }
      catch { return response(400, { error: 'INVALID_BRANCH_ID' }); }
      try {
        if (method === 'GET') {
          const { identity, branch } = authorizePlatformRequest(db, {
            method, headers, allowedOrigins, cookieName,
            permissionCode: 'users.read', requestedBranchId: branchId,
            now: clock().toISOString()
          });
          return response(200, { success: true,
            users: listBranchMembers(db, { actorUserId: identity.userId, branchId: branch.id }) });
        }
        if (method === 'POST') {
          const { identity, branch } = authorizePlatformRequest(db, {
            method, headers, allowedOrigins, cookieName,
            permissionCode: 'users.manage', requestedBranchId: branchId,
            now: clock().toISOString()
          });
          if (typeof body.userId !== 'string' || !body.userId.trim()) {
            return response(400, { error: 'INVALID_USER_ID' });
          }
          const result = addBranchMember(db, {
            actorUserId: identity.userId, branchId: branch.id,
            targetUserId: body.userId.trim(), requestId: requestId(), now: clock().toISOString()
          });
          return response(200, { success: true, result });
        }
        return response(405, { error: 'METHOD_NOT_ALLOWED' });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    match = /^\/api\/v1\/branches\/([^/]+)\/users\/([^/]+)\/status$/.exec(path);
    if (match) {
      if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
      let branchId, targetUserId;
      try {
        branchId = decodeURIComponent(match[1]);
        targetUserId = decodeURIComponent(match[2]);
      } catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
      if (typeof body.isActive !== 'boolean') return response(400, { error: 'INVALID_MEMBER_STATUS' });
      try {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'users.manage', requestedBranchId: branchId,
          now: clock().toISOString()
        });
        const result = setBranchMemberActive(db, {
          actorUserId: identity.userId, branchId: branch.id, targetUserId,
          isActive: body.isActive, requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { success: true, result });
      } catch (error) { return mapIdentityError(error, onError); }
    }

    match = /^\/api\/v1\/branches\/([^/]+)\/users\/([^/]+)\/roles$/.exec(path);
    if (!match) return response(404, { error: 'NOT_FOUND' });
    if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
    let branchId, targetUserId;
    try {
      branchId = decodeURIComponent(match[1]);
      targetUserId = decodeURIComponent(match[2]);
    } catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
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
        branchId: branch.id, requestId: requestId(), now: clock().toISOString()
      };
      const result = action === 'assign' ? assignBranchRole(db, input) : revokeBranchRole(db, input);
      return response(200, { success: true, result });
    } catch (error) { return mapIdentityError(error, onError); }
  };
}
