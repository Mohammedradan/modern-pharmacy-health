import { it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MatrixDialog } from '../src/team/Matrix';
import {
  branchChange,
  memberActions,
  readStaff,
  profile,
  type Member,
  type TeamData,
  type MatrixData,
  staffRoleFilterOptions,
  roleVisual,
} from '../src/team/model';
import { permissionGroup, permissionNames, permissionRisk } from '../src/team/permissions';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
}
afterEach(() => {
  cleanup();
  request.mockReset();
  history.replaceState(null, '', '/');
});
const member: Member = {
  userId: 'u',
  displayName: 'موظف',
  phone: null,
  email: null,
  roleCodes: ['cashier'],
  memberActive: true,
  accountActive: true,
  assignedAt: '2026-12-13',
};
const team: TeamData = {
  staff: [member],
  branchId: 'a',
  access: {
    actor: 'manager',
    assign: true,
    accounts: false,
    manage: true,
    matrix: true,
    destinations: [{ id: 'b', name: 'فرع آخر' }],
  },
};
const data: MatrixData = {
  roles: ['owner', 'pharmacist', 'cashier'].map((code) => ({ name: code, code, isActive: true })),
  permissions: ['orders.read', 'inventory.read'].map((code) => ({
    scope: 'branch',
    code,
    description: code,
  })),
  canManage: true,
  grants: { owner: ['orders.read', 'inventory.read'], pharmacist: ['orders.read'], cashier: [] },
};
it('rejects a different active branch before displaying staff', async () => {
  request.mockResolvedValueOnce(team);
  await expect(readStaff('b')).rejects.toThrow(/الفرع/);
});
it('separates branch membership from global account status and prevents self-role actions', async () => {
  const actions = memberActions(team, member, data);
  expect(actions.some((a) => a.title === 'تعطيل الحساب')).toBe(false);
  expect(memberActions(team, { ...member, userId: 'manager' }, data).map((a) => a.title)).toEqual([
    'تعديل بيانات الموظف',
  ]);
  expect(memberActions(team, { ...member, roleCodes: ['owner'] }, data)).toEqual([]);
  const stop = actions.find((a) => a.title === 'إيقاف العضوية')!;
  expect(stop.note).toContain('أدوار');
  request.mockResolvedValue({ result: {} });
  await stop.send(new FormData());
  expect(request).toHaveBeenCalledWith('/branches/a/users/u/status', {
    method: 'PATCH',
    body: { isActive: false },
  });
  const link = actions.find((a) => a.title === 'ربط بفرع آخر')!;
  const form = new FormData();
  form.set('destination', 'b');
  await link.send(form);
  expect(request).toHaveBeenCalledWith('/branches/b/users', { method: 'POST', body: { userId: 'u' } });
});
it('requires contact and matching passwords before creating a member', async () => {
  const action = profile(team, data);
  const form = new FormData();
  await expect(action.send(form)).rejects.toThrow(/الهاتف/);
  form.set('phone', '770000000');
  await expect(action.send(form)).rejects.toThrow(/تطابق/);
  expect(request).not.toHaveBeenCalled();
});
it('does not disable the default branch', async () => {
  const row = {
    id: 'a',
    name: 'فرع',
    code: 'MAIN',
    isDefault: true,
    isActive: true,
    addressText: '',
    hoursText: '',
    phone: '',
    memberCount: 1,
  };
  await expect(branchChange(row).send(new FormData())).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it('preserves hidden grants while searching in Arabic and reviews before saving', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  const { container } = render(<MatrixDialog data={data} onClose={vi.fn()} onSaved={onSaved} />);
  await user.type(screen.getByRole('searchbox'), 'مخزون');
  expect(screen.getAllByRole('switch')).toHaveLength(1);
  expect(screen.getAllByRole('switch', { hidden: true })).toHaveLength(2);
  expect(container.querySelector('input[aria-label="عرض الطلبات المصرح بها"]')?.closest('label')?.hidden).toBe(true);
  await user.click(screen.getByRole('switch'));
  await user.click(screen.getByRole('button', { name: 'حفظ الصلاحيات' }));
  expect(screen.getByText(/مراجعة تغييرات الصلاحيات/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce({ result: {} });
  await user.click(screen.getByRole('button', { name: 'تأكيد الحفظ' }));
  expect(request).toHaveBeenCalledWith('/admin/roles-matrix/pharmacist', {
    method: 'PATCH',
    body: {
      expectedPermissionCodes: ['orders.read'],
      permissionCodes: ['orders.read', 'inventory.read'],
    },
  });
  expect(onSaved).toHaveBeenCalled();
});
it('locks owner grants and the full matrix for read-only viewers', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<MatrixDialog data={data} onClose={vi.fn()} onSaved={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText('الدور'), 'owner');
  const locked = () => screen.getAllByRole('switch').every((c) => (c as HTMLInputElement).disabled);
  expect(locked()).toBe(true);
  const owner = screen.getByRole('button', { name: 'مالك النظام' });
  expect(owner.classList.contains('team-tone-purple')).toBe(true);
  expect(owner.querySelector('use')?.getAttribute('href')).toBe('/icons.svg#lock');
  rerender(<MatrixDialog data={{ ...data, canManage: false }} onClose={vi.fn()} onSaved={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText('الدور'), 'pharmacist');
  expect(locked()).toBe(true);
});

it('excludes customer-only roles from staff role filters', () => {
  expect(staffRoleFilterOptions(['customer', 'cashier', 'pharmacist', 'customer'])).toEqual([
    'cashier', 'pharmacist',
  ]);
});

it('honors initialRoleCode in MatrixDialog while keeping pharmacist as default fallback', () => {
  const { unmount } = render(
    <MatrixDialog data={data} initialRoleCode="cashier" onClose={vi.fn()} onSaved={vi.fn()} />,
  );
  expect((screen.getByLabelText('الدور') as HTMLSelectElement).value).toBe('cashier');
  unmount();
  render(<MatrixDialog data={data} initialRoleCode="missing-role" onClose={vi.fn()} onSaved={vi.fn()} />);
  expect((screen.getByLabelText('الدور') as HTMLSelectElement).value).toBe('pharmacist');
});

it('renders staff roles as chips and links details, role permissions and back navigation', async () => {
  const user = userEvent.setup();
  const staffTeam: TeamData = {
    branchId: 'a',
    staff: [
      {
        ...member,
        userId: 'u1',
        displayName: 'عبدالحفيظ تجريبي',
        phone: '+967770900099',
        email: 'multi.roles@example.test',
        roleCodes: ['accountant', 'branch_manager', 'support_agent'],
      },
      { ...member, userId: 'u2', displayName: 'كاشير تجريبي', roleCodes: ['cashier'] },
    ],
    access: { ...team.access, actor: 'u9', matrix: true },
  };
  request.mockImplementation((path: string) => {
    if (path === '/admin/staff?workspace=1') return Promise.resolve(staffTeam);
    if (String(path).startsWith('/admin/roles-matrix')) {
      return Promise.resolve({
        ...data,
        roles: [
          ...data.roles,
          { code: 'accountant', name: 'accountant', isActive: true },
          { code: 'branch_manager', name: 'branch_manager', isActive: true },
          { code: 'support_agent', name: 'support_agent', isActive: true },
        ],
        grants: { ...data.grants, accountant: ['orders.read'], branch_manager: [], support_agent: [] },
      });
    }
    return Promise.resolve({});
  });
  const workspace = {
    activeBranchId: 'a',
    branches: [{ id: 'a', name: 'الفرع الرئيسي', code: 'MAIN' }],
    name: 'مدير الصيدلية',
    role: 'owner',
    pages: [],
    data: null,
    viewerId: 'u9',
    canAdjust: false,
    canAddProduct: false,
    canPrice: false,
    canPublish: false,
  };
  const { Team } = await import('../src/team/Team');
  const { container } = render(
    <Team mode="staff" workspace={workspace} refresh={vi.fn()} />,
  );
  expect(await screen.findAllByText('عبدالحفيظ تجريبي')).not.toHaveLength(0);
  const rows = container.querySelectorAll('.ui-table tbody tr');
  expect(rows.length).toBe(2);
  const chips = [...rows[0]!.querySelectorAll('.team-role-chip')].map((n) => n.textContent);
  expect(chips).toEqual(['محاسب', 'مدير الفرع', 'موظف الدعم']);
  expect((screen.getByLabelText('الحالة') as HTMLSelectElement).textContent).toContain('كل الحالات');

  const detailsButtons = screen.getAllByRole('button', { name: 'التفاصيل' });
  await user.click(detailsButtons[0]!);
  const dialog = document.querySelector('dialog.team-dialog') as HTMLDialogElement;
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector('.ui-dialog-body')).toBeTruthy();
  expect(dialog.querySelector('.team-detail-list')?.textContent).toContain('الفرع الرئيسي');
  expect(dialog.querySelector('.team-detail-list')?.textContent).toContain('+967770900099');
  expect(dialog.querySelector('.team-detail-roles')?.textContent).toContain('محاسب');

  await user.click(screen.getByRole('button', { name: 'إسناد دور', exact: true }));
  expect(dialog.textContent).toContain('الأدوار الحالية');
  expect(screen.getByRole('button', { name: 'رجوع لتفاصيل الموظف' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'رجوع لتفاصيل الموظف' }));
  expect(dialog.querySelector('.team-detail-list')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'عرض صلاحيات محاسب' }));
  expect(await screen.findByRole('dialog', { name: /ضبط وتخصيص الصلاحيات/ })).toBeTruthy();
  const matrixSelects = screen.getAllByLabelText('الدور') as HTMLSelectElement[];
  expect(matrixSelects.some((s) => s.value === 'accountant')).toBe(true);
});

