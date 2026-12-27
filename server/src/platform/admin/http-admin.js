import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError, readSessionIdentity } from '../runtime/request-policy.js';
import { verifyCsrfToken } from '../auth/authentication.js';
import { appendAuditEvent } from '../services/audit.js';
import { listUserBranches, resolveActiveBranchId } from '../services/branches.js';
import { AuthorizationError, hasPermission } from '../services/authorization.js';
import { listStaff, createStaffUser, updateStaffUser, resetStaffPassword,
         readRolesMatrix, updateRolePermissions, StaffAdminError } from './staff-admin.js';
import { listBranchesAdmin, createBranch, updateBranch, BranchAdminError } from './branches-admin.js';
import { listAuditLogs, AuditViewError } from './audit-view.js';
import { runReport, getReportsDashboard, reportCsvRows, toCsv, ReportError, REPORT_TABS } from '../services/reports.js';
import { readStoreSettings, updateStoreSettings, SettingsError } from '../services/settings.js';
import { activateOrderPlan, previewOrderPlan, readActiveOrderPlan, readOrderPlanState, OrderPlanError } from '../orders/plan.js';
import { listPartnerItemMaps, createPartnerItemMap, deletePartnerItemMap } from '../partner/item-map.js';
import { PartnerError } from '../partner/errors.js';

function response(status, body, headers = {}) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers }, body };
}

function originAllowed(origin, allowedOrigins) {
  if (typeof origin !== 'string') return false;
  try {
    return new URL(origin).origin === origin && allowedOrigins.includes(origin);
  } catch { return false; }
}

const STATUS_BY_CODE = Object.freeze({
  SETTINGS_CHANGED: 409, ROLE_CHANGED: 409, CONTACT_TAKEN: 409, STAFF_NOT_FOUND: 404, BRANCH_NOT_FOUND: 404,
  ROLE_UNAVAILABLE: 409, OWNER_ROLE_PROTECTED: 409, INVALID_ROLE_REQUEST: 400,
  BRANCH_CODE_TAKEN: 409, DEFAULT_BRANCH_REQUIRED: 409, LAST_ACTIVE_BRANCH: 409,
  INVALID_BRANCH_REQUEST: 400, INVALID_STAFF_REQUEST: 400, INVALID_PASSWORD: 400,
  CONTACT_REQUIRED: 400, STAFF_NOT_IN_BRANCH: 404, BRANCH_UNAVAILABLE: 404,
  CURRENCY_UNAVAILABLE: 409, INVALID_FILTER: 400, MIXED_CURRENCY: 409, UNKNOWN_TAB: 400, INVALID_RANGE: 400,
  PLAN_CHANGED: 409, PLAN_UNCHANGED: 409, PLAN_CONFIRM_REQUIRED: 400, PLAN_INVALID: 400
});

function mapAdminError(error, onError) {
  if (error instanceof PlatformPolicyError) {
    return response(error.status, { error: error.code, message: error.message });
  }
  if (error instanceof AuthorizationError) {
    return response(403, { error: 'FORBIDDEN', message: 'لا تملك صلاحية تنفيذ هذا الإجراء.' });
  }
  if (error instanceof PartnerError) {
    return response(error.status, { error: error.code, message: error.message,
      ...(error.rawCode ? { rawCode: error.rawCode } : {}) });
  }
  if (error instanceof StaffAdminError || error instanceof BranchAdminError ||
      error instanceof AuditViewError || error instanceof ReportError || error instanceof SettingsError ||
      error instanceof OrderPlanError) {
    const status = STATUS_BY_CODE[error.code] ?? 400;
    const message = error.code === 'OWNER_ROLE_PROTECTED'
      ? 'صلاحيات دور المالك محمية ولا يمكن تعديلها.'
      : error.code === 'CONTACT_TAKEN'
        ? 'رقم الهاتف أو البريد الإلكتروني مستخدم لحساب آخر.'
        : error.code === 'BRANCH_CODE_TAKEN'
          ? 'كود الفرع مستخدم مسبقاً.'
          : error.message;
    return response(status, { error: error.code, message });
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    return response(400, { error: 'INVALID_ADMIN_REQUEST', message: error.message });
  }
  onError(error);
  return response(500, { error: 'INTERNAL_ERROR' });
}

function bodyString(value, name, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > max) {
    throw new TypeError(`${name} must be a string of at most ${max} characters.`);
  }
  return value;
}

/**
 * Admin console API: staff, RBAC matrix, branches, audit trail, reports and
 * settings. Every route re-derives identity from the verified session cookie
 * and re-checks its permission on the server; the UI never decides access.
 */
