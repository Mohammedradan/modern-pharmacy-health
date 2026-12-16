import { z } from 'zod';
import { createPlatformApi, type PlatformRequestOptions } from './lib/api-client';
import { isApiError, isRecord } from './lib/errors';
import {
  dashboardSummaryCacheIsCurrent,
  dashboardSummaryCacheRevision,
  permissionScopeKey,
  readDashboardSummaryCache,
  writeDashboardSummaryCache,
} from './dashboard-cache';
import {
  authPath,
  destinationFor,
  accountingPage,
  pagesFor,
  roleLabel,
  sessionUser,
} from './lib/session';

const count = z.int().nonnegative();
const timestamp = z.iso.datetime();
const summary = z.object({
  branchId: z.string(),
  branchName: z.string(),
  asOf: timestamp,
  today: z
    .object({ orders: count, salesCount: count })
    .optional(),
  orders: z.object({ submitted: count, underReview: count }).optional(),
  recentOrders: z
    .array(
      z.object({
        orderNumber: z.string(),
        name: z.string().nullable(),
        status: z.string(),
        submittedAt: timestamp,
        totalMinor: count,
      }),
    )
    .optional(),
  inventory: z
    .object({
      lowStock: count,
      nearExpiry: count,
      expiryDays: count,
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
  openTickets: count.optional(),
});

export type Summary = z.infer<typeof summary>;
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
};
export const api = createPlatformApi();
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
  return { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute, teamRoute, catalogRoute, inventoryRoute, directoryRoute, managementRoute } as const;
}