const workspace = {
  activeBranchId: 'a',
  branches: [{ id: 'a', name: 'الفرع الرئيسي', code: 'MAIN' }],
  name: 'مدير الصيدلية',
  role: 'owner',
  pages: [],
  data: null,
  viewerId: 'manager',
  canAdjust: false,
  canAddProduct: false,
  canPrice: false,
  canPublish: false,
};

function mockTeam(staffTeam: TeamData, matrixData = data) {
  request.mockImplementation((path: string) => {
    if (path === '/admin/staff?workspace=1') return Promise.resolve(staffTeam);
    if (String(path).startsWith('/admin/roles-matrix')) return Promise.resolve(matrixData);
    return Promise.resolve({ result: {} });
  });
}

it('opens the permissions deep link only after the matrix has loaded', async () => {
  history.replaceState(null, '', '/app/staff#permissions');
  mockTeam(team);
  const { Team } = await import('../src/team/Team');
  render(<Team mode="staff" workspace={workspace} refresh={vi.fn()} />);
  expect(await screen.findByRole('dialog', { name: 'ضبط وتخصيص الصلاحيات' })).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'عرض الطلبات المصرح بها' })).toBeTruthy();
});

it('keeps role distribution counts global to the loaded staff and shows no-role only when real', async () => {
  const user = userEvent.setup();
  const multi = { ...member, userId: 'multi', displayName: 'موظف متعدد الأدوار', roleCodes: ['cashier', 'pharmacist'] };
  const noRole = { ...member, userId: 'none', displayName: 'بدون صلاحيات', roleCodes: [] };
  mockTeam({ ...team, staff: [multi, member, noRole] });
  const { Team } = await import('../src/team/Team');
  const { unmount } = render(<Team mode="staff" workspace={workspace} refresh={vi.fn()} />);
  const region = await screen.findByRole('region', { name: 'توزيع الأدوار' });
  expect(within(region).getByRole('button', { name: /أمين الصندوق/ }).querySelector('b')?.textContent).toBe('2');
  expect(within(region).getByRole('button', { name: /صيدلي/ }).querySelector('b')?.textContent).toBe('1');
  expect(within(region).getByText('بدون دور')).toBeTruthy();
  await user.type(screen.getByRole('searchbox'), 'متعدد');
  expect(within(region).getByRole('button', { name: /أمين الصندوق/ }).querySelector('b')?.textContent).toBe('2');
  unmount();
  mockTeam({ ...team, staff: [member] });
  render(<Team mode="staff" workspace={workspace} refresh={vi.fn()} />);
  const second = await screen.findByRole('region', { name: 'توزيع الأدوار' });
  expect(within(second).queryByText('بدون دور')).toBeNull();
});

