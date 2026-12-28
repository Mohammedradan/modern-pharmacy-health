import { z } from 'zod';
import type { PlatformRequestOptions } from './lib/api-client';
import { api } from './lib/platform-api';
import { isApiError, isRecord } from './lib/errors';
import { activateSummaryContext, beginSummaryRead, clearSummaryCache, currentSummaryGeneration, invalidateSummaryCache, isLatestSummaryRead, readSummary, summaryContextKey, writeSummary } from './summary-cache';
import {
  authPath,
  destinationFor,
  accountingPage,
  pagesFor,
  roleLabel,
} from './lib/session';
import { currentSession, invalidateSignedInSession } from './lib/session-store';
import { navigateClient } from './lib/navigation';

const count = z.int().nonnegative();
const timestamp = z.iso.datetime();
const summary = z.object({
  branchId: z.string(),
  branchName: z.string(),
  asOf: timestamp,
  today: z
    .object({
      orders: count,
      salesTotalMinor: z.string().regex(/^\d+$/).nullable().optional(),
      salesCount: count,
      currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
      minorUnitScale: z.int().min(0).max(6).optional(),
      salesMixedCurrency: z.boolean().optional(),
    })
    .optional(),
  orders: z.object({ underReview: count }).optional(),
  recentOrders: z
    .array(
      z.object({
        orderNumber: z.string(),
        name: z.string().nullable(),
        status: z.string(),
        submittedAt: timestamp,
        totalMinor: z.string().regex(/^\d+$/),
        currencyCode: z.string().regex(/^[A-Z]{3}$/),
        minorUnitScale: z.int().min(0).max(6),
      }),
    )
    .optional(),
  inventory: z
    .object({
      lowStockBase: count,
      expiryDays: count,
      lowStock: count,
      nearExpiry: count,
      alerts: z.array(
        z.object({
          name: z.string(),
          kind: z.enum(['lowStock', 'nearExpiry']),
          unit: z.string(),
          quantity: z.string(),
          expiryDate: z.string().nullable(),
        }),
      ),
    })
    .optional(),
  activeCustomers: count.optional(),
  pendingPrescriptions: count.optional(),
  pendingTreatmentRequests: count.optional(),
  openTickets: count.optional(),
});

export type Summary = z.infer<typeof summary>;

// Do not retain customer identifiers, order details or payment totals in the
// browser summary cache. These are fetched from the server for the live view.
export function cacheSafeSummary(data: Summary): Summary {
  const { recentOrders: _recentOrders, today, ...safe } = data;
  if (!today) return safe;
  const { salesTotalMinor: _paymentTotal, ...safeToday } = today;
  return { ...safe, today: safeToday };
}
export type Page = { path: string; label: string; icon: string };
const context = z.object({
  activeBranchId: z.string().nullable(),
  branches: z.array(z.object({ id: z.string(), name: z.string(), code: z.string() })),
});
export type Profile = z.infer<typeof context> & { name: string; role: string };
export type Workspace = Profile & {
  pages: Page[];
  data: Summary | null;
  viewerId: string;
  permissions?: string[];
  canAdjust: boolean;
  canAddProduct: boolean;
  canPrice: boolean;
  canPublish: boolean;
  summaryError?: boolean;
  summaryStale?: boolean;
  summaryRefreshFailed?: boolean;
  summaryRevalidate?: boolean;
  contextError?: boolean;
};
// Re-exported for the feature screens; the instance itself lives in
// lib/platform-api.ts so the access screen never imports this module.
export { api };
export function getRoutes(pathname: string) {
const adminRoute =
  pathname === '/app/settings' ? 'settings' : pathname === '/app/audit' ? 'audit' : null;
const supportRoute = pathname === '/app/support';
const reviewRoute = pathname === '/app/review';
const booksRoute =
  pathname === '/app/reports'
    ? 'reports'
    : pathname === '/app/accounting'
      ? 'accounting'
      : null;
const posRoute = pathname === '/app/pos';
const supplyRoute =
  pathname === '/app/purchasing'
    ? 'purchasing'
    : pathname === '/app/receiving'
      ? 'receiving'
      : null;
const dispatchRoute =
  pathname === '/app/orders' ? 'orders' : pathname === '/app/courier' ? 'courier' : null;
const teamRoute =
  pathname === '/app/branches' ? 'branches' : pathname === '/app/staff' ? 'staff' : null;
const catalogRoute = pathname === '/app/catalog';
const inventoryRoute = pathname === '/app/inventory';
const directoryRoute =
  pathname === '/app/customers'
    ? 'customers'
    : pathname === '/app/suppliers'
      ? 'suppliers'
      : null;
const managementRoute =
  pathname === '/app/categories'
    ? 'categories'
    : pathname === '/app/publishing'
      ? 'publishing'
      : pathname === '/app/entities'
        ? 'entities'
        : null;
const guideRoute = pathname === '/app/guide';
  return { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute, teamRoute, catalogRoute, inventoryRoute, directoryRoute, managementRoute, guideRoute } as const;
}
export const login = () => {
  clearSummaryCache();
  // A rejected session is dropped; a guest answer is kept so the login screen
  // reuses it instead of re-reading /api/v1/auth/session.
  invalidateSignedInSession();
  const { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute, teamRoute, catalogRoute, inventoryRoute, directoryRoute, managementRoute, guideRoute } = getRoutes(location.pathname);
  const target = authPath(
    '/app/login',
    dispatchRoute
      ? location.pathname + location.search
      : adminRoute ||
          supportRoute ||
          reviewRoute ||
          booksRoute ||
          posRoute ||
          supplyRoute ||
          teamRoute ||
          directoryRoute
        ? location.pathname
        : inventoryRoute
          ? '/app/inventory' + location.hash
          : catalogRoute
            ? '/app/catalog'
            : guideRoute
              ? '/app/guide' + location.hash
              : '/app/dashboard',
  );
  // Router first: the signed-out transition must not reload the document.
  // `location.replace` stays as the documented fallback when no renderer is mounted.
  if (!navigateClient(target)) location.replace(target);
};

