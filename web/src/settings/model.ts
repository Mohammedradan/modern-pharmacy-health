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
/**
 * «خطة الطلبات» contract. The closed option lists here mirror the server's
 * `validateOrderPlan`; the server is authoritative and rejects anything else.
 */
export const orderPlanWindowOptions = {
  partnerResponseWindowHours: [2, 4, 8],
  exchangeWindowHours: [12, 24, 48],
  reservationTtlHours: [1, 4, 12, 24],
} as const;
export const orderPlanFields: { key: keyof OrderPlan; label: string; hint: string }[] = [
  {
    key: 'orderApprovalPolicy',
    label: 'موافقة الإدارة على الطلبات العادية',
    hint: 'طلبات الوصفة وطلبات الجملة تبقى بموافقة الإدارة مهما كان الاختيار.',
  },
  {
    key: 'partnerRoutingEnabled',
    label: 'توجيه الطلبات إلى الصيدلي الشريك',
    hint: 'عند الإيقاف يرفض الخادم أي تحويل ويبقى الطلب في الطابور الداخلي.',
  },
  {
    key: 'partnerResponseWindowHours',
    label: 'مهلة رد الشريك',
    hint: 'بعد انتهاء المهلة يُغلق الطلب الموجّه تلقائيًا ويعود للطابور.',
  },
  {
    key: 'exchangeWindowHours',
    label: 'مهلة التبادل بين صيدليتين شريكتين',
    hint: 'سجل اتفاق بين الشريكين فقط، ولا يمس مخزوننا.',
  },
  {
    key: 'reservationTtlHours',
    label: 'مدة حجز المخزون',
    hint: 'ينتهي الحجز تلقائيًا بعد هذه المدة إن لم يُقبل الطلب.',
  },
];
const hoursWindow = <T extends readonly number[]>(values: T) =>
  z.union(values.map((value) => z.literal(value)) as unknown as [
    z.ZodLiteral<T[number]>,
    z.ZodLiteral<T[number]>,
    ...z.ZodLiteral<T[number]>[],
  ]);
export const orderPlan = z.object({
  orderApprovalPolicy,
  partnerRoutingEnabled: flag,
  partnerResponseWindowHours: hoursWindow(orderPlanWindowOptions.partnerResponseWindowHours),
  exchangeWindowHours: hoursWindow(orderPlanWindowOptions.exchangeWindowHours),
  reservationTtlHours: hoursWindow(orderPlanWindowOptions.reservationTtlHours),
});
export type OrderPlan = z.infer<typeof orderPlan>;
export const planStep = z.object({
  title: text,
  status: text,
  role: text,
  permission: text,
  decision: text,
  constraint: text.nullable(),
});
export const planTrack = z.object({
  key: id,
  title: text,
  audience: text,
  note: text,
  steps: z.array(planStep),
});
export const planChange = z.object({
  key: id,
  label: text,
  before: z.unknown(),
  beforeLabel: text,
  after: z.unknown(),
  afterLabel: text,
});
export const planRule = z.object({ key: id, label: text, detail: text });
const planDocument = {
  plan: orderPlan,
  tracks: z.array(planTrack),
  fixedRules: z.array(planRule),
  changes: z.array(planChange),
};
export const planPreview = z.object({
  ...planDocument,
  options: z.record(z.string(), z.unknown()).optional(),
});
export const planHistoryEntry = z.object({
  version: z.int().min(0),
  summary: text,
  approvedAt: text.nullable(),
  approvedBy: text.nullable(),
  approvedByName: text,
});
export const planState = z.object({
  ...planDocument,
  version: z.int().min(0),
  approvedAt: text.nullable(),
  approvedBy: text.nullable(),
  canApprove: flag,
  history: z.array(planHistoryEntry),
  options: z.record(z.string(), z.unknown()).optional(),
});
export type PlanState = z.infer<typeof planState>;
export type PlanTrack = z.infer<typeof planTrack>;
export type PlanChange = z.infer<typeof planChange>;
export const planActivation = z.object({
  result: z.object({ version: z.int(), summary: text, changes: z.array(planChange) }),
  state: planState,
});
/** Only the fields the owner actually moved, in the order the screen shows them. */
export function planEdits(active: OrderPlan, draft: OrderPlan) {
  const patch: Partial<OrderPlan> = {};
  for (const { key } of orderPlanFields) {
    if (active[key] !== draft[key]) Object.assign(patch, { [key]: draft[key] });
  }
  return patch;
}
export function planProblem(e: unknown) {
  if (isApiError(e)) {
    if (e.code === 'PLAN_CHANGED') return 'اعتُمدت نسخة أحدث من الخطة. حدّث الشاشة وراجع الفروق قبل الاعتماد.';
    if (e.code === 'PLAN_UNCHANGED') return 'لا توجد تغييرات لاعتمادها.';
    if (e.code === 'PLAN_CONFIRM_REQUIRED') return 'اعتماد الخطة يتطلب تأكيدًا صريحًا من المالك.';
    if (e.code === 'PLAN_INVALID') return 'قيمة خارج الخيارات المسموحة. اختر أحد الخيارات المعروضة.';
    if (e.status === 403) return 'اعتماد خطة الطلبات من صلاحية المالك فقط.';
  }
  return problem(e);
}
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
  // Read-only mirror of the active order plan. It is never edited here: the
  // «خطة الطلبات» screen is the single place that owns it, and the server
  // overwrites this value on every read.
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
/** The plan tab has no plain fields: it renders the dedicated «خطة الطلبات» screen. */
export type PlanTab = { name: string; icon: string; scope: 'plan'; fields: []; hint: string };
export const planTab: PlanTab = {
  name: 'خطة الطلبات',
  icon: 'orders',
  scope: 'plan',
  fields: [],
  hint: 'وثيقة واحدة معتمدة تحدد كيف يمرّ الطلب من الإرسال إلى الإغلاق. القواعد الأمنية التسع ثابتة في الخادم ولا تُعدّل من هنا.',
};
export type Tab = Section | PlanTab;
/** Always returns at least the first visible section — the editor anchors on the first tab. */
export function available(permissions: string[]): [Tab, ...Tab[]] {
  const visible = sections.filter((s) =>
    s.scope === 'global'
      ? permissions.includes('settings.manage')
      : permissions.includes(s.scope === 'store' ? 'storefront.manage' : 'branches.manage'),
  );
  const [first, ...rest] = visible;
  if (!first) throw new Error('لا تتوفر أقسام إعدادات لهذا الحساب.');
  // The plan sits right after the identity tab, where the orders policy used to be.
  return permissions.includes('settings.manage')
    ? [first, planTab, ...rest]
    : [first, ...rest];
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
  async function request(path: string, body?: object, method?: 'GET' | 'PATCH' | 'POST') {
    const opts: PlatformRequestOptions = {
      method: method ?? (body ? 'PATCH' : 'GET'),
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
    /** The active plan, its recent approved versions and the locked safety rules. */
    async plan() {
      return planState.parse(await request('/admin/orders-plan'));
    },
    /** The one preview function the server also uses; never a stored draft. */
    async previewPlan(candidate: OrderPlan) {
      return planPreview.parse(await request('/admin/orders-plan/preview', { plan: candidate }, 'POST'));
    },
    async activatePlan(candidate: OrderPlan, expectedVersion: number) {
      return planActivation.parse(
        await request('/admin/orders-plan/activate', { plan: candidate, expectedVersion, confirm: true }, 'POST'),
      );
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
