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
  lastLoginAt: null, status: 'pending', branchId: 'A', accountLinked: false, needsActivation: false,
};
const suspended = {
  ...pending, id: 'c2', displayName: 'هدى المتوكل', phone: '+967770000002',
  status: 'suspended', accountLinked: true, needsActivation: false,
};

const details = (row: typeof pending) => ({
  customer: {
    id: row.id, displayName: row.displayName, phone: row.phone, email: null,
    createdAt: row.createdAt, updatedAt: row.createdAt, branchName: 'الفرع الرئيسي',
    status: row.status, accountLinked: row.accountLinked, hasCredentials: false,
    orderCount: 0, lastOrderAt: null, lastLoginAt: null,
  },
  addresses: [],
  orders: [],
});

function wire(list = [pending, suspended], overrides: Record<string, (options?: { body?: unknown }) => unknown> = {}) {
  request.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    if (path === '/branches')
      return Promise.resolve({
        branches: [{ id: 'A', name: 'الفرع الرئيسي', canCreate: true, canManageAccounts: true }],
      });
    const detail = /^\/branches\/A\/customers\/([^/]+)\/details/.exec(path);
    if (detail) {
      const row = list.find((entry) => entry.id === detail[1]);
      return row ? Promise.resolve(details(row)) : Promise.reject(new Error('missing customer'));
    }
    if (overrides[path]) return Promise.resolve(overrides[path](options));
    if (path.endsWith('/status') && options?.method === 'PATCH')
      return Promise.resolve({ result: { isActive: true } });
    if (path.startsWith('/branches/A/customers?'))
      return Promise.resolve({
        branchId: 'A',
        customers: list,
        stats: {
          total: list.length,
          active: list.filter((c) => c.status === 'active').length,
          suspended: list.filter((c) => c.status === 'suspended').length,
          pending: list.filter((c) => c.status === 'pending').length,
          newLast30Days: list.length,
        },
        nextCursor: null,
      });
    return Promise.reject(new Error('unexpected ' + path));
  });
}

it('never calls the status endpoint for a pending customer without a login', async () => {
  const user = userEvent.setup();
  wire();
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('سالم الصبري')).closest('tr')!;
  expect(within(row).getByText('بانتظار التفعيل')).toBeTruthy();

  // The pending row asks for the activation link, it does not flip `is_active`.
  await user.click(within(row).getByRole('button', { name: 'تفعيل' }));
  const dialog = await screen.findByRole('dialog', { name: 'تفعيل حساب العميل' });
  expect(within(dialog).getByText(/لا يوجد حساب دخول لهذا العميل بعد/)).toBeTruthy();
  expect(within(dialog).getByLabelText(/ملاحظة التحقق الحضوري/)).toBeTruthy();
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/status'))).toBe(false);
});

