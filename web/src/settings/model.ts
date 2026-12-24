import { z } from 'zod';
import { invalidateSummaryCache } from '../summary-cache';
import { api, type Workspace } from '../dashboard';
import { getErrorMessage, isApiError, isRecord } from '../lib/errors';
import type { PlatformRequestOptions } from '../lib/api-client';
import { digits, money } from '../store/model';
import { formatNumber } from '../lib/formatters';
const text = z.string(),
  id = text.min(1),
  flag = z.boolean(),
  currency = id.max(8),
  amount = z.int().min(0).max(10000000000);
export const orderApprovalPolicy = z.enum(['manual_approval', 'auto_standard']);
export type OrderApprovalPolicy = z.infer<typeof orderApprovalPolicy>;
export const orderApprovalPolicies = [
  {
    value: 'manual_approval',
    label: 'موافقة الإدارة على كل الطلبات',
    description: 'يتوقف كل طلب جديد حتى تقبله الإدارة أو ترفضه.',
  },
  {
    value: 'auto_standard',
    label: 'تلقائي للطلبات العادية',
    description: 'تمرّ الطلبات العادية مباشرة للتجهيز، وتبقى طلبات الوصفة بانتظار اعتماد الصيدلي.',
  },
] as const;
export const globalSettings = z.object({
  pharmacyName: text.max(120),
  contactPhone: text.max(32),
  addressText: text.max(240),
  workingHours: text.max(120),
  currencyCode: currency,
  taxRateBp: z.int().min(0).max(10000),
  deliveryFeeMinor: amount,
  minimumOrderMinor: amount,
  ordersEnabled: flag,
  orderApprovalPolicy: orderApprovalPolicy.default('manual_approval'),
  maintenanceMode: flag,
  announcement: text.max(300),
  expiryAlertDays: z.int().min(1).max(365),
  lowStockThreshold: z.int().min(0).max(1000000),
});
export const storefront = z
  .object({
    isEnabled: flag,
    currencyCode: currency,
    allowPickup: flag,
    allowDelivery: flag,
    pharmacyDisplayName: text.max(120),
    pharmacyPhone: text.max(32),
    whatsappPhone: text.max(32),
    whatsappUrl: text.max(256).regex(/^(?:https:\/\/(?:wa\.me|api\.whatsapp\.com)\/.*)?$/i),
    showDemoBanner: flag,
  })
  .refine((v) => v.allowPickup || v.allowDelivery);
