import { z } from 'zod';
import { createPlatformApi, type PlatformRequestOptions } from './lib/api-client';
import { isApiError, isRecord } from './lib/errors';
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
    .object({ orders: count, salesTotalMinor: z.string().regex(/^\d+$/), salesCount: count })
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
export const adminRoute =
  location.pathname === '/app/settings' ? 'settings' : location.pathname === '/app/audit' ? 'audit' : null;
export const supportRoute = location.pathname === '/app/support';
export const reviewRoute = location.pathname === '/app/review';
export const booksRoute =
  location.pathname === '/app/reports'
    ? 'reports'
    : location.pathname === '/app/accounting'
      ? 'accounting'
      : null;
export const posRoute = location.pathname === '/app/pos';
export const supplyRoute =
  location.pathname === '/app/purchasing'
    ? 'purchasing'
    : location.pathname === '/app/receiving'
      ? 'receiving'
      : null;
export const dispatchRoute =
  location.pathname === '/app/orders' ? 'orders' : location.pathname === '/app/courier' ? 'courier' : null;
export const teamRoute =
  location.pathname === '/app/branches' ? 'branches' : location.pathname === '/app/staff' ? 'staff' : null;
export const catalogRoute = location.pathname === '/app/catalog';
export const inventoryRoute = location.pathname === '/app/inventory';
export const directoryRoute =
  location.pathname === '/app/customers'
    ? 'customers'
    : location.pathname === '/app/suppliers'
      ? 'suppliers'
      : null;
export const managementRoute =
  location.pathname === '/app/categories'
    ? 'categories'
    : location.pathname === '/app/publishing'
      ? 'publishing'
      : location.pathname === '/app/entities'
        ? 'entities'
        : null;
export const login = () =>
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

export async function loadWorkspace(): Promise<Workspace | void> {
  const user = await sessionUser(api);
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
    const data =
      !adminRoute &&
      !supportRoute &&
      !reviewRoute &&
      !booksRoute &&
      !posRoute &&
      !supplyRoute &&
      !dispatchRoute &&
      !teamRoute &&
      !directoryRoute &&
      !inventoryRoute &&
      !catalogRoute &&
      !managementRoute &&
      branch.activeBranchId
        ? summary.parse(await api.request('/dashboard'))
        : null;
    // A preference can change in another tab between reads. Never combine different branches.
    if (
      data &&
      (data.branchId !== branch.activeBranchId || !branch.branches.some((b) => b.id === data.branchId))
    ) {
      throw new Error('Branch context changed');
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