function unifiedPage(page: Page): Page {
  if (page.path.startsWith('/app/')) return page;
  const pathname = page.path.split(/[?#]/, 1)[0] ?? page.path;
  const name = pathname.split('/').pop()?.split('.')[0] ?? '';
  const routes: Record<string, string> = {
    admin: '/app/dashboard', 'audit-logs': '/app/audit', 'branches-admin': '/app/branches',
    'catalog-browser': '/app/catalog', 'categories-admin': '/app/categories', courier: '/app/courier',
    'customer-account-admin': '/app/customers', 'customer-prescriptions': '/app/care',
    'customer-support': '/app/help', enroll: '/app/enroll', 'entities-admin': '/app/entities',
    'entity-portal': '/app/entity', index: '/app/store', inventory: '/app/inventory',
    login: '/app/login', operations: '/app/orders', pos: '/app/pos', prescriptions: '/app/review',
    'publishing-admin': '/app/publishing', purchasing: '/app/purchasing', receiving: '/app/receiving',
    register: '/app/register', reports: '/app/reports', 'settings-admin': '/app/settings',
    'staff-admin': '/app/staff', 'staff-support': '/app/support', storefront: '/app/store',
    'treatment-request': '/app/care',
  };
  return { ...page, path: (routes[name] ?? pathname) + page.path.slice(pathname.length) };
}

async function verifyDashboardContext(
  viewerId: string,
  branchId: string,
  expectedKey: string,
): Promise<'ok' | 'unauthenticated' | 'changed'> {
  const currentUser = await currentSession({ fresh: true });
  if (!currentUser) {
    clearSummaryCache();
    return 'unauthenticated';
  }
  const currentBranch = context.parse(await api.request('/admin/branch-context'));
  const currentPermissions = currentUser.permissions ?? [];
  const currentKey = currentBranch.activeBranchId
    ? summaryContextKey(currentUser.id, currentBranch.activeBranchId, currentPermissions)
    : '';
  if (
    currentUser.id !== viewerId ||
    currentKey !== expectedKey ||
    currentBranch.activeBranchId !== branchId ||
    !currentBranch.branches.some((item) => item.id === branchId)
  ) {
    if (currentKey === expectedKey) clearSummaryCache();
    else activateSummaryContext(currentKey);
    return 'changed';
  }
  return 'ok';
}

/** Confirm, without touching the mounted page, that its session, permissions and branch still hold. */
export async function verifyWorkspaceContext(workspace: Workspace) {
  const branchId = workspace.activeBranchId;
  if (!branchId) return 'ok' as const;
  return verifyDashboardContext(
    workspace.viewerId,
    branchId,
    summaryContextKey(workspace.viewerId, branchId, workspace.permissions ?? []),
  );
}

export async function loadWorkspace(pathname = location.pathname): Promise<Workspace | void> {
  const { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute, teamRoute, catalogRoute, inventoryRoute, directoryRoute, managementRoute } = getRoutes(pathname);
  const user = await currentSession();
  if (pathname !== location.pathname) return;
  if (!user) return login();
  const pages: Page[] = pagesFor(user).filter((page) => page !== undefined).map(unifiedPage);
  if (!pages.some((page) => page.path === '/app/dashboard')) return location.replace(unifiedPage({ path: destinationFor(user), label: '', icon: '' }).path);
  if (user.permissions?.includes('purchasing.supplier.read'))
    pages.push({ path: '/app/suppliers', icon: 'building', label: 'الموردون' });
  const requiredPath = directoryRoute === 'customers' ? '/app/customers' : directoryRoute === 'suppliers' ? '/app/suppliers' : null;
  if (requiredPath && !pages.some((page) => page.path === requiredPath)) return location.replace('/app/dashboard');
  const dispatchPath = dispatchRoute === 'orders' ? '/app/orders' : dispatchRoute === 'courier' ? '/app/courier' : null;
  if (dispatchPath && !pages.some((page) => page.path === dispatchPath)) return location.replace('/app/dashboard');
  const accounting = accountingPage(user);
  if (accounting) pages.push(accounting);
  const booksPath = booksRoute === 'reports' ? '/app/reports' : booksRoute === 'accounting' ? '/app/accounting' : null;
  if (booksPath && !pages.some((page) => page.path === booksPath)) return location.replace('/app/dashboard');
  const adminPath = adminRoute === 'settings' ? '/app/settings' : adminRoute === 'audit' ? '/app/audit' : null;
  if (adminPath && !pages.some((page) => page.path === adminPath)) return location.replace('/app/dashboard');
  if (supportRoute && !pages.some((page) => page.path === '/app/support')) return location.replace('/app/dashboard');
  if (reviewRoute && !pages.some((page) => page.path === '/app/review')) return location.replace('/app/dashboard');
  if (posRoute && !pages.some((page) => page.path === '/app/pos')) return location.replace('/app/dashboard');
  const supplyPath = supplyRoute === 'purchasing' ? '/app/purchasing' : supplyRoute === 'receiving' ? '/app/receiving' : null;
  if (supplyPath && !pages.some((page) => page.path === supplyPath)) return location.replace('/app/dashboard');
  const teamPath = teamRoute === 'staff' ? '/app/staff' : teamRoute === 'branches' ? '/app/branches' : null;
  if (teamPath && !pages.some((page) => page.path === teamPath)) return location.replace('/app/dashboard');
  if (inventoryRoute && !pages.some((page) => page.path === '/app/inventory')) return location.replace('/app/dashboard');
  if (catalogRoute && !pages.some((page) => page.path === '/app/catalog')) return location.replace('/app/dashboard');
  if (managementRoute && !pages.some((page) => page.path === '/app/' + managementRoute)) return location.replace('/app/dashboard');
  try {
    let branch: z.infer<typeof context> = { activeBranchId: null, branches: [] };
    let contextError = false;
    try {
      branch = context.parse(await api.request('/admin/branch-context'));
    } catch (error) {
      if (isApiError(error) && error.status === 401) return login();
      contextError = true;
    }
    if (pathname !== location.pathname) return;

    const permissions = user.permissions ?? [];
    const cacheKey = branch.activeBranchId
      ? summaryContextKey(user.id, branch.activeBranchId, permissions)
      : '';
    const cacheGeneration = activateSummaryContext(cacheKey);
    const isDashboard = pathname === '/app/dashboard';
    const needsSummary = isDashboard || reviewRoute;
    let data: Summary | null = null;
    let summaryError = false;
    let summaryStale = false;
    let summaryRevalidate = false;

    if (needsSummary && branch.activeBranchId) {
      const beforeRead = await verifyDashboardContext(user.id, branch.activeBranchId, cacheKey);
      if (beforeRead === 'unauthenticated') return login();
      if (beforeRead === 'changed') return location.reload();

      const cached = readSummary<Summary>(cacheKey);
      if (cached && cached.data.branchId === branch.activeBranchId) {
        data = cached.data;
        summaryStale = cached.stale;
        summaryRevalidate = true;
      } else {
        if (cached) invalidateSummaryCache();
        try {
          const readSequence = beginSummaryRead();
          const fresh = summary.parse(await api.request('/dashboard'));
          if (pathname !== location.pathname) return;
          if (fresh.branchId !== branch.activeBranchId) throw new Error('Branch context changed');
          const afterRead = await verifyDashboardContext(user.id, branch.activeBranchId, cacheKey);
          if (afterRead === 'unauthenticated') return login();
          if (afterRead === 'changed') return location.reload();
          if (pathname !== location.pathname) return;
          data = fresh;
          // A write during this read makes the numbers old, not wrong: show them and refresh behind the page.
          if (isLatestSummaryRead(readSequence)) writeSummary(cacheKey, cacheGeneration, cacheSafeSummary(fresh));
          else summaryRevalidate = true;
        } catch (error) {
          if (isApiError(error) && error.status === 401) return login();
          const contextAfterError = await verifyDashboardContext(user.id, branch.activeBranchId, cacheKey);
          if (contextAfterError === 'unauthenticated') return login();
          if (contextAfterError === 'changed') return location.reload();
          summaryError = true;
        }
      }
    }

    return {
      ...branch,
      data,
      viewerId: user.id,
      permissions,
      pages,
      canAdjust: permissions.includes('inventory.adjust'),
      canPrice: permissions.includes('catalog.price.change'),
      canPublish: permissions.includes('storefront.manage'),
      name: user.display_name || 'حساب المستخدم',
      role: roleLabel(user),
      canAddProduct: permissions.includes('catalog.product.manage'),
      summaryError,
      summaryStale,
      summaryRevalidate,
      summaryRefreshFailed: false,
      contextError,
    };
  } catch (error) {
    if (isApiError(error) && error.status === 401) return login();
    throw error;
  }
}

export async function revalidateDashboardSummary(workspace: Workspace) {
  const branchId = workspace.activeBranchId;
  if (!branchId) return;
  const permissions = workspace.permissions ?? [];
  const key = summaryContextKey(workspace.viewerId, branchId, permissions);
  const expectedGeneration = currentSummaryGeneration();
  const readSequence = beginSummaryRead();
  try {
    const fresh = summary.parse(await api.request('/dashboard'));
    if (fresh.branchId !== branchId) throw new Error('Branch context changed');

    // Re-check session, permissions and branch after the read to reject stale async responses.
    const currentUser = await currentSession({ fresh: true });
    if (!currentUser) {
      clearSummaryCache();
      window.dispatchEvent(new Event('pharmacy:workspace-changed'));
      return;
    }
    const currentPermissions = currentUser.permissions ?? [];
    const currentBranch = context.parse(await api.request('/admin/branch-context'));
    const currentKey = currentBranch.activeBranchId
      ? summaryContextKey(currentUser.id, currentBranch.activeBranchId, currentPermissions)
      : '';
    if (currentKey !== key ||
        !currentBranch.branches.some((item) => item.id === branchId)) {
      if (currentKey === key) clearSummaryCache();
      else activateSummaryContext(currentKey);
      window.dispatchEvent(new Event('pharmacy:workspace-changed'));
      return;
    }
    if (!isLatestSummaryRead(readSequence) || !writeSummary(key, expectedGeneration, cacheSafeSummary(fresh))) return;
    window.dispatchEvent(new CustomEvent('pharmacy:dashboard-summary-updated', {
      detail: { key, data: fresh },
    }));
  } catch (error) {
    if (isApiError(error) && error.status === 401) {
      clearSummaryCache();
      login();
      return;
    }
    // A stale summary must not survive a permission or branch change detected
    // by the session check, even when the summary endpoint itself was denied.
    try {
      const currentUser = await currentSession({ fresh: true });
      const currentBranch = currentUser
        ? context.parse(await api.request('/admin/branch-context'))
        : null;
      const currentPermissions = currentUser?.permissions ?? [];
      const currentKey = currentUser && currentBranch?.activeBranchId
        ? summaryContextKey(currentUser.id, currentBranch.activeBranchId, currentPermissions)
        : '';
      if (currentKey !== key || !currentBranch?.branches.some((item) => item.id === branchId)) {
        if (currentKey === key) clearSummaryCache();
        else activateSummaryContext(currentKey);
        window.dispatchEvent(new Event('pharmacy:workspace-changed'));
        return;
      }
    } catch (contextError) {
      if (isApiError(contextError) && contextError.status === 401) {
        clearSummaryCache();
        login();
        return;
      }
      // Keep the original refresh failure below; no stale write is allowed.
    }
    if (!isLatestSummaryRead(readSequence)) return;
    window.dispatchEvent(new CustomEvent('pharmacy:dashboard-summary-failed', {
      detail: { key },
    }));
  }
}

export async function switchBranch(branchId: string) {
  clearSummaryCache();
  const options: PlatformRequestOptions = { method: 'PATCH', body: { branchId } };
  const result = await api.request('/admin/branch-context', options);
  if (!isRecord(result) || result.activeBranchId !== branchId)
    throw new Error('Branch switch not confirmed');
  clearSummaryCache();
}
export async function changePassword(currentPassword: string, password: string) {
  const options: PlatformRequestOptions = { method: 'POST', body: { currentPassword, password } };
  const result = await api.request('/auth/password', options);
  if (!isRecord(result) || result.changed !== true) throw new Error('Password change not confirmed');
}
export async function logout() {
  clearSummaryCache();
  await api.logout();
}

export function actionError(error: unknown) {
  if (isApiError(error)) {
    if (error.status === 401 || error.code === 'CSRF_TOKEN_MISSING') {
      login();
      return 'انتهت الجلسة.';
    }
    if (error.code === 'CURRENT_PASSWORD_INVALID') return 'كلمة المرور الحالية غير صحيحة.';
    if (error.code === 'BRANCH_FORBIDDEN') return 'هذا الفرع غير متاح لحسابك. حدّث البيانات.';
    if (error.status === 429) return 'محاولات كثيرة. حاول لاحقًا.';
  }
  return 'تعذّر تأكيد العملية. تحقق من الاتصال وحدّث الصفحة.';
}