export const mode = z.object({ mode: z.enum(['manual_approval', 'auto_approve', 'disabled']) });
const config = z.object({
  settings: globalSettings,
  currencies: z.array(z.object({ code: currency, name: id, scale: z.int().min(0).max(6) })),
});
export type Config = z.infer<typeof config>;
export type Values = Record<string, string | number | boolean>;
export type Scope = 'global' | 'store' | 'registration';
export const modes: Record<string, string> = {
  manual_approval: 'موافقة يدوية',
  auto_approve: 'تفعيل تلقائي',
  disabled: 'إيقاف التسجيل',
};
export type Field = { key: string; label: string; limit?: number; min?: number; max?: number; hint?: string };
export type Section = { name: string; icon: string; scope: Scope; fields: Field[]; hint: string };
export const sections: Section[] = [
  {
    name: 'هوية الصيدلية',
    icon: 'store',
    scope: 'global',
    hint: 'بيانات الصيدلية العامة. يمكن تخصيص الاسم والهاتف المعروضين في متجر الفرع بشكل مستقل.',
    fields: [
      { key: 'pharmacyName', label: 'اسم الصيدلية', limit: 120 },
      { key: 'contactPhone', label: 'هاتف التواصل', limit: 32 },
      { key: 'addressText', label: 'العنوان', limit: 240 },
      { key: 'workingHours', label: 'ساعات العمل', limit: 120 },
    ],
  },
  {
    name: 'الطلبات والرسوم',
    icon: 'orders',
    scope: 'global',
    hint: 'الرسوم والحد الأدنى أعداد صحيحة بالوحدة الصغرى. يطبّق المتجر القيم نفسها بعملة كل فرع دون تحويل تلقائي.',
    fields: [
      { key: 'currencyCode', label: 'العملة العامة' },
      { key: 'taxRateBp', label: 'الضريبة بنقاط الأساس', max: 10000, hint: 'كل 100 نقطة تعادل 1٪.' },
      { key: 'deliveryFeeMinor', label: 'رسوم التوصيل', max: 10000000000 },
      { key: 'minimumOrderMinor', label: 'الحد الأدنى للطلب', max: 10000000000 },
      { key: 'announcement', label: 'إعلان العملاء', limit: 300 },
      { key: 'ordersEnabled', label: 'استقبال طلبات المتجر' },
      { key: 'orderApprovalPolicy', label: 'سياسة قبول الطلبات' },
    ],
  },
  {
    name: 'تنبيهات المخزون',
    icon: 'inventory',
    scope: 'global',
    hint: 'تحدد هذه القيم متى تظهر التنبيهات في لوحة الإدارة، ولا تغيّر أرصدة الأصناف.',
    fields: [
      { key: 'expiryAlertDays', label: 'التنبيه قبل انتهاء الصلاحية بالأيام', min: 1, max: 365 },
      { key: 'lowStockThreshold', label: 'حد انخفاض المخزون', max: 1000000 },
    ],
  },
  {
    name: 'وضع التشغيل',
    icon: 'settings',
    scope: 'global',
    hint: 'تفعيل الصيانة يوقف استقبال طلبات المتجر وطلبات العلاج الجديدة على مستوى النظام.',
    fields: [{ key: 'maintenanceMode', label: 'وضع الصيانة' }],
  },
  {
    name: 'متجر الفرع',
    icon: 'branches',
    scope: 'store',
    hint: 'تُطبّق هذه الخيارات على الفرع المحدد فقط. أبقِ طريقة استلام واحدة على الأقل. تغيير العملة لا يحوّل الأسعار.',
    fields: [
      { key: 'isEnabled', label: 'نشر متجر الفرع' },
      { key: 'showDemoBanner', label: 'عرض لافتة المتجر التجريبي' },
      { key: 'allowPickup', label: 'الاستلام من الفرع' },
      { key: 'allowDelivery', label: 'التوصيل' },
      { key: 'currencyCode', label: 'عملة الفرع' },
      { key: 'pharmacyDisplayName', label: 'الاسم الظاهر للعملاء', limit: 120 },
      { key: 'pharmacyPhone', label: 'هاتف الفرع', limit: 32 },
      { key: 'whatsappPhone', label: 'رقم واتساب', limit: 32 },
      {
        key: 'whatsappUrl',
        label: 'رابط واتساب',
        limit: 256,
        hint: 'رابط HTTPS من wa.me أو api.whatsapp.com فقط.',
      },
    ],
  },
  {
    name: 'تسجيل العملاء',
    icon: 'lock',
    scope: 'registration',
    hint: 'يطبّق على التسجيلات الجديدة في جميع الفروع. التفعيل التلقائي يتيح الدخول دون انتظار موافقة يدوية.',
    fields: [{ key: 'mode', label: 'سياسة التسجيل' }],
  },
];
/** Always returns at least the global section — the settings editor anchors on the first tab. */
export function available(permissions: string[]): [Section, ...Section[]] {
  const visible = sections.filter((s) =>
    s.scope === 'global'
      ? permissions.includes('settings.manage')
      : permissions.includes(s.scope === 'store' ? 'storefront.manage' : 'branches.manage'),
  );
  const first = visible[0];
  if (!first) throw new Error('لا تتوفر أقسام إعدادات لهذا الحساب.');
  return [first, ...visible.slice(1)];
}
export function readPatch(section: Section, before: Values, form: FormData) {
  const patch: Values = {};
  for (const { key, max, min } of section.fields) {
    const value = String(form.get(key) ?? '').trim();
    let next: string | boolean | number = value;
    if (typeof before[key] === 'boolean') next = form.has(key);
    if (max !== undefined) {
      const input = digits(value);
      next = Number(input);
      if (!/^\d+$/.test(input) || !Number.isSafeInteger(next) || next < (min ?? 0) || next > max)
        throw new RangeError();
    }
    if (next !== before[key]) patch[key] = next;
  }
  const result = { ...before, ...patch };
  if (section.scope === 'store') storefront.parse(result);
  else if (section.scope === 'registration') mode.parse(result);
  else globalSettings.parse(result);
  return patch;
}
export function display(key: string, values: Values, config?: Config) {
  const value = values[key];
  if (typeof value === 'boolean') return value ? 'مفعّل' : 'متوقف';
  if (key === 'mode') return modes[String(value)];
  if (key === 'orderApprovalPolicy') {
    return orderApprovalPolicies.find((p) => p.value === value)?.label ?? String(value);
  }
  if (key === 'taxRateBp') return `${value} (${formatNumber(Number(value) / 100, { maximumFractionDigits: 2 })}٪)`;
  if (key === 'deliveryFeeMinor' || key === 'minimumOrderMinor') {
    const currency = config?.currencies.find((c) => c.code === values.currencyCode);
    if (currency) return `${value} (${money(String(value), currency.scale, currency.code)})`;
  }
  return String(value) || 'فارغ';
}
export function payload(scope: Scope, before: Values, patch: Values) {
  if (scope === 'registration') return { mode: patch.mode, expectedMode: before.mode };
  if (scope === 'store') {
    const { currencyCode, ...fields } = { ...before, ...patch };
    return { ...fields, defaultCurrencyCode: currencyCode, expectedSettings: before };
  }
  return { ...patch, expectedSettings: before };
}
export function problem(e: unknown) {
  if (isApiError(e)) {
    if (e.code === 'SETTINGS_CHANGED') return 'سبق تعديل هذه الإعدادات. حدّث البيانات وراجع القيم قبل الحفظ.';
    if (e.status === 403) return 'لا تملك صلاحية هذا الإجراء.';
    if (e.status === 400) return 'تحقق من القيم والحدود المسموحة.';
    const shown = getErrorMessage(e, '');
    if (shown) return shown;
  }
  return 'تعذّر إتمام العملية. حدّث البيانات وتحقق من السجل قبل إعادة المحاولة.';
}
export const auditPage = z.object({
  baseCurrency: z.object({ code: text.min(3).max(3), scale: z.int().min(0).max(6) }).optional(),
  events: z.array(
    z.object({
      id,
      action: id,
      entityType: id,
      entityId: text,
      actorName: text,
      actorUserId: text.nullable(),
      branchId: id.nullable(),
      branchName: text.nullable(),
      reason: text.nullable(),
      before: z.unknown(),
      after: z.unknown(),
      occurredAt: id,
    }),
  ),
  nextCursor: id.nullable(),
});
export type Page = z.infer<typeof auditPage>;
export function parsePage(raw: unknown, branch: string) {
  const page = auditPage.parse(raw);
  if (page.events.some((e) => e.branchId !== null && e.branchId !== branch)) throw Error();
  return page;
}
export function connect(workspace: Workspace) {
  const branch = workspace.activeBranchId!;
  if (!workspace.viewerId || !branch) throw Error();
  const paths = {
    global: '/settings',
    store: '/branches/' + encodeURIComponent(branch) + '/storefront',
    registration: '/identity/customer-registration-settings',
  };
  async function request(path: string, body?: object) {
    const opts: PlatformRequestOptions = {
      method: body ? 'PATCH' : 'GET',
      body,
      expectedViewer: workspace.viewerId,
      expectedBranch: path === paths.registration ? undefined : branch,
    };
    if (body) invalidateSummaryCache();
    try {
      return await api.request(path, opts);
    } catch (e) {
      if (isApiError(e) && (e.status === 401 || e.code === 'CONTEXT_CHANGED')) location.reload();
      throw e;
    }
  }
  return {
    async load() {
      return config.parse(await request(paths.global));
    },
    async extra(scope: 'store' | 'registration') {
      const res = await request(paths[scope]);
      return scope === 'store'
        ? storefront.parse(isRecord(res) ? res.settings : undefined)
        : mode.parse(res);
    },
    async save(scope: Scope, before: Values, patch: Values) {
      const result = await request(paths[scope], payload(scope, before, patch));
      return scope === 'registration'
        ? mode.parse(isRecord(result) ? result.result : undefined)
        : scope === 'store'
          ? storefront.parse(isRecord(result) ? result.settings : undefined)
          : globalSettings.parse(isRecord(result) ? result.settings : undefined);
    },
    async logs(filters: Record<string, string>, cursor?: string) {
      const q = new URLSearchParams({ limit: '25' });
      for (const [key, value] of Object.entries(filters)) if (value.trim()) q.set(key, value.trim());
      if (cursor) q.set('after', cursor);
      return parsePage(await request('/admin/audit-logs?' + q), branch);
    },
  };
}
export type Service = ReturnType<typeof connect>;