export function isKnownStaffRoute(pathname: string) {
  return pathname === '/app/dashboard' || Object.values(getRoutes(pathname)).some(Boolean);
}
export const login = () => {
  const { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute, teamRoute, catalogRoute, inventoryRoute, directoryRoute, managementRoute } = getRoutes(location.pathname);
  location.replace(
    authPath(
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
              : '/app/dashboard',
    ),
  );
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

async function refreshDashboardSummary(
  viewerId: string,
  branchId: string,
  permissions: string[],
  pagePaths: string[],
): Promise<Summary | null> {
  const currentUser = await sessionUser(api);
  if (!currentUser || currentUser.id !== viewerId) return null;
  const currentPages = pagesFor(currentUser).filter((page) => page !== undefined).map(unifiedPage);
  if (currentUser.permissions?.includes('purchasing.supplier.read'))
    currentPages.push({ path: '/app/suppliers', icon: 'building', label: 'الموردون' });
  const accounting = accountingPage(currentUser);
  if (accounting) currentPages.push(accounting);
  if (permissionScopeKey(currentUser.permissions ?? [], currentPages.map((page) => page.path)) !==
      permissionScopeKey(permissions, pagePaths)) return null;
  const branch = context.parse(await api.request('/admin/branch-context', {
    expectedViewer: viewerId,
    expectedBranch: branchId,
  }));
  if (branch.activeBranchId !== branchId || !branch.branches.some((item) => item.id === branchId)) return null;
  const data = summary.parse(await api.request('/dashboard', {
    expectedViewer: viewerId,
    expectedBranch: branchId,
  }));
  if (data.branchId !== branchId || !branch.branches.some((item) => item.id === data.branchId))
    throw new Error('Branch context changed');
  return data;
}

export async function loadWorkspace(pathname = location.pathname): Promise<Workspace | void> {
  const { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute, teamRoute, catalogRoute, inventoryRoute, directoryRoute, managementRoute } = getRoutes(pathname);
  const user = await sessionUser(api);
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
    const branch = context.parse(await api.request('/admin/branch-context'));
    if (pathname !== location.pathname) return;
    let data: Summary | null = null;
    const dashboardPage = pathname === '/app/dashboard' && !adminRoute && !supportRoute && !reviewRoute && !booksRoute &&
      !posRoute && !supplyRoute && !dispatchRoute && !teamRoute && !directoryRoute &&
      !inventoryRoute && !catalogRoute && !managementRoute && !!branch.activeBranchId;
    if (dashboardPage && branch.activeBranchId) {
      const pagePaths = pages.map((page) => page.path);
      const permissions = user.permissions ?? [];
      const cached = readDashboardSummaryCache(user.id, branch.activeBranchId, permissions, pagePaths);
      if (cached) {
        data = cached.data;
        if (!cached.fresh) {
          const revision = dashboardSummaryCacheRevision();
          void refreshDashboardSummary(user.id, branch.activeBranchId, permissions, pagePaths)
            .then((fresh) => {
              if (!fresh || !dashboardSummaryCacheIsCurrent(revision)) {
                window.dispatchEvent(new Event('pharmacy:workspace-refresh-required'));
                return;
              }
              writeDashboardSummaryCache(user.id, branch.activeBranchId!, permissions, pagePaths, fresh);
              window.dispatchEvent(new CustomEvent('pharmacy:dashboard-summary-updated', {
                detail: {
                  viewerId: user.id,
                  branchId: branch.activeBranchId,
                  scope: permissionScopeKey(permissions, pagePaths),
                  data: readDashboardSummaryCache(user.id, branch.activeBranchId!, permissions, pagePaths)?.data ?? fresh,
                },
              }));
            })
            .catch((error) => {
              if (isApiError(error) && [401, 403, 409].includes(error.status))
                window.dispatchEvent(new Event('pharmacy:workspace-refresh-required'));
            });
        }
      } else {
        let revision = dashboardSummaryCacheRevision();
        const readSummary = () => api.request('/dashboard', {
          expectedViewer: user.id,
          expectedBranch: branch.activeBranchId!,
        });
        data = summary.parse(await readSummary());
        if (!dashboardSummaryCacheIsCurrent(revision)) {
          revision = dashboardSummaryCacheRevision();
          data = summary.parse(await readSummary());
        }
        if (data.branchId !== branch.activeBranchId ||
            !branch.branches.some((item) => item.id === data?.branchId)) {
          throw new Error('Branch context changed');
        }
        if (dashboardSummaryCacheIsCurrent(revision))
          writeDashboardSummaryCache(user.id, branch.activeBranchId, permissions, pagePaths, data);
        else window.dispatchEvent(new Event('pharmacy:workspace-refresh-required'));
      }
    } else if (
      !adminRoute && !supportRoute && !reviewRoute && !booksRoute && !posRoute &&
      !supplyRoute && !dispatchRoute && !teamRoute && !directoryRoute &&
      !inventoryRoute && !catalogRoute && !managementRoute && branch.activeBranchId
    ) {
      // Keep the existing branch-context validation sequence for non-dashboard fallback paths.
      data = summary.parse(await api.request('/dashboard'));
      if (data.branchId !== branch.activeBranchId ||
          !branch.branches.some((item) => item.id === data?.branchId)) {
        throw new Error('Branch context changed');
      }
    }
    return {
      ...branch,
      data,
      viewerId: user.id,
      permissions: user.permissions,
      pages,
      canAdjust: user.permissions?.includes('inventory.adjust') === true,
      canPrice: user.permissions?.includes('catalog.price.change') === true,
      canPublish: user.permissions?.includes('storefront.manage') === true,
      name: user.display_name || 'حساب المستخدم',
      role: roleLabel(user),
      canAddProduct: user.permissions?.includes('catalog.product.manage') === true,
    };
  } catch (error) {
    if (isApiError(error) && error.status === 401) return login();
    throw error;
  }
}

// The existing dashboard uses two minor digits. Keep the integer as text.
export function money(minor: number | string) {
  const digits = String(minor).padStart(3, '0');
  return BigInt(digits.slice(0, -2)).toLocaleString('en-US') + '.' + digits.slice(-2);
}

export async function switchBranch(branchId: string) {
  const options: PlatformRequestOptions = { method: 'PATCH', body: { branchId } };
  const result = await api.request('/admin/branch-context', options);
  if (!isRecord(result) || result.activeBranchId !== branchId)
    throw new Error('Branch switch not confirmed');
}
export async function changePassword(currentPassword: string, password: string) {
  const options: PlatformRequestOptions = { method: 'POST', body: { currentPassword, password } };
  const result = await api.request('/auth/password', options);
  if (!isRecord(result) || result.changed !== true) throw new Error('Password change not confirmed');
}
export async function logout() {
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
