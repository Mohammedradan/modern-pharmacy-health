import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Directory } from '../src/directory/Directory';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});

const pending = {
  id: 'c1', displayName: 'سالم الصبري', phone: '+967770000001', email: null,
  createdAt: '2026-12-20T08:00:00.000Z', orderCount: 0, lastOrderAt: null,
  lastLoginAt: null, status: 'pending', branchId: 'A', accountLinked: true, needsActivation: true,
};
const active = { ...pending, id: 'c2', displayName: 'هدى المتوكل', status: 'active', needsActivation: false };

function wire(list = [pending, active]) {
  request.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    if (path === '/branches')
      return Promise.resolve({
        branches: [{ id: 'A', name: 'الفرع الرئيسي', canCreate: true, canManageAccounts: true }],
      });
    if (path === '/branches/A/customers/c1/status' && options?.method === 'PATCH')
      return Promise.resolve({ result: { isActive: true, customerId: 'c1' } });
    if (path.startsWith('/branches/A/customers?'))
      return Promise.resolve({
        branchId: 'A',
        customers: list,
        stats: { total: 2, active: 1, suspended: 0, pending: 1, newLast30Days: 2 },
        nextCursor: null,
      });
    return Promise.reject(new Error('unexpected ' + path));
  });
}

it('activates a pending customer inline after a short confirmation', async () => {
  const user = userEvent.setup();
  wire();
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('سالم الصبري')).closest('tr')!;
  expect(within(row).getByText('بانتظار التفعيل')).toBeTruthy();

  // The first click only reveals the confirmation; nothing is written yet.
  await user.click(within(row).getByRole('button', { name: 'تفعيل' }));
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/status'))).toBe(false);
  const confirm = within(row).getByRole('group', { name: 'تأكيد تفعيل سالم الصبري' });
  expect(confirm.textContent).toContain('سيصبح الحساب نشطًا');

  await user.click(within(confirm).getByRole('button', { name: 'تأكيد التفعيل' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith('/branches/A/customers/c1/status', {
      method: 'PATCH',
      body: { isActive: true, expectedBranchId: 'A' },
    }),
  );
  // The list reflects the server's decision immediately, with its own notice.
  expect(await screen.findByText('تم تفعيل حساب «سالم الصبري».')).toBeTruthy();
  const updated = screen.getByText('سالم الصبري').closest('tr')!;
  expect(within(updated).getByText('نشط')).toBeTruthy();
  expect(within(updated).queryByRole('button', { name: 'تفعيل' })).toBeNull();
  // Only one read of the list: no full reload is needed after an answered write.
  expect(request.mock.calls.filter(([path]) => String(path).startsWith('/branches/A/customers?'))).toHaveLength(1);
});

it('writes nothing when the cashier backs out of the confirmation', async () => {
  const user = userEvent.setup();
  wire();
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('سالم الصبري')).closest('tr')!;
  await user.click(within(row).getByRole('button', { name: 'تفعيل' }));
  await user.click(within(row).getByRole('button', { name: 'إلغاء' }));
  expect(within(row).queryByRole('group')).toBeNull();
  expect(within(row).getByRole('button', { name: 'تفعيل' })).toBeTruthy();
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/status'))).toBe(false);
});

it('keeps the row pending and reports the server when activation is not confirmed', async () => {
  const user = userEvent.setup();
  request.mockImplementation((path: string, options?: { method?: string }) => {
    if (path === '/branches')
      return Promise.resolve({
        branches: [{ id: 'A', name: 'الفرع الرئيسي', canCreate: true, canManageAccounts: true }],
      });
    if (path === '/branches/A/customers/c1/status' && options?.method === 'PATCH')
      return Promise.resolve({ result: { isActive: false } });
    if (path.startsWith('/branches/A/customers?'))
      return Promise.resolve({
        branchId: 'A', customers: [pending],
        stats: { total: 1, active: 0, suspended: 0, pending: 1, newLast30Days: 1 }, nextCursor: null,
      });
    return Promise.reject(new Error('unexpected ' + path));
  });
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('سالم الصبري')).closest('tr')!;
  await user.click(within(row).getByRole('button', { name: 'تفعيل' }));
  await user.click(within(row).getByRole('button', { name: 'تأكيد التفعيل' }));
  expect(await screen.findByText(/لم يتأكد تغيير حالة الحساب/)).toBeTruthy();
  expect(within(screen.getByText('سالم الصبري').closest('tr')!).getByText('بانتظار التفعيل')).toBeTruthy();
});

it('shows the pending filter as a removable chip and asks the server for it', async () => {
  const user = userEvent.setup();
  wire();
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  await screen.findByText('سالم الصبري');
  await user.click(screen.getByRole('button', { name: /بانتظار التفعيل/ }));
  await waitFor(() =>
    expect(request.mock.calls.some(([path]) => String(path) === '/branches/A/customers?limit=12&status=pending')).toBe(true),
  );
  const chip = screen.getByText(/^تصفية: بانتظار التفعيل$/).closest('.dir-filter-chip')!;
  await user.click(within(chip as HTMLElement).getByRole('button', { name: 'إزالة تصفية الحالة' }));
  await waitFor(() =>
    expect(request.mock.calls.filter(([path]) => String(path) === '/branches/A/customers?limit=12')).toHaveLength(1),
  );
});