it('provisions the login, shows the one-time link and states that activation is still pending', async () => {
  const user = userEvent.setup();
  wire([pending, suspended], {
    '/branches/A/customers/c1/account-provision': () => ({
      result: {
        customerId: 'c1',
        userId: 'u1',
        enrollmentIssued: true,
        enrollmentToken: 'enr-' + 'x'.repeat(32),
        expiresAt: '2026-12-30T09:00:00.000Z',
      },
    }),
  });
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('سالم الصبري')).closest('tr')!;
  await user.click(within(row).getByRole('button', { name: 'تفعيل' }));
  const dialog = await screen.findByRole('dialog', { name: 'تفعيل حساب العميل' });

  const note = within(dialog).getByLabelText(/ملاحظة التحقق الحضوري/);
  await user.type(note, 'قصير');
  await user.click(within(dialog).getByRole('button', { name: 'إنشاء الحساب وإصدار رابط التفعيل' }));
  // The note is validated before any request leaves the browser.
  expect(within(dialog).getByText('أدخل ملاحظة تحقق حضوري لا تقل عن 8 أحرف.')).toBeTruthy();
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/account-provision'))).toBe(false);

  await user.clear(note);
  await user.type(note, 'تحققت من هويته في الصيدلية');
  await user.click(within(dialog).getByRole('button', { name: 'إنشاء الحساب وإصدار رابط التفعيل' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith('/branches/A/customers/c1/account-provision', {
      method: 'POST',
      body: { verificationNote: 'تحققت من هويته في الصيدلية' },
    }),
  );
  const link = await screen.findByLabelText('رابط التفعيل لمرة واحدة');
  expect(link.getAttribute('value')).toContain('/app/enroll#');
  expect(link.getAttribute('value')).toContain('enrollmentToken=enr-');
  expect(screen.getByRole('button', { name: /نسخ الرابط/ })).toBeTruthy();
  // The write went through the lifecycle endpoint, never `/status`.
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/status'))).toBe(false);
});

it('issues a fresh activation link when the login already exists but was never activated', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const user = userEvent.setup();
  const linked = { ...pending, id: 'c3', displayName: 'أمل الحكيمي', accountLinked: true, needsActivation: true };
  wire([linked], {
    '/branches/A/customers/c3/credential-enrollment': () => ({
      result: { userId: 'u3', enrollmentToken: 'enr-' + 'y'.repeat(32), expiresAt: '2026-12-30T09:00:00.000Z' },
    }),
  });
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('أمل الحكيمي')).closest('tr')!;
  await user.click(within(row).getByRole('button', { name: 'تفعيل' }));
  const dialog = await screen.findByRole('dialog', { name: 'تفعيل حساب العميل' });
  await user.click(within(dialog).getByRole('button', { name: 'إصدار رابط التفعيل' }));

  const confirm = await screen.findByRole('alertdialog');
  await user.click(within(confirm).getByRole('button', { name: 'إصدار الرابط' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith('/branches/A/customers/c3/credential-enrollment', {
      method: 'POST',
      body: {},
    }),
  );
  expect((await screen.findByLabelText('رابط التفعيل لمرة واحدة')).getAttribute('value')).toContain('enrollmentToken=enr-y');
});

it('reactivates a suspended customer in place after a short confirmation', async () => {
  const user = userEvent.setup();
  wire([pending, suspended]);
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('هدى المتوكل')).closest('tr')!;
  expect(within(row).getByText('موقوف')).toBeTruthy();

  await user.click(within(row).getByRole('button', { name: 'إعادة التفعيل' }));
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/status'))).toBe(false);
  const confirm = within(row).getByRole('group', { name: 'تأكيد إعادة تفعيل هدى المتوكل' });
  expect(confirm.textContent).toContain('سيستعيد العميل الدخول');

  await user.click(within(confirm).getByRole('button', { name: 'تأكيد التفعيل' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith('/branches/A/customers/c2/status', {
      method: 'PATCH',
      body: { isActive: true, expectedBranchId: 'A' },
    }),
  );
  expect(await screen.findByText('تمت إعادة تفعيل حساب «هدى المتوكل».')).toBeTruthy();
  const updated = screen.getByText('هدى المتوكل').closest('tr')!;
  expect(within(updated).getByText('نشط')).toBeTruthy();
  expect(within(updated).queryByRole('button', { name: 'إعادة التفعيل' })).toBeNull();
});

it('keeps the suspended row as it was when the server does not confirm the change', async () => {
  const user = userEvent.setup();
  wire([suspended], {
    '/branches/A/customers/c2/status': () => ({ result: { isActive: false } }),
  });
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('هدى المتوكل')).closest('tr')!;
  await user.click(within(row).getByRole('button', { name: 'إعادة التفعيل' }));
  await user.click(within(row).getByRole('button', { name: 'تأكيد التفعيل' }));
  expect(await screen.findByText(/لم يتأكد تغيير حالة الحساب/)).toBeTruthy();
  expect(within(screen.getByText('هدى المتوكل').closest('tr')!).getByText('موقوف')).toBeTruthy();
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

it('offers no activation action on a branch the user cannot administer', async () => {
  request.mockImplementation((path: string) => {
    if (path === '/branches')
      return Promise.resolve({
        branches: [{ id: 'A', name: 'الفرع الرئيسي', canCreate: false, canManageAccounts: false }],
      });
    if (path.startsWith('/branches/A/customers?'))
      return Promise.resolve({
        branchId: 'A', customers: [suspended],
        stats: { total: 1, active: 0, suspended: 1, pending: 0, newLast30Days: 1 }, nextCursor: null,
      });
    return Promise.reject(new Error('unexpected ' + path));
  });
  render(<Directory viewerId="v" mode="customers" branchId="A" branchName="الفرع الرئيسي" purchasing={false} canResetPassword={false} />);
  const row = (await screen.findByText('هدى المتوكل')).closest('tr')!;
  // `users.account.manage` is missing, so the direct status change is hidden.
  expect(within(row).queryByRole('button', { name: 'إعادة التفعيل' })).toBeNull();
  expect(within(row).getByRole('button', { name: 'التفاصيل' })).toBeTruthy();
});
