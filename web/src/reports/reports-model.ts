import { z } from 'zod';
import { api } from '../dashboard';
import { isRecord } from '../lib/errors';
import { formatCurrency, formatNumber } from '../lib/formatters';

/**
 * The reports screen speaks the existing `/api/v1/admin/reports` contract: five
 * tabs of read-only aggregates, optional narrowing filters, and one base currency
 * per response. Nothing here writes, closes a period or touches accounting.
 */
export const reportTabs = ['sales', 'activity', 'inventory', 'purchasing', 'financial'] as const;
export type ReportTab = (typeof reportTabs)[number];

export const tabLabels: Record<ReportTab, string> = {
  sales: 'المبيعات والخصومات والطلبات',
  activity: 'حركة الأصناف',
  inventory: 'الصلاحية والهالك والدفعات',
  purchasing: 'المشتريات والموردون',
  financial: 'ملخص الأداء المالي',
};

export const tabHints: Record<ReportTab, string> = {
  sales: 'المبيعات المرحّلة، قيمة الطلبات وتوزيع حالاتها، الخصومات، والتحصيل حسب طريقة الدفع.',
  activity: 'الأكثر مبيعًا، الأقل حركة، وهامش الربح من تكلفة الصرف المسجّلة.',
  inventory: 'قريب الانتهاء 30/60/90 يومًا، المنتهي، المحظور، والهالك المسجّل.',
  purchasing: 'إجمالي التوريد حسب المورد وحالة السداد من مستندات الشراء.',
  financial: 'مؤشرات مشتقة من المبيعات والتحصيل والصندوق دون أي تعديل في المحاسبة.',
};

export const orderStatusLabels: Record<string, string> = {
  submitted: 'جديد',
  under_review: 'قيد المراجعة',
  accepted: 'مقبول',
  preparing: 'قيد التجهيز',
  ready: 'جاهز',
  dispatched: 'خرج للتوصيل',
  delivered: 'تم التسليم',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
  delivery_failed: 'تعذر التسليم',
  needs_revalidation: 'يتطلب تحققًا',
  draft: 'مسودة',
  posted: 'مرحّل',
  pending: 'قيد الانتظار',
};

export type ReportFilterKey =
  | 'employeeId' | 'supplierId' | 'categoryId' | 'paymentMethodId' | 'orderStatus' | 'search';

export type ReportFilters = {
  from: string;
  to: string;
  branchId: string;
  employeeId: string;
  supplierId: string;
  categoryId: string;
  paymentMethodId: string;
  orderStatus: string;
  /** Optional free-text narrowing (product, supplier or movement reason). */
  search?: string;
};

export const filterKeys: ReportFilterKey[] = [
  'employeeId', 'supplierId', 'categoryId', 'paymentMethodId', 'orderStatus', 'search',
];

export type Option = { id: string; name: string; code?: string | undefined };
export type FilterOptions = {
  employees: Option[];
  suppliers: Option[];
  categories: Option[];
  paymentMethods: Option[];
  orderStatuses: string[];
};

export const emptyOptions: FilterOptions = {
  employees: [], suppliers: [], categories: [], paymentMethods: [], orderStatuses: [],
};

export function isoDay(value: Date = new Date()): string {
  return value.toISOString().slice(0, 10);
}

export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(day + 'T00:00:00.000Z') + days * 86400000).toISOString().slice(0, 10);
}

export function startOfMonth(day: string): string {
  return day.slice(0, 8) + '01';
}

/** The last-30-days window matches the server default, so applying and not applying agree. */
export function defaultFilters(branchId: string, today: string = isoDay()): ReportFilters {
  return {
    from: shiftDay(today, -29),
    to: today,
    branchId,
    employeeId: '',
    supplierId: '',
    categoryId: '',
    paymentMethodId: '',
    orderStatus: '',
    search: '',
  };
}

export type QuickRange = { key: string; label: string; from: string; to: string };

export function quickRanges(today: string = isoDay()): QuickRange[] {
  return [
    { key: 'today', label: 'اليوم', from: today, to: today },
    { key: 'week', label: 'آخر 7 أيام', from: shiftDay(today, -6), to: today },
    { key: 'month', label: 'هذا الشهر', from: startOfMonth(today), to: today },
    { key: 'quarter', label: 'آخر 90 يومًا', from: shiftDay(today, -89), to: today },
  ];
}

