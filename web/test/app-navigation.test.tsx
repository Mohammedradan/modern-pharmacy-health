import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
const load = vi.hoisted(() => vi.fn());
const verify = vi.hoisted(() => vi.fn());
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: () => {} }) }));
vi.mock('../src/dashboard', async (original) => ({ ...(await original<typeof import('../src/dashboard')>()), loadWorkspace: load, verifyWorkspaceContext: verify }));
vi.mock('../src/account', () => ({ AccountControls: () => <span>الفرع</span> }));
vi.mock('../src/dispatch/Dispatch', () => ({ Dispatch: () => <><p>محتوى الطلبات</p><input aria-label="مسودة" /></> }));
import { App } from '../src/app/App';
const workspace = {
  name: 'اختبار', role: 'موظف', viewerId: 'u', activeBranchId: 'b', branches: [{ id: 'b', name: 'الفرع', code: 'B' }],
  pages: [{path: '/app/dashboard', label: 'الرئيسية', icon: 'dashboard'}, {path: '/app/orders', label: 'الطلبات', icon: 'orders'}],
  data: null, permissions: [], canAdjust: false, canAddProduct: false, canPrice: false, canPublish: false,
};
afterEach(() => { cleanup(); load.mockReset(); history.replaceState(null, '', '/'); });
it('keeps the staff shell while navigating and revalidates the workspace on browser back', async () => {
  history.replaceState(null, '', '/app/dashboard');
  load.mockResolvedValue(workspace);
  render(<App />);
  await screen.findByText(/لا يوجد فرع نشط/);
  const shell = document.querySelector('.staff-layout');
  const dock = screen.getByRole('navigation', { name: 'الوصول السريع' });
  await userEvent.click(dock.querySelector('a[href="/app/orders"]')!);
  await screen.findByText('محتوى الطلبات');
  expect(document.querySelector('.staff-layout')).toBe(shell);
  expect(location.pathname).toBe('/app/orders');
  expect(load).toHaveBeenCalledWith('/app/orders');
  history.back();
  await waitFor(() => expect(location.pathname).toBe('/app/dashboard'));
  await screen.findByText(/لا يوجد فرع نشط/);
  expect(document.querySelector('.staff-layout')).toBe(shell);
  history.forward();
  await waitFor(() => expect(location.pathname).toBe('/app/orders'));
  await screen.findByText('محتوى الطلبات');
  expect(document.querySelector('.staff-layout')).toBe(shell);
});

it('shows one expandable navigation group at a time and follows the active destination', async () => {
  history.replaceState(null, '', '/app/orders');
  const groupedWorkspace = {
    ...workspace,
    pages: [
      { path: '/app/dashboard', label: 'الرئيسية', icon: 'dashboard' },
      { path: '/app/pos', label: 'المبيعات والكاشير', icon: 'cart' },
      { path: '/app/orders', label: 'الطلبات والعمليات', icon: 'orders' },
      { path: '/app/inventory', label: 'المخزون', icon: 'inventory' },
      { path: '/app/catalog', label: 'دليل الأصناف', icon: 'catalog' },
    ],
  };
  load.mockResolvedValue(groupedWorkspace);
  render(<App />);
  await screen.findByRole('button', { name: /التشغيل اليومي والصرف/ });

  const navigation = document.querySelector('aside .staff-navigation');
  expect(navigation).not.toBeNull();
  const nav = within(navigation as HTMLElement);
  const operations = nav.getByRole('button', { name: /التشغيل اليومي والصرف/ });
  const supply = nav.getByRole('button', { name: /سلسلة الإمداد والمخزون/ });

  expect(operations.getAttribute('aria-expanded')).toBe('true');
  expect(supply.getAttribute('aria-expanded')).toBe('false');
  expect(nav.getByRole('link', { name: 'الطلبات والعمليات' }).getAttribute('aria-current')).toBe('page');

  await userEvent.click(supply);
  expect(supply.getAttribute('aria-expanded')).toBe('true');
  expect(operations.getAttribute('aria-expanded')).toBe('false');
  const inventory = nav.getByRole('link', { name: 'المخزون' });
  await userEvent.click(inventory);

  await waitFor(() => expect(location.pathname).toBe('/app/inventory'));
  await waitFor(() => expect(supply.getAttribute('aria-expanded')).toBe('true'));
  expect(nav.getByRole('link', { name: 'المخزون' }).getAttribute('aria-current')).toBe('page');
  expect(nav.getByRole('button', { name: /التشغيل اليومي والصرف/ }).getAttribute('aria-expanded')).toBe('false');
});