it('uses one shared confirmation for stop and disable, restores details on cancellation and writes once', async () => {
  const user = userEvent.setup();
  mockTeam({ ...team, access: { ...team.access, accounts: true } });
  const { Team } = await import('../src/team/Team');
  render(<Team mode="staff" workspace={workspace} refresh={vi.fn()} />);
  await screen.findByText('موظف');
  await user.click(screen.getByRole('button', { name: 'التفاصيل' }));
  for (const [title, path] of [['إيقاف العضوية', '/branches/a/users/u/status'], ['تعطيل الحساب', '/users/u/status']] as const) {
    const detail = document.querySelector('dialog.team-dialog') as HTMLDialogElement;
    await user.click(screen.getByRole('button', { name: title }));
    const confirmation = document.querySelector('dialog.ui-confirm-dialog') as HTMLDialogElement;
    expect(confirmation.open).toBe(true);
    expect(detail.open).toBe(false);
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(1);
    expect(within(confirmation).getByRole('button', { name: 'إلغاء' })).toBe(document.activeElement);
    await user.click(within(confirmation).getByRole('button', { name: 'إلغاء' }));
    await waitFor(() => expect(detail.open).toBe(true));
    expect(request.mock.calls.filter(([called]) => called === path)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: title }));
    const accepted = document.querySelector('dialog.ui-confirm-dialog') as HTMLDialogElement;
    await user.click(within(accepted).getByRole('button', { name: title }));
    await waitFor(() => expect(request.mock.calls.filter(([called]) => called === path)).toHaveLength(1));
    expect(request).toHaveBeenCalledWith(path, { method: 'PATCH', body: { isActive: false } });
    if (title === 'إيقاف العضوية') {
      await waitFor(() => expect(document.querySelector('dialog.team-dialog')).toBeNull());
      await screen.findByText('موظف');
      await user.click(screen.getByRole('button', { name: 'التفاصيل' }));
    }
  }
});