export function activeRangeKey(filters: ReportFilters, today: string = isoDay()): string {
  return quickRanges(today).find((range) => range.from === filters.from && range.to === filters.to)?.key ?? 'custom';
}

/**
 * The same rules the server enforces (`INVALID_RANGE`), checked before a request
 * leaves the browser so a bad range never reaches the API.
 */
export function filterProblem(filters: ReportFilters, today: string = isoDay()): string {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(filters.from) || !day.test(filters.to)) return 'اختر تاريخ البداية والنهاية.';
  if (Number.isNaN(Date.parse(filters.from)) || Number.isNaN(Date.parse(filters.to))) return 'التاريخ غير صالح.';
  if (filters.from > filters.to) return 'تاريخ البداية يجب أن يسبق تاريخ النهاية.';
  if (filters.to > today) return 'لا يمكن استخراج تقرير بتاريخ مستقبلي.';
  return '';
}

export function hasNarrowing(filters: ReportFilters): boolean {
  return filterKeys.some((key) => Boolean(filters[key]));
}

/** Human-readable echo of the applied filters for the caption and the print header. */
export function describeFilters(
  filters: ReportFilters,
  options: FilterOptions,
  branches: { id: string; name: string }[],
): string[] {
  const find = (list: Option[], id: string, prefix = '') => {
    const found = list.find((item) => item.id === id);
    return found ? (found.code ? found.code + ' · ' + found.name : found.name) : prefix + id;
  };
  const labels: string[] = [
    'من ' + filters.from + ' إلى ' + filters.to,
    'الفرع: ' + (branches.find((branch) => branch.id === filters.branchId)?.name ?? filters.branchId),
  ];
  if (filters.employeeId) labels.push('الموظف: ' + find(options.employees, filters.employeeId));
  if (filters.supplierId) labels.push('المورد: ' + find(options.suppliers, filters.supplierId));
  if (filters.categoryId) labels.push('التصنيف: ' + find(options.categories, filters.categoryId));
  if (filters.paymentMethodId) labels.push('طريقة الدفع: ' + find(options.paymentMethods, filters.paymentMethodId));
  if (filters.orderStatus) labels.push('حالة الطلب: ' + (orderStatusLabels[filters.orderStatus] ?? filters.orderStatus));
  if (filters.search) labels.push('بحث: ' + filters.search);
  return labels;
}

