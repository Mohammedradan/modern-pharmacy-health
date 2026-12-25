import { useCallback, useMemo, useRef } from 'react';
import { z } from 'zod';
import { invalidateSummaryCache } from '../summary-cache';
import { api, login } from '../dashboard';
import { getErrorMessage, isApiError, isRecord } from '../lib/errors';
import { confirmAction, type ConfirmActionOptions } from '../ui/confirm';
import { useUnsavedGuard, type UnsavedGuard } from '../ui/unsaved';
const text = z.string(),
  flag = z.boolean();
const branch = z.object({
  id: text,
  name: text,
  code: text,
  phone: text,
  addressText: text,
  hoursText: text,
  isDefault: flag,
  isActive: flag,
  memberCount: z.int(),
});
const member = z.object({
  userId: text,
  displayName: text,
  phone: text.nullable(),
  email: text.nullable(),
  accountActive: flag,
  memberActive: flag,
  assignedAt: text,
  roleCodes: z.array(text),
});
const team = z.object({
  branchId: text,
  staff: z.array(member),
  access: z.object({
    actor: text,
    manage: flag,
    assign: flag,
    accounts: flag,
    matrix: flag,
    destinations: z.array(z.object({ id: text, name: text })),
  }),
});
const matrix = z.object({
  roles: z.array(z.object({ code: text, isActive: flag, name: text })),
  permissions: z.array(z.object({ code: text, description: text, scope: z.enum(['global', 'branch']) })),
  canManage: flag,
  grants: z.record(text, z.array(text)),
});
export type Branch = z.infer<typeof branch>;
export type Member = z.infer<typeof member>;
export type TeamData = z.infer<typeof team>;
export type MatrixData = z.infer<typeof matrix>;
export const roleNames: Record<string, string> = {
  owner: 'مالك النظام',
  branch_manager: 'مدير الفرع',
  pharmacist: 'صيدلي',
  cashier: 'أمين الصندوق',
  inventory_officer: 'مسؤول المخزون',
  accountant: 'محاسب',
  courier: 'مندوب توصيل',
  support_agent: 'موظف الدعم',
  customer: 'عميل',
};
export const roleName = (code: string) => roleNames[code] ?? code;
const roleVisuals: Record<string, { tone: string; icon: string }> = {
  owner: { tone: 'purple', icon: 'lock' },
  branch_manager: { tone: 'teal', icon: 'branches' },
  pharmacist: { tone: 'success', icon: 'pill' },
  cashier: { tone: 'info', icon: 'cart' },
  inventory_officer: { tone: 'warning', icon: 'inventory' },
  accountant: { tone: 'purple', icon: 'bank' },
  courier: { tone: 'info', icon: 'courier' },
  support_agent: { tone: 'teal', icon: 'support' },
  customer: { tone: 'info', icon: 'user' },
};
export const roleVisual = (code: string) => roleVisuals[code] ?? { tone: 'teal', icon: 'user' };
export const roleOrder = Object.keys(roleNames);
export const enabled = (m: Member) => m.memberActive && m.accountActive;
export const assignable = (matrix?: MatrixData) =>
  matrix?.roles.filter((r) => r.isActive && !['owner', 'customer'].includes(r.code)) ?? [];
export const enc = encodeURIComponent;

