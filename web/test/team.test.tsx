import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
} from '../src/team/model';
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
  render(<MatrixDialog data={data} onClose={vi.fn()} onSaved={onSaved} />);
  await user.type(screen.getByRole('searchbox'), 'مخزون');
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  await user.click(screen.getByRole('checkbox'));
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
  const locked = () => screen.getAllByRole('checkbox').every((c) => (c as HTMLInputElement).disabled);
  expect(locked()).toBe(true);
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