export function reportQuery(filters: ReportFilters, tab: ReportTab): string {
  const params = new URLSearchParams({
    workspace: '1',
    tab,
    from: filters.from,
    to: filters.to,
    branchId: filters.branchId,
    // The legacy precondition must name the same branch we ask for, otherwise the
    // server correctly answers 409 BRANCH_CHANGED.
    expectedBranchId: filters.branchId,
  });
  for (const key of filterKeys) if (filters[key]) params.set(key, filters[key]);
  return params.toString();
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

const text = z.string();
const minor = text.regex(/^-?\d+$/);
const count = z.int().nonnegative();
const scan = z.union([z.number(), text]).transform((value) => (typeof value === 'number' ? value : Number(value)));

const base = z.object({ code: text, scale: count.max(6) });
const optionList = z.array(z.object({ id: text, name: text, code: text.optional() }));

export const filterOptionsSchema = z.object({
  employees: optionList,
  suppliers: optionList,
  categories: optionList,
  paymentMethods: optionList,
  orderStatuses: z.array(text),
});

const meta = z.object({
  branchId: text,
  tab: text,
  range: z.object({ from: text, to: text }),
  base,
  pharmacyName: text.optional(),
  options: filterOptionsSchema.optional(),
});

const methodTotals = z.array(
  z.object({ methodId: text, code: text, name: text, count, totalMinor: minor }),
);

const revenueCore = {
  grossMinor: minor,
  discountMinor: minor,
  taxMinor: minor,
  netMinor: minor,
};

const salesPayload = z.object({
  tab: z.literal('sales'),
  orders: z.object({ count, valueMinor: minor, byStatus: z.record(text, count) }),
  postedCount: count,
  postedTotalMinor: minor,
  sales: z.array(z.object({ status: text, count, totalMinor: minor, discountMinor: minor, taxMinor: minor })),
  revenue: z.object({ ...revenueCore, cancelledCount: count, cancelledMinor: minor, discountRatePermille: count }).optional(),
  returns: z.object({
    returnInCount: count, returnInQuantity: scan, returnOutCount: count, returnOutQuantity: scan,
  }).optional(),
  collections: z.object({ count, totalMinor: minor, byMethod: methodTotals }).optional(),
});

export const movementTypeLabels: Record<string, string> = {
  receipt: 'استلام مورد',
  return_in: 'مرتجع وارد',
  issue: 'صرف بيع',
  return_out: 'مرتجع صادر',
  adjustment_gain: 'تسوية زيادة',
  adjustment_loss: 'تسوية نقص',
  transfer: 'نقل مخزني',
  reversal: 'عكس حركة',
};

export const movementDirectionLabels: Record<string, string> = {
  in: 'وارد',
  out: 'صادر',
  adjustment: 'تسوية',
};

const movementRow = z.object({
  id: text,
  occurredAt: text,
  movementType: text,
  direction: z.enum(['in', 'out', 'adjustment']),
  sourceType: text,
  sourceId: text,
  reason: text.nullable(),
  sku: text,
  name: text,
  category: text.nullable(),
  unit: text.nullable(),
  quantity: scan,
  valueMinor: minor,
  batchNumber: text.nullable(),
  expiryDate: text.nullable(),
  supplierId: text.nullable(),
  supplierCode: text.nullable(),
  supplierName: text.nullable(),
});

const activityPayload = z.object({
  tab: z.literal('activity'),
  movements: z.array(movementRow).optional(),
  topProducts: z.array(z.object({ sku: text, name: text, quantity: scan, orderCount: count, valueMinor: minor })),
  leastMoving: z.array(z.object({ sku: text, name: text, category: text.nullable(), quantity: scan })).optional(),
  productMargins: z.array(z.object({
    sku: text, name: text, quantity: scan, revenueMinor: minor, cogsMinor: minor,
    marginMinor: minor, marginPermille: z.int(), uncostedQuantity: scan,
  })).optional(),
  fulfillmentStatus: z.array(z.object({ status: text, deliveryMethod: text, count })),
  couriers: z.array(z.object({ courierName: text, assigned: count, delivered: count })),
  dailyOrders: z.array(z.object({ day: text, count })),
});

const stockRow = z.object({ sku: text, name: text, unit: text, quantity: scan });

const inventoryPayload = z.object({
  tab: z.literal('inventory'),
  thresholds: z.object({ lowStockThreshold: count, expiryAlertDays: count }),
  expired: z.object({ batchCount: count, quantity: scan }),
  lowStock: z.array(stockRow),
  nearExpiry: z.array(stockRow.extend({ batchNumber: text.nullable(), expiryDate: text })),
  expiry: z.object({
    today: text,
    buckets: z.array(z.object({ days: count, batchCount: count, quantity: scan })),
    expired: z.object({ batchCount: count, quantity: scan }),
    blocked: z.object({ batchCount: count, quantity: scan }),
  }).optional(),
  writeOff: z.object({ movementCount: count, quantity: scan }).optional(),
});

const purchasingPayload = z.object({
  tab: z.literal('purchasing'),
  invoices: z.object({ count, totalMinor: minor, overdueCount: count, overdueMinor: minor }),
  payments: z.object({ count, totalMinor: minor }),
  suppliers: z.array(z.object({
    id: text, code: text, name: text, invoiceMinor: minor, paidMinor: minor,
    returnMinor: minor, balanceMinor: minor,
  })),
  settlement: z.object({
    dueMinor: minor, overdueMinor: minor, overdueCount: count, balanceMinor: minor,
  }).optional(),
});

const financialPayload = z.object({
  tab: z.literal('financial'),
  revenue: z.object({ ...revenueCore, salesCount: count, cancelledCount: count, cancelledMinor: minor }),
  collections: z.object({ count, totalMinor: minor, byMethod: methodTotals }),
  cash: z.object({
    openingMinor: minor, receiptMinor: minor, varianceInMinor: minor, varianceOutMinor: minor,
    shiftCount: count, openShifts: count, closedShifts: count, shiftVarianceMinor: minor,
  }),
  payables: z.object({
    invoiceCount: count, invoiceMinor: minor, paidMinor: minor, paymentCount: count,
    overdueMinor: minor, outstandingMinor: minor,
  }),
});

export type SalesPayload = z.infer<typeof salesPayload>;
export type ActivityPayload = z.infer<typeof activityPayload>;
export type InventoryPayload = z.infer<typeof inventoryPayload>;
export type PurchasingPayload = z.infer<typeof purchasingPayload>;
export type FinancialPayload = z.infer<typeof financialPayload>;
export type ReportPayload =
  | SalesPayload | ActivityPayload | InventoryPayload | PurchasingPayload | FinancialPayload;
export type ReportMeta = z.infer<typeof meta>;

const payloadSchema = {
  sales: salesPayload,
  activity: activityPayload,
  inventory: inventoryPayload,
  purchasing: purchasingPayload,
  financial: financialPayload,
} as const;

export type ReportResult = {
  meta: ReportMeta;
  payload: ReportPayload;
  options: FilterOptions;
};

export class ReportShapeError extends Error {
  constructor() {
    super('تعذّر التحقق من بيانات التقرير. حدّث الصفحة ثم أعد المحاولة.');
    this.name = 'ReportShapeError';
  }
}

/**
 * One read per applied filter set. The branch precondition travels with the
 * request so switching the branch filter can never race the active branch.
 */
export async function readReport(
  filters: ReportFilters,
  tab: ReportTab,
  signal: AbortSignal,
): Promise<ReportResult> {
  const response = await api.request('/admin/reports?' + reportQuery(filters, tab), {
    signal,
    expectedBranch: filters.branchId,
  });
  const raw = isRecord(response) ? response.report : undefined;
  if (!isRecord(raw)) throw new ReportShapeError();
  const parsedMeta = meta.safeParse(raw);
  const parsedPayload = payloadSchema[tab].safeParse(raw);
  if (!parsedMeta.success || !parsedPayload.success) throw new ReportShapeError();
  if (parsedMeta.data.tab !== tab) throw new ReportShapeError();
  return {
    meta: parsedMeta.data,
    payload: parsedPayload.data as ReportPayload,
    options: parsedMeta.data.options ?? emptyOptions,
  };
}

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export type ReportCell = {
  text: string;
  raw?: string | number;
  isCode?: boolean;
  /** Stock-movement direction, rendered as a coloured badge instead of plain text. */
  direction?: 'in' | 'out' | 'adjustment';
};
export type ReportStat = { label: string; value: ReportCell; tone?: Tone };
export type ReportBlock = {
  title: string;
  headers: string[];
  rows: ReportCell[][];
  tone?: Tone;
  kind?: 'movements';
};
export type ReportSheet = {
  tab: ReportTab;
  currency: string;
  scale: number;
  stats: ReportStat[];
  blocks: ReportBlock[];
  notes: string[];
};

const percent = (permille: number) => (permille / 10).toFixed(1) + '٪';

function buildCells(report: ReportResult): ReportSheet {
  const { payload, meta: info } = report;
  const scale = info.base.scale;
  const currency = info.base.code;
  const money = (value: string): ReportCell => ({
    text: formatCurrency(value, scale, currency),
    raw: value,
    isCode: true,
  });
  const plain = (value: string | number): ReportCell => ({
    text: typeof value === 'number' ? formatNumber(value) : value,
    raw: value,
  });
  const code = (value: string): ReportCell => ({ text: value, raw: value, isCode: true });
  const status = (value: string): ReportCell => ({ text: orderStatusLabels[value] ?? value, raw: value });
  const methodType = (value: string) => (value === 'cash' ? 'نقدي' : 'تحويل بنكي');

  switch (payload.tab) {
    case 'sales': {
      const stats: ReportStat[] = [
        { label: 'صافي المبيعات المرحّلة', value: money(payload.postedTotalMinor), tone: 'success' },
        { label: 'عمليات البيع المرحّلة', value: plain(payload.postedCount), tone: 'neutral' },
        { label: 'قيمة الطلبات', value: money(payload.orders.valueMinor), tone: 'info' },
        { label: 'عدد الطلبات', value: plain(payload.orders.count), tone: 'neutral' },
      ];
      if (payload.revenue) {
        stats.push(
          { label: 'إجمالي المبيعات قبل الخصم', value: money(payload.revenue.grossMinor), tone: 'neutral' },
          { label: 'الخصومات', value: money(payload.revenue.discountMinor), tone: 'warning' },
          { label: 'نسبة الخصم', value: plain(percent(payload.revenue.discountRatePermille)), tone: 'warning' },
          {
            label: 'المبيعات الملغاة',
            value: plain(String(payload.revenue.cancelledCount) + ' · ' + payload.revenue.cancelledMinor),
            tone: 'danger',
          },
        );
      }
      if (payload.collections) {
        stats.push({ label: 'التحصيل في الفترة', value: money(payload.collections.totalMinor), tone: 'success' });
      }
      const blocks: ReportBlock[] = [
        {
          title: 'توزيع الطلبات حسب الحالة',
          headers: ['الحالة', 'عدد الطلبات', 'النسبة'],
          rows: Object.entries(payload.orders.byStatus).map(([key, value]) => [
            status(key),
            plain(value),
            plain(((value / (payload.orders.count || 1)) * 100).toFixed(1) + '٪'),
          ]),
        },
        {
          title: 'المبيعات حسب الحالة',
          headers: ['الحالة', 'العدد', 'الإجمالي', 'الخصم', 'الضريبة'],
          rows: payload.sales.map((row) => [
            status(row.status),
            plain(row.count),
            money(row.totalMinor),
            money(row.discountMinor),
            money(row.taxMinor),
          ]),
        },
      ];
      if (payload.collections) {
        blocks.push({
          title: 'التحصيل حسب طريقة الدفع',
          headers: ['الطريقة', 'الرمز', 'العمليات', 'المبلغ'],
          rows: payload.collections.byMethod.map((row) => [
            plain(row.name),
            code(row.code),
            plain(row.count),
            money(row.totalMinor),
          ]),
        });
      }
      const notes = [
        'الخصومات معروضة من مستندات البيع المرحّلة، وقيمة الطلبات من سطور الطلب المسعّرة.',
      ];
      if (payload.returns) {
        blocks.push({
          title: 'حركات المرتجع المخزني',
          headers: ['النوع', 'عدد الحركات', 'الكمية'],
          rows: [
            [plain('مرتجع وارد'), plain(payload.returns.returnInCount), plain(payload.returns.returnInQuantity)],
            [plain('مرتجع صادر'), plain(payload.returns.returnOutCount), plain(payload.returns.returnOutQuantity)],
          ],
        });
        notes.push(
          'المرتجعات معروضة من حركات المخزون المسجّلة؛ لا يسجّل النظام استردادًا نقديًا لمرتجع العميل، ولا نعرض رقمًا غير موجود.',
        );
      }
      return { tab: 'sales', currency, scale, stats, blocks, notes };
    }
    case 'activity': {
      const stats: ReportStat[] = [
        { label: 'أصناف مطلوبة في الفترة', value: plain(payload.topProducts.length), tone: 'neutral' },
        {
          label: 'أعلى كمية مطلوبة',
          value: plain(payload.topProducts[0]?.quantity ?? 0),
          tone: 'success',
        },
        { label: 'أصناف بلا حركة في الفترة', value: plain(payload.leastMoving?.length ?? 0), tone: 'warning' },
        { label: 'طلبات يومية مسجّلة', value: plain(payload.dailyOrders.length), tone: 'info' },
      ];
      const blocks: ReportBlock[] = [];
      if (payload.movements) {
        blocks.push({
          title: 'حركة الأصناف',
          kind: 'movements',
          headers: ['الاتجاه', 'التاريخ', 'الصنف', 'الرمز', 'التصنيف', 'المورد', 'الكمية', 'الوحدة', 'القيمة', 'الدفعة', 'النوع'],
          rows: payload.movements.map((row) => [
            { text: movementDirectionLabels[row.direction] ?? row.direction, raw: row.direction, direction: row.direction },
            code(row.occurredAt.slice(0, 10)),
            plain(row.name),
            code(row.sku),
            plain(row.category ?? '—'),
            plain(row.supplierName ? (row.supplierCode ? row.supplierCode + ' · ' + row.supplierName : row.supplierName) : '—'),
            plain(row.quantity),
            plain(row.unit ?? '—'),
            money(row.valueMinor),
            code(row.batchNumber ?? '—'),
            plain(movementTypeLabels[row.movementType] ?? row.movementType),
          ]),
        });
      }
      blocks.push({
        title: 'الأصناف الأكثر مبيعًا',
        headers: ['الصنف', 'الرمز', 'الكمية', 'الطلبات', 'القيمة'],
        rows: payload.topProducts.map((row) => [
          plain(row.name), code(row.sku), plain(row.quantity), plain(row.orderCount), money(row.valueMinor),
        ]),
      });
      if (payload.leastMoving) {
        blocks.push({
          title: 'الأقل حركة في الفترة',
          headers: ['الصنف', 'الرمز', 'التصنيف', 'الكمية المتاحة'],
          rows: payload.leastMoving.map((row) => [
            plain(row.name), code(row.sku), plain(row.category ?? '—'), plain(row.quantity),
          ]),
        });
      }
      if (payload.productMargins) {
        blocks.push({
          title: 'هامش الربح من تكلفة الصرف',
          headers: ['الصنف', 'الكمية', 'الإيراد', 'التكلفة', 'الهامش', 'نسبة الهامش'],
          rows: payload.productMargins.map((row) => [
            plain(row.name), plain(row.quantity), money(row.revenueMinor), money(row.cogsMinor),
            money(row.marginMinor), plain(percent(row.marginPermille)),
          ]),
        });
      }
      blocks.push(
        {
          title: 'حالات التسليم',
          headers: ['الحالة', 'الطريقة', 'العدد'],
          rows: payload.fulfillmentStatus.map((row) => [
            status(row.status),
            plain(row.deliveryMethod === 'delivery' ? 'توصيل' : 'استلام'),
            plain(row.count),
          ]),
        },
        {
          title: 'نشاط المندوبين',
          headers: ['المندوب', 'المسندة', 'المسلّمة'],
          rows: payload.couriers.map((row) => [plain(row.courierName), plain(row.assigned), plain(row.delivered)]),
        },
        {
          title: 'الطلبات اليومية',
          headers: ['اليوم', 'العدد'],
          rows: payload.dailyOrders.map((row) => [code(row.day), plain(row.count)]),
        },
      );
      const notes = [
        'هامش الربح يُحسب من تكلفة الصرف المسجّلة (WAC) لسطور البيع المرحّلة فقط؛ السطور بلا تكلفة مسجّلة لا تُنسب إليها نسبة.',
      ];
      return { tab: 'activity', currency, scale, stats, blocks, notes };
    }
    case 'inventory': {
      const buckets = payload.expiry?.buckets ?? [];
      const expiryStat = (days: number): ReportStat => {
        const bucket = buckets.find((item) => item.days === days);
        return {
          label: 'قريب الانتهاء خلال ' + days + ' يومًا',
          value: plain((bucket?.batchCount ?? 0) + ' دفعة · ' + (bucket?.quantity ?? 0) + ' وحدة'),
          tone: 'warning',
        };
      };
      const stats: ReportStat[] = [
        expiryStat(30),
        expiryStat(60),
        expiryStat(90),
        {
          label: 'منتهي الصلاحية',
          value: plain(payload.expired.batchCount + ' دفعة · ' + payload.expired.quantity + ' وحدة'),
          tone: 'danger',
        },
      ];
      if (payload.expiry) {
        stats.push({
          label: 'محظور أو في الحجر',
          value: plain(payload.expiry.blocked.batchCount + ' دفعة · ' + payload.expiry.blocked.quantity + ' وحدة'),
          tone: 'danger',
        });
      }
      if (payload.writeOff) {
        stats.push({
          label: 'الهالك المسجّل في الفترة',
          value: plain(payload.writeOff.movementCount + ' حركة · ' + payload.writeOff.quantity + ' وحدة'),
          tone: 'warning',
        });
      }
      const blocks: ReportBlock[] = [
        {
          title: 'دفعات قريبة الانتهاء',
          headers: ['الصنف', 'الرمز', 'الدفعة', 'تاريخ الانتهاء', 'الكمية', 'الوحدة'],
          rows: payload.nearExpiry.map((row) => [
            plain(row.name), code(row.sku), code(row.batchNumber ?? '—'), code(row.expiryDate),
            plain(row.quantity), plain(row.unit),
          ]),
        },
        {
          title: 'المخزون المنخفض',
          headers: ['الصنف', 'الرمز', 'الوحدة', 'الكمية'],
          rows: payload.lowStock.map((row) => [plain(row.name), code(row.sku), plain(row.unit), plain(row.quantity)]),
        },
      ];
      const notes = [
        'عتبة التنبيه الحالية: ' + payload.thresholds.expiryAlertDays + ' يومًا، وحد المخزون المنخفض ' + payload.thresholds.lowStockThreshold + '.',
        'المحظور والحجر يُحسبان من حالة الدفعة نفسها في كل المواقع، لا من مواقع البيع فقط.',
      ];
      return { tab: 'inventory', currency: '', scale, stats, blocks, notes };
    }
    case 'purchasing': {
      const stats: ReportStat[] = [
        {
          label: 'فواتير الموردين (' + payload.invoices.count + ')',
          value: money(payload.invoices.totalMinor),
          tone: 'info',
        },
        {
          label: 'المدفوعات (' + payload.payments.count + ')',
          value: money(payload.payments.totalMinor),
          tone: 'success',
        },
        {
          label: 'تجاوز الاستحقاق (' + payload.invoices.overdueCount + ')',
          value: money(payload.invoices.overdueMinor),
          tone: 'danger',
        },
      ];
      if (payload.settlement) {
        stats.push(
          { label: 'المستحق خلال الفترة', value: money(payload.settlement.dueMinor), tone: 'warning' },
          { label: 'صافي أرصدة الموردين', value: money(payload.settlement.balanceMinor), tone: 'neutral' },
        );
      }
      return {
        tab: 'purchasing',
        currency,
        scale,
        stats,
        blocks: [{
          title: 'ذمم الموردين',
          headers: ['المورد', 'الرمز', 'الفواتير', 'المدفوعات', 'المردودات', 'الرصيد'],
          rows: payload.suppliers.map((row) => [
            plain(row.name), code(row.code), money(row.invoiceMinor), money(row.paidMinor),
            money(row.returnMinor), money(row.balanceMinor),
          ]),
        }],
        notes: [
          'قيمة الفواتير إجمالية قبل خصم السداد والمردودات، وأرصدة الموردين تشمل كل الفترات.',
        ],
      };
    }
    case 'financial': {
      const stats: ReportStat[] = [
        { label: 'صافي المبيعات المرحّلة', value: money(payload.revenue.netMinor), tone: 'success' },
        { label: 'إجمالي التحصيل', value: money(payload.collections.totalMinor), tone: 'success' },
        { label: 'المقبوضات النقدية', value: money(payload.cash.receiptMinor), tone: 'info' },
        { label: 'الرصيد الافتتاحي للصندوق', value: money(payload.cash.openingMinor), tone: 'neutral' },
        { label: 'مستحقات الموردين', value: money(payload.payables.outstandingMinor), tone: 'warning' },
        { label: 'فروقات إقفال الورديات', value: money(payload.cash.shiftVarianceMinor), tone: 'warning' },
        { label: 'الخصومات', value: money(payload.revenue.discountMinor), tone: 'warning' },
        { label: 'المبيعات الملغاة', value: money(payload.revenue.cancelledMinor), tone: 'danger' },
      ];
      return {
        tab: 'financial',
        currency,
        scale,
        stats,
        blocks: [
          {
            title: 'التحصيل حسب طريقة الدفع',
            headers: ['الطريقة', 'الرمز', 'العمليات', 'المبلغ'],
            rows: payload.collections.byMethod.map((row) => [
              plain(row.name), code(row.code), plain(row.count), money(row.totalMinor),
            ]),
          },
          {
            title: 'الصندوق والورديات',
            headers: ['البيان', 'القيمة'],
            rows: [
              [plain('ورديات مفتوحة'), plain(payload.cash.openShifts)],
              [plain('ورديات مقفلة'), plain(payload.cash.closedShifts)],
              [plain('فروقات داخلة'), money(payload.cash.varianceInMinor)],
              [plain('فروقات خارجة'), money(payload.cash.varianceOutMinor)],
            ],
          },
          {
            title: 'الموردون والمستحقات',
            headers: ['البيان', 'العدد', 'المبلغ'],
            rows: [
              [plain('فواتير الموردين'), plain(payload.payables.invoiceCount), money(payload.payables.invoiceMinor)],
              [plain('مدفوعات الموردين'), plain(payload.payables.paymentCount), money(payload.payables.paidMinor)],
              [plain('متأخر عن الاستحقاق'), plain('—'), money(payload.payables.overdueMinor)],
            ],
          },
        ],
        notes: [
          'مؤشرات مشتقة للقراءة فقط من المبيعات والتحصيل وحركة الصندوق ومستندات الشراء؛ لا تُنشئ قيودًا ولا تعدّل أي فترة محاسبية.',
        ],
      };
    }
  }
}

export function buildSheet(report: ReportResult): ReportSheet {
  return buildCells(report);
}

/** Trim the sheet to the sections the manager chose to keep. */
export function visibleSheet(sheet: ReportSheet, hidden: string[]): ReportSheet {
  return { ...sheet, blocks: sheet.blocks.filter((block) => !hidden.includes(block.title)) };
}