/** Close the feature frame before a shared confirmation; retain its DOM and restore focus on cancel. */
export function useTeamDialogGuard(selector: string) {
  const raw = useUnsavedGuard();
  const suspended = useRef(false);
  const sequential = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    if (!selector) return work();
    const frame = document.querySelector<HTMLDialogElement>(selector);
    if (!frame?.open) return work();
    const focused = document.activeElement;
    suspended.current = true;
    frame.close();
    try {
      return await work();
    } finally {
      if (frame.isConnected && !frame.open) {
        frame.showModal();
        if (focused instanceof HTMLElement && frame.contains(focused)) focused.focus();
      }
      suspended.current = false;
    }
  }, [selector]);
  const guard = useMemo<UnsavedGuard>(() => ({
    isDirty: () => !suspended.current && raw.isDirty(),
    mark: raw.mark,
    reset: raw.reset,
    leave: () => raw.isDirty() ? sequential(raw.leave) : Promise.resolve(true),
  }), [raw, sequential]);
  const confirm = useCallback((text: string, options: ConfirmActionOptions) =>
    sequential(() => confirmAction(text, options)), [sequential]);
  return { guard, suspended, confirm };
}
export async function readBranches() {
  return z.object({ branches: z.array(branch) }).parse(await api.request('/admin/branches')).branches;
}
export async function readStaff(branchId: string) {
  const result = team.parse(await api.request('/admin/staff?workspace=1'));
  if (result.branchId !== branchId) throw new Error('تغيّر الفرع النشط. أعد تحميل الصفحة.');
  return result;
}
export async function readMatrix(branchId: string) {
  return matrix.parse(await api.request('/admin/roles-matrix?branchId=' + enc(branchId)));
}
export function message(e: unknown) {
  if (isApiError(e)) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING') login();
    if (e.status === 403) return 'لا تملك الصلاحية المطلوبة.';
    if (e.status === 400) return 'تحقق من البيانات والحقول المطلوبة.';
    if (e.status === 409 && !/[ء-ي]/.test(e.message))
      return 'تعارض مع الحالة الحالية. حدّث القائمة قبل المتابعة.';
  }
  return getErrorMessage(e, 'تعذّر تأكيد النتيجة. أعد تحميل الصفحة قبل المحاولة مجددًا.');
}
export type Action = {
  title: string;
  /** Removes access; the dialog uses the danger colour and starts on cancel. */
  destructive?: boolean;
  group?: 'routine' | 'roles' | 'danger';
  icon?: string;
  note?: string;
  fields?: Field[];
  send: (values: FormData) => Promise<void>;
};
export type Field = {
  name: string;
  label: string;
  value?: string | undefined;
  type?: 'tel' | 'password' | 'email' | undefined;
  min?: number | undefined;
  max?: number | undefined;
  optional?: boolean | undefined;
  choices?: { value: string; label: string }[] | undefined;
};
const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
export async function write(path: string, method: 'POST' | 'PATCH', body: Record<string, unknown>) {
  const options = { method, body };
  invalidateSummaryCache();
  const response = await api.request(path, options);
  const data = isRecord(response) ? response : {};
  if (
    !data.result &&
    !(isRecord(data.branch) && data.branch.id) &&
    !(isRecord(data.staff) && data.staff.userId)
  )
    throw new Error();
  return response;
}
export function branchEditor(row?: Branch): Action {
  const fields: Field[] = [
    { name: 'name', label: 'اسم الفرع', min: 2, max: 80, value: row?.name },
    { name: 'code', label: 'رمز الفرع بالإنجليزية', max: 16, value: row?.code },
    { name: 'phone', label: 'الهاتف', type: 'tel', optional: true, max: 32, value: row?.phone },
    { name: 'addressText', label: 'العنوان', optional: true, max: 240, value: row?.addressText },
    { name: 'hoursText', label: 'ساعات العمل', optional: true, max: 120, value: row?.hoursText },
  ];
  return {
    title: row ? 'تعديل بيانات الفرع' : 'إضافة فرع',
    note: row ? row.name : 'يُنشأ الفرع مفعّلًا وغير افتراضي. لا تُمنح العضويات تلقائيًا.',
    fields,
    async send(form) {
      const body = Object.fromEntries(fields.map((f) => [f.name, value(form, f.name)]));
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(body.code ?? ''))
        throw new Error('استخدم حروفًا إنجليزية وأرقامًا وشرطة أو شرطة سفلية في الرمز.');
      await write('/admin/branches' + (row ? '/' + enc(row.id) : ''), row ? 'PATCH' : 'POST', body);
    },
  };
}
export function branchChange(row: Branch, promote = false): Action {
  return {
    title: promote ? 'تعيين كافتراضي' : row.isActive ? 'تعطيل الفرع' : 'تفعيل الفرع',
    destructive: !promote && row.isActive,
    note:
      row.name +
      ' · ' +
      (promote
        ? 'سيتغير الفرع الافتراضي للنظام، وليس اختيارك الشخصي فقط.' +
          (row.memberCount === 0 ? ' تنبيه: لا يوجد أعضاء نشطون في هذا الفرع.' : '')
        : row.isActive
          ? 'سيفقد الأعضاء الوصول إلى الفرع.'
          : 'سيعود الوصول لأعضاء الفرع المفعّلين.'),
    async send() {
      if (row.isDefault || (promote && !row.isActive)) throw new Error('تحقق من حالة الفرع.');
      await write(
        '/admin/branches/' + enc(row.id),
        'PATCH',
        promote ? { isDefault: true } : { isActive: !row.isActive },
      );
    },
  };
}
const passwords: Field[] = [
  { name: 'password', label: 'كلمة المرور الجديدة', type: 'password', min: 12, max: 1024 },
  { name: 'confirm', label: 'تأكيد كلمة المرور', type: 'password', min: 12, max: 1024 },
];
function password(form: FormData) {
  const password = String(form.get('password') ?? '');
  if (password.length < 12 || password !== form.get('confirm'))
    throw new Error('أدخل 12 حرفًا على الأقل وتأكد من تطابق كلمتي المرور.');
  return password;
}
export function profile(team: TeamData, matrix?: MatrixData, m?: Member): Action {
  const fields: Field[] = [
    { name: 'displayName', label: 'الاسم الكامل', value: m?.displayName, min: 2, max: 120 },
    { name: 'phone', label: 'الهاتف', value: m?.phone ?? '', type: 'tel', max: 32, optional: true },
    {
      name: 'email',
      label: 'البريد الإلكتروني',
      value: m?.email ?? '',
      type: 'email',
      max: 254,
      optional: true,
    },
  ];
  if (!m) {
    if (team.access.assign && matrix)
      fields.push({
        name: 'roleCode',
        label: 'الدور في الفرع',
        optional: true,
        choices: assignable(matrix).map((r) => ({ value: r.code, label: roleName(r.code) })),
      });
    fields.push(...passwords);
  }
  return {
    title: m ? 'تعديل بيانات الموظف' : 'إضافة موظف',
    ...(m ? { group: 'routine' as const, icon: 'edit' } : {}),
    note:
      'أدخل هاتفًا أو بريدًا إلكترونيًا. ' +
      (m ? 'البيانات مرتبطة بالحساب في جميع الفروع.' : 'كلمة المرور 12 حرفًا على الأقل.'),
    fields,
    async send(form) {
      const body = {
        displayName: value(form, 'displayName'),
        phone: value(form, 'phone'),
        email: value(form, 'email'),
      };
      if (!body.phone && !body.email) throw new Error('أدخل الهاتف أو البريد الإلكتروني.');
      if (m)
        await write('/admin/staff/' + enc(m.userId) + '?branchId=' + enc(team.branchId), 'PATCH', body);
      else
        await write('/admin/staff', 'POST', {
          ...body,
          password: password(form),
          branchId: team.branchId,
          roleCode: value(form, 'roleCode'),
        });
    },
  };
}
export function memberActions(team: TeamData, m: Member, matrix?: MatrixData): Action[] {
  const { access, branchId } = team;
  const actions: Action[] = [];
  const self = m.userId === access.actor,
    owner = m.roleCodes.includes('owner');
  const path = '/branches/' + enc(branchId) + '/users/' + enc(m.userId);
  if (access.manage && enabled(m) && (!owner || self)) actions.push(profile(team, matrix, m));
  if (self || owner) return actions;
  if (access.manage && enabled(m))
    actions.push({
      title: 'إعادة تعيين كلمة المرور',
      group: 'routine',
      icon: 'lock',
      note: 'ستنتهي جلسات الموظف. استخدم 12 حرفًا على الأقل.',
      fields: passwords,
      async send(form) {
        await write('/admin/staff/' + enc(m.userId) + '/password?branchId=' + enc(branchId), 'POST', {
          password: password(form),
        });
      },
    });
  if (access.assign && enabled(m) && matrix) {
    for (const action of ['assign', 'revoke']) {
      const choices = assignable(matrix)
        .filter((r) => m.roleCodes.includes(r.code) === (action === 'revoke'))
        .map((r) => ({ value: r.code, label: roleName(r.code) }));
      if (choices.length) actions.push({
        title: action === 'assign' ? 'إسناد دور' : 'سحب دور',
        group: 'roles',
        icon: action === 'assign' ? 'plus' : 'close',
        destructive: action !== 'assign',
        fields: [{ name: 'roleCode', label: 'الدور في هذا الفرع', choices }],
        async send(form) {
          const roleCode = value(form, 'roleCode');
          if (!choices.some((choice) => choice.value === roleCode)) throw new Error('اختر دورًا متاحًا.');
          await write(path + '/roles', 'POST', { action, roleCode });
        },
      });
    }
  }
  if (access.manage && enabled(m) && access.destinations.length)
    actions.push({
      title: 'ربط بفرع آخر',
      group: 'routine',
      icon: 'branches',
      note: 'إضافة عضوية أو إعادة تفعيلها دون نقل الأدوار أو إلغاء العضوية الحالية.',
      fields: [
        {
          name: 'destination',
          label: 'الفرع المستلم',
          choices: access.destinations.map((b) => ({ value: b.id, label: b.name })),
        },
      ],
      async send(form) {
        await write('/branches/' + enc(value(form, 'destination')) + '/users', 'POST', {
          userId: m.userId,
        });
      },
    });
  if (access.manage && m.accountActive)
    actions.push({
      title: m.memberActive ? 'إيقاف العضوية' : 'تفعيل العضوية',
      group: 'danger',
      icon: m.memberActive ? 'pause' : 'play',
      destructive: m.memberActive,
      note: m.memberActive
        ? 'ستُسحب كل أدوار الموظف في هذا الفرع. لا تعود تلقائيًا عند التفعيل.'
        : 'ستعود العضوية في هذا الفرع فقط. راجع الأدوار بعد التفعيل.',
      async send() {
        await write(path + '/status', 'PATCH', { isActive: !m.memberActive });
      },
    });
  if (access.accounts)
    actions.push({
      title: m.accountActive ? 'تعطيل الحساب' : 'تفعيل الحساب',
      group: 'danger',
      icon: m.accountActive ? 'warning' : 'check',
      destructive: m.accountActive,
      note: m.accountActive
        ? 'سيُعطّل الحساب في جميع الفروع وتنتهي جلساته.'
        : 'سيعود الحساب للعمل في جميع الفروع بحسب عضوياته.',
      async send() {
        await write('/users/' + enc(m.userId) + '/status', 'PATCH', { isActive: !m.accountActive });
      },
    });
  return actions;
}

/** Customer-only accounts are not staff role filter choices. */
export function staffRoleFilterOptions(roles: readonly string[]) {
  return Array.from(new Set(roles)).filter((code) => code !== 'customer');
}