it('does not navigate when a page blocks an unsaved change', async () => {
  history.replaceState(null, '', '/app/dashboard');
  load.mockResolvedValue(workspace);
  const block = (event: Event) => event.preventDefault();
  window.addEventListener('pharmacy:before-navigate', block);
  try {
    render(<App />);
    await screen.findByText(/لا يوجد فرع نشط/);
    const dock = screen.getByRole('navigation', { name: 'الوصول السريع' });
    await userEvent.click(dock.querySelector('a[href="/app/orders"]')!);
    expect(location.pathname).toBe('/app/dashboard');
    expect(load).toHaveBeenCalledTimes(1);
  } finally { window.removeEventListener('pharmacy:before-navigate', block); }
});

it('keeps unknown extensionless staff routes inside the authenticated shell', async () => {
  history.replaceState(null, '', '/app/not-a-real-screen');
  load.mockResolvedValue(workspace);
  render(<App />);
  await screen.findByRole('heading', { name: 'الصفحة غير موجودة' });
  expect(document.querySelector('.staff-layout')).not.toBeNull();
  expect(screen.getByRole('navigation', { name: 'الوصول السريع' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'العودة إلى الرئيسية' }).getAttribute('href')).toBe('/app/dashboard');
});

it('keeps dashboard summary read errors inside the staff shell with an explicit retry', async () => {
  history.replaceState(null, '', '/app/dashboard');
  load.mockResolvedValue({ ...workspace, summaryError: true });
  render(<App />);
  await screen.findByRole('heading', { name: 'تعذّر تحميل ملخص الفرع' });
  expect(document.querySelector('.staff-layout')).not.toBeNull();
  expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeTruthy();
});

it('keeps branch-context failures recoverable inside the employee shell without showing a branch summary', async () => {
  history.replaceState(null, '', '/app/dashboard');
  load.mockResolvedValue({ ...workspace, activeBranchId: null, contextError: true, data: null });
  render(<App />);
  await screen.findByRole('heading', { name: 'تعذّر تحميل سياق الفرع' });
  expect(document.querySelector('.staff-layout')).not.toBeNull();
  expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeTruthy();
  expect(screen.queryByText(/عمليات البيع اليوم/)).toBeNull();
});

it('revalidates the dashboard workspace when the employee tab regains focus', async () => {
  history.replaceState(null, '', '/app/dashboard');
  load.mockResolvedValue(workspace);
  render(<App />);
  await screen.findByText(/لا يوجد فرع نشط/);
  expect(load).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});

it('shows at most four quick actions and only for destinations granted to the user', async () => {
  history.replaceState(null, '', '/app/dashboard');
  const adminWorkspace = {
    ...workspace,
    data: { branchId: 'b', branchName: 'الفرع', asOf: '2026-01-01T00:00:00.000Z' },
    pages: [
      { path: '/app/dashboard', label: 'الرئيسية', icon: 'dashboard' },
      { path: '/app/catalog', label: 'الأصناف', icon: 'catalog' },
      { path: '/app/pos', label: 'نقطة البيع', icon: 'cart' },
      { path: '/app/orders', label: 'الطلبات', icon: 'orders' },
      { path: '/app/review', label: 'الوصفات', icon: 'prescription' },
      { path: '/app/inventory', label: 'المخزون', icon: 'inventory' },
    ],
    canAddProduct: true,
  };
  load.mockResolvedValue(adminWorkspace);
  render(<App />);
  const shortcuts = await screen.findByRole('region', { name: 'اختصارات الأقسام' });
  const links = Array.from(shortcuts.querySelectorAll('a')).map((link) => link.getAttribute('href'));
  expect(links).toEqual(['/app/catalog#new', '/app/pos', '/app/orders', '/app/review']);
  expect(links).toHaveLength(4);
});

it('refreshes behind the page after a write and rebuilds only when the branch really changed', async () => {
  history.replaceState(null, '', '/app/orders');
  load.mockResolvedValue(workspace);
  verify.mockResolvedValue('ok');
  render(<App />);
  const draft = await screen.findByLabelText<HTMLInputElement>('مسودة');
  await userEvent.type(draft, 'لم يُحفظ');
  window.dispatchEvent(new Event('pharmacy:platform-mutated'));
  await waitFor(() => expect(verify).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.getByLabelText('مسودة')).toBe(draft);
  expect(draft.value).toBe('لم يُحفظ');
  expect(load).toHaveBeenCalledTimes(1);

  verify.mockResolvedValue('changed');
  window.dispatchEvent(new Event('pharmacy:platform-mutated'));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});
