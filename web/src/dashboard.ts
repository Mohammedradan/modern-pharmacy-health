import { z } from 'zod';
import { createPlatformApi, type PlatformRequestOptions } from './lib/api-client';
import { isApiError, isRecord } from './lib/errors';
import {
  authPath,
  dashboard,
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

export async function loadWorkspace(): Promise<Workspace | void> {
  const user = await sessionUser(api);
  if (!user) return login();
  const pages: Page[] = pagesFor(user).filter((page) => page !== undefined);
  if (!pages.includes(dashboard)) return location.replace(destinationFor(user));
  if (user.permissions?.includes('purchasing.supplier.read'))
    pages.push({ path: '/app/suppliers', icon: 'building', label: 'الموردون' });
  if (
    directoryRoute &&
    !pages.some(
      (p) => p.path === (directoryRoute === 'customers' ? '/customer-account-admin.html' : '/app/suppliers'),
    )
  )
    return location.replace('/app/dashboard');
  if (
    dispatchRoute &&
    !pages.some((p) => p.path === (dispatchRoute === 'orders' ? '/operations.html' : '/courier.html'))
  )
    return location.replace('/app/dashboard');
  const accounting = accountingPage(user);
  if (accounting) pages.push(accounting);
  if (
    booksRoute &&
    !pages.some((p) => p.path === (booksRoute === 'reports' ? '/reports.html' : '/app/accounting'))
  )
    return location.replace('/app/dashboard');
  if (
    adminRoute &&
    !pages.some((p) => p.path === (adminRoute === 'settings' ? '/settings-admin.html' : '/audit-logs.html'))
  )
    return location.replace('/app/dashboard');
  if (supportRoute && !pages.some((p) => p.path === '/staff-support.html'))
    return location.replace('/app/dashboard');
  if (reviewRoute && !pages.some((p) => p.path === '/prescriptions.html'))
    return location.replace('/app/dashboard');
  if (posRoute && !pages.some((p) => p.path === '/pos.html')) return location.replace('/app/dashboard');
  if (supplyRoute && !pages.some((p) => p.path === '/' + supplyRoute + '.html'))
    return location.replace('/app/dashboard');
  if (teamRoute && !pages.some((p) => p.path === '/' + teamRoute + '-admin.html'))
    return location.replace('/app/dashboard');
  if (inventoryRoute && !pages.some((p) => p.path === '/inventory.html'))
    return location.replace('/app/dashboard');
  if (catalogRoute && !pages.some((p) => p.path === '/catalog-browser.html'))
    return location.replace('/app/dashboard');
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
      pages: pages.map((p) => {
        if (p.path === '/settings-admin.html') return { ...p, path: '/app/settings' };
        if (p.path === '/audit-logs.html') return { ...p, path: '/app/audit' };
        if (p.path === '/staff-support.html') return { ...p, path: '/app/support' };
        if (p.path === '/prescriptions.html') return { ...p, path: '/app/review' };
        if (p.path === '/reports.html') return { ...p, path: '/app/reports' };
        if (p.path === '/pos.html') return { ...p, path: '/app/pos' };
        if (p.path === '/receiving.html') return { ...p, path: '/app/receiving' };
        if (p.path === '/purchasing.html') return { ...p, path: '/app/purchasing' };
        if (p.path === '/operations.html') return { ...p, path: '/app/orders' };
        if (p.path === '/courier.html') return { ...p, path: '/app/courier' };
        if (p.path === '/staff-admin.html') return { ...p, path: '/app/staff' };
        if (p.path === '/branches-admin.html') return { ...p, path: '/app/branches' };
        if (p.path === '/customer-account-admin.html') return { ...p, path: '/app/customers' };
        if (p.path === '/inventory.html') return { ...p, path: '/app/inventory' };
        if (p.path === '/catalog-browser.html') return { ...p, path: '/app/catalog' };
        return p;
      }),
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