it('confirms a selected revoke role and preserves the form and selection on cancel', async () => {
  const user = userEvent.setup();
  mockTeam(team);
  const { Team } = await import('../src/team/Team');
  render(<Team mode="staff" workspace={workspace} refresh={vi.fn()} />);
  await screen.findByText('موظف');
  await user.click(screen.getByRole('button', { name: 'التفاصيل' }));
  await user.click(screen.getByRole('button', { name: 'سحب دور' }));
  const detail = document.querySelector('dialog.team-dialog') as HTMLDialogElement;
  const select = screen.getByLabelText('الدور في هذا الفرع');
  await user.selectOptions(select, 'cashier');
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  const confirmation = document.querySelector('dialog.ui-confirm-dialog') as HTMLDialogElement;
  expect(confirmation.textContent).toContain('أمين الصندوق');
  expect(detail.open).toBe(false);
  expect(document.querySelectorAll('dialog[open]')).toHaveLength(1);
  await user.click(within(confirmation).getByRole('button', { name: 'إلغاء' }));
  await waitFor(() => expect(detail.open).toBe(true));
  expect((select as HTMLSelectElement).value).toBe('cashier');
  expect(request.mock.calls.filter(([path]) => String(path).endsWith('/roles'))).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  const accepted = document.querySelector('dialog.ui-confirm-dialog') as HTMLDialogElement;
  await user.click(within(accepted).getByRole('button', { name: 'سحب دور' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('/branches/a/users/u/roles', {
    method: 'POST', body: { action: 'revoke', roleCode: 'cashier' },
  }));
  expect(request.mock.calls.filter(([path]) => String(path).endsWith('/roles'))).toHaveLength(1);
});

it('guards unsaved matrix changes on role selection without stacking dialogs', async () => {
  const user = userEvent.setup();
  render(<MatrixDialog data={data} onClose={vi.fn()} onSaved={vi.fn()} />);
  await user.click(screen.getByRole('switch', { name: 'عرض مخزون الفرع' }));
  const frame = document.querySelector('dialog.team-matrix-dialog') as HTMLDialogElement;
  await user.selectOptions(screen.getByLabelText('الدور'), 'owner');
  const confirmation = document.querySelector('dialog.ui-confirm-dialog') as HTMLDialogElement;
  expect(confirmation.open).toBe(true);
  expect(frame.open).toBe(false);
  expect(document.querySelectorAll('dialog[open]')).toHaveLength(1);
  await user.click(within(confirmation).getByRole('button', { name: 'متابعة التعديل' }));
  await waitFor(() => expect(frame.open).toBe(true));
  expect((screen.getByLabelText('الدور') as HTMLSelectElement).value).toBe('pharmacist');
  expect((screen.getByRole('switch', { name: 'عرض مخزون الفرع' }) as HTMLInputElement).checked).toBe(true);
  await user.selectOptions(screen.getByLabelText('الدور'), 'owner');
  const accepted = document.querySelector('dialog.ui-confirm-dialog') as HTMLDialogElement;
  await user.click(within(accepted).getByRole('button', { name: 'تجاهل التغييرات' }));
  await waitFor(() => expect((screen.getByLabelText('الدور') as HTMLSelectElement).value).toBe('owner'));
  expect(screen.getAllByRole('switch').every((c) => (c as HTMLInputElement).disabled)).toBe(true);
});

it('does not automatically retry a conflicting matrix save', async () => {
  const user = userEvent.setup();
  render(<MatrixDialog data={data} onClose={vi.fn()} onSaved={vi.fn()} />);
  await user.click(screen.getByRole('switch', { name: 'عرض مخزون الفرع' }));
  await user.click(screen.getByRole('button', { name: 'حفظ الصلاحيات' }));
  request.mockRejectedValueOnce(Object.assign(new Error('ROLE_CHANGED'), { status: 409, code: 'ROLE_CHANGED' }));
  await user.click(screen.getByRole('button', { name: 'تأكيد الحفظ' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'تأكيد الحفظ' })).toBeTruthy();
});

it('maps owner and critical permissions to protected visual semantics', () => {
  expect(roleVisual('owner')).toEqual({ tone: 'purple', icon: 'lock' });
  expect(permissionRisk('roles.manage')).toBe('danger');
  expect(permissionRisk('users.account.manage')).toBe('danger');
  expect(permissionRisk('backup.manage')).toBe('danger');
  expect(permissionRisk('inventory.valuation.rebuild')).toBe('danger');
  expect(permissionRisk('orders.approve')).toBe('warning');
  expect(permissionRisk('orders.read')).toBeUndefined();
  expect(permissionNames['orders_plan.manage']).toBeTruthy();
  expect(permissionGroup('orders_plan.manage')).toBe('orders');
  expect(permissionNames['partner_item_map.manage']).toBeTruthy();
  expect(permissionGroup('partner_item_map.manage')).toBe('customers');
  expect(permissionNames['partner_requests.route']).toBeTruthy();
});

it('keeps switch movement logical and avoids unavailable dark border tokens', () => {
  const css = readFileSync('src/team/team.css', 'utf8');
  const input = css.match(/\.team-permissions \.team-permission input\[type='checkbox'\]\[role='switch'\]\s*\{([^}]+)\}/)?.[1] ?? '';
  const thumb = css.match(/\.team-permissions \.team-permission input\[type='checkbox'\]\[role='switch'\]::after\s*\{([^}]+)\}/)?.[1] ?? '';
  expect(input).toContain('appearance: none');
  expect(input).toContain('border-radius: var(--radius-pill)');
  expect(thumb).toContain('inset-inline-start: var(--s-2xs)');
  expect(thumb).toContain('transition: inset-inline-start');
  expect(input + thumb).not.toMatch(/(?:^|[;{])\s*(?:left|right|top|bottom|width|height)\s*:/);
  expect(css).not.toMatch(/--(?:warning-line|info-line|success-line|accent-soft|surface-elevated)/);
});

it('summarises every permission group and grants or revokes it in one action', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  render(<MatrixDialog data={data} onClose={vi.fn()} onSaved={onSaved} />);
  const overview = screen.getByRole('navigation', { name: 'نظرة عامة على مجموعات الصلاحيات' });
  expect(within(overview).getByRole('img', { name: '1 من 1 صلاحية ممنوحة في الطلبات والوصفات' })).toBeTruthy();
  expect(within(overview).getByRole('img', { name: '0 من 1 صلاحية ممنوحة في المخزون والمشتريات' })).toBeTruthy();

  const inventory = screen.getByRole('region', { name: 'المخزون والمشتريات' });
  await user.click(within(inventory).getByRole('button', { name: 'منح الكل' }));
  expect(screen.getByText('2 / 2 صلاحية مفعّلة')).toBeTruthy();
  expect(within(inventory).getByRole('button', { name: 'منح الكل' })).toHaveProperty('disabled', true);

  const orders = screen.getByRole('region', { name: 'الطلبات والوصفات' });
  await user.click(within(orders).getByRole('button', { name: 'سحب الكل' }));
  await user.click(screen.getByRole('button', { name: 'حفظ الصلاحيات' }));
  request.mockResolvedValueOnce({ result: {} });
  await user.click(screen.getByRole('button', { name: 'تأكيد الحفظ' }));
  expect(request).toHaveBeenCalledWith('/admin/roles-matrix/pharmacist', {
    method: 'PATCH',
    body: {
      expectedPermissionCodes: ['orders.read'],
      permissionCodes: ['inventory.read'],
    },
  });
  expect(onSaved).toHaveBeenCalled();
});

it('offers no bulk permission action to a read-only viewer', () => {
  render(<MatrixDialog data={{ ...data, canManage: false }} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.getByRole('navigation', { name: 'نظرة عامة على مجموعات الصلاحيات' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'منح الكل' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'سحب الكل' })).toBeNull();
});

it('links the manager to the sensitive-operations audit view only with audit.read', async () => {
  mockTeam(team);
  const { Team } = await import('../src/team/Team');
  history.replaceState(null, '', '/app/staff');
  const { unmount } = render(
    <Team mode="staff" workspace={{ ...workspace, permissions: ['audit.read', 'users.read'] }} refresh={vi.fn()} />,
  );
  const link = await screen.findByRole('link', { name: /سجل التدقيق/ });
  expect(link.getAttribute('href')).toBe('/app/audit#sensitive');
  unmount();

  render(<Team mode="staff" workspace={{ ...workspace, permissions: ['users.read'] }} refresh={vi.fn()} />);
  await screen.findByText('موظف');
  expect(screen.queryByRole('link', { name: /سجل التدقيق/ })).toBeNull();
});