export function createAdminHttpHandlers(db, {
  allowedOrigins, secureCookies = true, clock = () => new Date(),
  requestId = () => randomUUID(), onError = () => {}
} = {}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  const cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session';

  // Session-only gate for the branch switcher: identity from the opaque
  // session cookie, plus Origin and CSRF on the write, then membership check.
  function sessionGate(method, headers) {
    const now = clock().toISOString();
    const identity = readSessionIdentity(db, { headers, cookieName, now });
    if (method !== 'GET') {
      if (!originAllowed(headers.origin, allowedOrigins)) {
        throw new PlatformPolicyError(403, 'ORIGIN_REJECTED', 'مصدر الطلب غير مسموح.');
      }
      if (!verifyCsrfToken(db, { sessionId: identity.sessionId, csrfToken: headers['x-csrf-token'] })) {
        throw new PlatformPolicyError(403, 'CSRF_REJECTED', 'رمز حماية الطلب غير صالح.');
      }
    }
    return identity;
  }

  function authorize(method, headers, permissionCode, requestedBranchId = null) {
    return authorizePlatformRequest(db, {
      method, headers, allowedOrigins, cookieName, permissionCode,
      ...(requestedBranchId ? { requestedBranchId } : {}),
      now: clock().toISOString()
    });
  }

  /**
   * The order plan is one platform-wide document with no branch context, while
   * `orders_plan.manage` is a global permission. The branch precondition would
   * therefore always mismatch a browser that sends its active branch, so it is
   * dropped here; identity, origin, CSRF and the viewer precondition all stay.
   */
  function authorizePlan(method, headers, permissionCode) {
    const { 'x-expected-branch': _branch, ...rest } = headers;
    return authorize(method, rest, permissionCode);
  }

  function branchIdFrom(query, headers, method, permissionCode) {
    const requested = typeof query.branchId === 'string' && query.branchId.trim()
      ? query.branchId.trim() : null;
    return authorize(method, headers, permissionCode, requested);
  }

  return async function handleAdmin({ method, path, headers = {}, body = {}, query = {} }) {
    try {
      if (path === '/api/v1/admin/partner-item-map') {
        if (method !== 'GET' && method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity } = authorize(method, headers, 'partner_item_map.manage');
        if (method === 'GET') {
          return response(200, listPartnerItemMaps(db, {
            partnerProfileId: typeof query.partnerProfileId === 'string' && query.partnerProfileId
              ? query.partnerProfileId : null
          }));
        }
        return response(201, { mapping: createPartnerItemMap(db, {
          actorUserId: identity.userId, partnerProfileId: body.partnerProfileId,
          externalCode: body.externalCode, productId: body.productId,
          productUnitId: body.productUnitId, now: clock().toISOString()
        }) });
      }
      const itemMapMatch = /^\/api\/v1\/admin\/partner-item-map\/([^/]+)$/.exec(path);
      if (itemMapMatch && method === 'DELETE') {
        const { identity } = authorize(method, headers, 'partner_item_map.manage');
        return response(200, deletePartnerItemMap(db, {
          actorUserId: identity.userId, mappingId: decodeURIComponent(itemMapMatch[1])
        }));
      }
      if (path === '/api/v1/admin/branch-context') {
        if (method !== 'GET' && method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = sessionGate(method, headers);
        if (method === 'GET') {
          return response(200, {
            branches: listUserBranches(db, identity.userId),
            activeBranchId: resolveActiveBranchId(db, identity.userId)
          });
        }
        const branchId = typeof body.branchId === 'string' ? body.branchId.trim() : '';
        const membership = db.prepare(`
          SELECT b.id FROM branches b
          JOIN branch_users bu ON bu.branch_id = b.id AND bu.user_id = ? AND bu.is_active = 1
          JOIN users u ON u.id = bu.user_id AND u.is_active = 1
          WHERE b.id = ? AND b.is_active = 1`).get(identity.userId, branchId);
        if (!membership) {
          return response(403, { error: 'BRANCH_FORBIDDEN', message: 'لا تملك صلاحية الوصول إلى هذا الفرع.' });
        }
        const now = clock().toISOString();
        const previous = resolveActiveBranchId(db, identity.userId);
        db.prepare(`INSERT INTO user_branch_preferences(user_id, branch_id, updated_at)
          VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
            branch_id=excluded.branch_id, updated_at=excluded.updated_at`)
          .run(identity.userId, branchId, now);
        appendAuditEvent(db, {
          actorUserId: identity.userId, branchId, action: 'user.branch_context.changed',
          entityType: 'user_branch_preference', entityId: identity.userId,
          before: { branchId: previous }, after: { branchId },
          requestId: requestId(), occurredAt: now
        });
        return response(200, { activeBranchId: branchId });
      }

      if (path === '/api/v1/admin/staff') {
        if (method !== 'GET' && method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        if (method === 'GET') {
          const { identity, branch } = branchIdFrom(query, headers, 'GET', 'users.read');
          const result = listStaff(db, {
            actorUserId: identity.userId, branchId: branch.id,
            search: typeof query.search === 'string' ? query.search : '',
            roleCode: typeof query.role === 'string' && query.role ? query.role : null,
            status: typeof query.status === 'string' && query.status ? query.status : null
          });
          if (query.workspace === '1') {
            const can = (permissionCode, branchId = branch.id) => hasPermission(db, {
              userId: identity.userId, branchId, permissionCode
            });
            result.access = {
              actor: identity.userId, manage: can('users.manage'), accounts: can('users.account.manage'),
              assign: can('roles.assign'), matrix: can('roles.read'),
              destinations: listUserBranches(db, identity.userId)
                .filter(b => b.id !== branch.id && can('users.manage', b.id)).map(({id,name}) => ({id,name}))
            };
          }
          return response(200, result);
        }
        const { identity, branch } = authorize(method, headers, 'users.manage',
          typeof body.branchId === 'string' && body.branchId.trim() ? body.branchId.trim() : null);
        const created = await createStaffUser(db, {
          actorUserId: identity.userId, branchId: branch.id,
          displayName: body.displayName, phone: body.phone, email: body.email,
          password: body.password, roleCode: body.roleCode,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(201, { staff: created });
      }

      const staffMember = /^\/api\/v1\/admin\/staff\/([^/]+)(\/password)?$/.exec(path);
      if (staffMember) {
        let userId;
        try { userId = decodeURIComponent(staffMember[1]); }
        catch { return response(400, { error: 'INVALID_USER_ID' }); }
        const isPassword = Boolean(staffMember[2]);
        if (isPassword && method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        if (!isPassword && method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity, branch } = authorize(method, headers, 'users.manage',
          typeof query.branchId === 'string' && query.branchId.trim() ? query.branchId.trim() : null);
        if (isPassword) {
          const result = await resetStaffPassword(db, {
            actorUserId: identity.userId, branchId: branch.id, userId,
            password: body.password, requestId: requestId(), now: clock().toISOString()
          });
          return response(200, { result });
        }
        const result = updateStaffUser(db, {
          actorUserId: identity.userId, branchId: branch.id, userId,
          displayName: body.displayName, phone: body.phone, email: body.email,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { result });
      }

      if (path === '/api/v1/admin/roles-matrix') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity, branch } = branchIdFrom(query, headers, 'GET', 'roles.read');
        return response(200, readRolesMatrix(db, { actorUserId: identity.userId, branchId: branch.id }));
      }

      const roleMatrix = /^\/api\/v1\/admin\/roles-matrix\/([^/]+)$/.exec(path);
      if (roleMatrix) {
        if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        let roleCode;
        try { roleCode = decodeURIComponent(roleMatrix[1]); }
        catch { return response(400, { error: 'INVALID_ROLE_CODE' }); }
        const { identity } = authorize(method, headers, 'roles.manage');
        const result = updateRolePermissions(db, {
          actorUserId: identity.userId, roleCode,
          permissionCodes: body.permissionCodes, expectedPermissionCodes: body.expectedPermissionCodes,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { result });
      }

      if (path === '/api/v1/admin/branches') {
        if (method !== 'GET' && method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        if (method === 'GET') {
          const { identity } = authorize(method, headers, 'branches.manage');
          return response(200, listBranchesAdmin(db, { actorUserId: identity.userId }));
        }
        const { identity } = authorize(method, headers, 'branches.manage');
        const created = createBranch(db, {
          actorUserId: identity.userId, code: body.code, name: body.name,
          addressText: body.addressText, phone: body.phone, hoursText: body.hoursText,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(201, { branch: created });
      }

      const branchAdmin = /^\/api\/v1\/admin\/branches\/([^/]+)$/.exec(path);
      if (branchAdmin) {
        if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        let branchId;
        try { branchId = decodeURIComponent(branchAdmin[1]); }
        catch { return response(400, { error: 'INVALID_BRANCH_ID' }); }
        const { identity } = authorize(method, headers, 'branches.manage');
        const updated = updateBranch(db, {
          actorUserId: identity.userId, branchId,
          code: bodyString(body.code, 'code', 16),
          name: bodyString(body.name, 'name', 80),
          addressText: bodyString(body.addressText, 'addressText', 240),
          phone: bodyString(body.phone, 'phone', 32),
          hoursText: bodyString(body.hoursText, 'hoursText', 120),
          isActive: body.isActive, isDefault: body.isDefault,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { branch: updated });
      }

      if (path === '/api/v1/admin/audit-logs') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity, branch } = branchIdFrom(query, headers, 'GET', 'audit.read');
        const result = listAuditLogs(db, {
          actorUserId: identity.userId, branchId: branch.id,
          action: query.action, actions: query.actions, actor: query.actor, entityType: query.entityType,
          from: query.from, to: query.to,
          limit: query.limit === undefined ? 50 : Number(query.limit),
          after: query.after ?? null
        });
        return response(200, result);
      }

      if (path === '/api/v1/admin/reports-dashboard') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity, branch } = branchIdFrom(query, headers, 'GET', 'reports.read');
        if (query.expectedBranchId !== undefined && query.expectedBranchId !== branch.id)
          return response(409, { error: 'BRANCH_CHANGED' });
        const dashboard = getReportsDashboard(db, {
          actorUserId: identity.userId, branchId: branch.id,
          from: query.from, to: query.to, now: clock().toISOString(), filters: query
        });
        return response(200, { dashboard });
      }

      if (path === '/api/v1/admin/reports') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity, branch } = branchIdFrom(query, headers, 'GET', 'reports.read');
        if(query.expectedBranchId!==undefined && query.expectedBranchId!==branch.id)
          return response(409,{error:'BRANCH_CHANGED'});
        const report = runReport(db, {
          workspace:query.workspace==='1',
          actorUserId: identity.userId, branchId: branch.id,
          tab: typeof query.tab === 'string' ? query.tab : '',
          from: query.from, to: query.to, now: clock().toISOString(),
          // Optional read filters (employee, supplier, category, payment method,
          // order status) and the option lists that only a JSON response carries:
          // a CSV download never pays for them.
          filters: query, includeOptions: query.format !== 'csv'
        });
        if (query.format === 'csv') {
          const csv = toCsv(reportCsvRows(report));
          return {
            status: 200,
            headers: {
              'cache-control': 'no-store',
              'content-type': 'text/csv; charset=utf-8',
              'content-disposition': `attachment; filename="report-${report.tab}.csv"`
            },
            body: Buffer.from(csv, 'utf8')
          };
        }
        return response(200, { report });
      }

      if (path === '/api/v1/admin/orders-plan') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity } = authorizePlan(method, headers, 'settings.manage');
        return response(200, readOrderPlanState(db, { actorUserId: identity.userId }));
      }

      if (path === '/api/v1/admin/orders-plan/preview') {
        if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        authorizePlan(method, headers, 'settings.manage');
        // The diff is computed against the active plan, so the confirmation the
        // owner sees is exactly what activation will audit.
        return response(200, previewOrderPlan({
          plan: body.plan, baseline: readActiveOrderPlan(db).plan
        }));
      }

      if (path === '/api/v1/admin/orders-plan/activate') {
        if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        // Platform-owner only: the plan is one global document, so a branch
        // manager must never be able to change it.
        const { identity } = authorizePlan(method, headers, 'orders_plan.manage');
        const result = activateOrderPlan(db, {
          actorUserId: identity.userId,
          plan: body.plan,
          expectedVersion: body.expectedVersion,
          confirm: body.confirm === true,
          requestId: requestId(),
          now: clock().toISOString()
        });
        return response(200, {
          result,
          state: readOrderPlanState(db, { actorUserId: identity.userId })
        });
      }

      if (path === '/api/v1/settings') {
        if (method !== 'GET' && method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity } = authorize(method, headers, 'settings.manage');
        if (method === 'GET') {
          return response(200, {
            settings: readStoreSettings(db),
            currencies: db.prepare('SELECT code, name, minor_unit_scale AS scale FROM currencies WHERE is_active = 1 ORDER BY is_base DESC, code').all()
          });
        }
        const { expectedSettings, ...patch } = body;
        const settings = updateStoreSettings(db, {
          actorUserId: identity.userId, patch, expectedSettings,
          requestId: requestId(), now: clock().toISOString()
        });
        return response(200, { settings });
      }

      return response(404, { error: 'NOT_FOUND' });
    } catch (error) {
      return mapAdminError(error, onError);
    }
  };
}

export { REPORT_TABS };
