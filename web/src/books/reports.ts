import { z } from 'zod';
import { api } from '../dashboard';
import { isRecord } from '../lib/errors';
import { base, count, formatter, minor, text, type Sheet, type Tab, type Range } from './model';
const status: Record<string, string> = {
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
const item = z.object({ sku: text, name: text });
const stock = item.extend({ unit: text, quantity: z.int() });
const totals = z.object({ count, totalMinor: minor });
const report = z.discriminatedUnion('tab', [
  z.object({
    tab: z.literal('sales'),
    orders: z.object({ count, valueMinor: minor, byStatus: z.record(text, count) }),
    postedCount: count,
    postedTotalMinor: minor,
    sales: z.array(totals.extend({ status: text, discountMinor: minor, taxMinor: minor })),
  }),
  z.object({
    tab: z.literal('purchasing'),
    invoices: totals.extend({ overdueCount: count, overdueMinor: minor }),
    payments: totals,
    suppliers: z.array(
      z.object({
        code: text,
        name: text,
        invoiceMinor: minor,
        paidMinor: minor,
        returnMinor: minor,
        balanceMinor: minor,
      }),
    ),
  }),
  z.object({
    tab: z.literal('inventory'),
    thresholds: z.object({ lowStockThreshold: count, expiryAlertDays: count }),
    expired: z.object({ batchCount: count, quantity: minor }),
    lowStock: z.array(stock),
    nearExpiry: z.array(stock.extend({ batchNumber: text.nullable(), expiryDate: text })),
  }),
  z.object({
    tab: z.literal('activity'),
    topProducts: z.array(item.extend({ quantity: minor, orderCount: count, valueMinor: minor })),
    fulfillmentStatus: z.array(z.object({ status: text, deliveryMethod: text, count })),
    couriers: z.array(z.object({ courierName: text, assigned: count, delivered: count })),
    dailyOrders: z.array(z.object({ day: text, count })),
  }),
]);
export async function operational(branch: string, tab: Tab, range: Range): Promise<Sheet> {
  const query = new URLSearchParams({
    workspace: '1',
    expectedBranchId: branch,
    tab,
    ...(tab === 'inventory' ? {} : range),
  });
  const response = await api.request('/admin/reports?' + query);
  const raw = isRecord(response) ? response.report : undefined;
  const meta = z
    .object({
      branchId: z.literal(branch),
      base,
      tab: z.literal(tab),
      range: z.object({ from: text, to: text }),
    })
    .parse(raw);
  if (tab !== 'inventory' && (meta.range.from !== range.from || meta.range.to !== range.to))
    throw Error();
  const r = report.parse(raw),
    fmt = formatter(meta.base),
    currency = meta.base.code;
  switch (r.tab) {
    case 'sales':
      return {
        currency,
        stats: [
          ['المبيعات المرحلة', fmt(r.postedTotalMinor)],
          ['عمليات البيع المرحلة', r.postedCount],
          ['قيمة الطلبات', fmt(r.orders.valueMinor)],
          ['عدد الطلبات', r.orders.count],
        ],
        blocks: [
          {
            title: 'الطلبات حسب الحالة',
            headers: ['الحالة', 'عدد الطلبات'],
            rows: Object.entries(r.orders.byStatus).map(([key, n]) => ({
              cells: [status[key] ?? key, n],
              share: n / (r.orders.count || 1),
            })),
          },
          {
            title: 'المبيعات حسب الحالة',
            headers: ['الحالة', 'العدد', 'الإجمالي', 'الخصم', 'الضريبة'],
            rows: r.sales.map((s) => ({
              cells: [
                status[s.status] ?? s.status,
                s.count,
                fmt(s.totalMinor),
                fmt(s.discountMinor),
                fmt(s.taxMinor),
              ],
            })),
          },
        ],
      };
    case 'purchasing':
      return {
        currency,
        stats: [
          ['قيمة الفواتير (' + r.invoices.count + ')', fmt(r.invoices.totalMinor)],
          ['المدفوعات (' + r.payments.count + ')', fmt(r.payments.totalMinor)],
          ['قيمة فواتير تجاوزت الاستحقاق', fmt(r.invoices.overdueMinor)],
          ['عددها', r.invoices.overdueCount],
        ],
        note: 'قيمة فواتير الاستحقاق إجمالية قبل خصم السداد والمردودات. أرصدة الموردين تشمل كل الفترات.',
        blocks: [
          {
            title: 'ذمم الموردين · كل الفترات',
            headers: ['المورد', 'الفواتير', 'المدفوعات', 'المردودات', 'الرصيد'],
            rows: r.suppliers.map((s) => ({
              cells: [
                s.code + ' · ' + s.name,
                fmt(s.invoiceMinor),
                fmt(s.paidMinor),
                fmt(s.returnMinor),
                fmt(s.balanceMinor),
              ],
            })),
          },
        ],
      };
    case 'inventory':
      return {
        currency: '',
        stats: [
          ['الحد المنخفض', r.thresholds.lowStockThreshold],
          ['تنبيه الصلاحية بالأيام', r.thresholds.expiryAlertDays],
          ['دفعات منتهية بالمواقع', r.expired.batchCount],
          ['الكمية المنتهية', r.expired.quantity],
        ],
        note: 'لقطة حالية · أول 200 نتيجة لكل قائمة.',
        blocks: [
          {
            title: 'المخزون المنخفض',
            headers: ['الصنف', 'الوحدة', 'الكمية'],
            rows: r.lowStock.map((i) => ({ cells: [i.sku + ' · ' + i.name, i.unit, i.quantity] })),
          },
          {
            title: 'دفعات قريبة الانتهاء',
            headers: ['الصنف', 'الدفعة', 'تاريخ الانتهاء', 'الكمية', 'الوحدة'],
            rows: r.nearExpiry.map((i) => ({
              cells: [i.sku + ' · ' + i.name, i.batchNumber ?? '—', i.expiryDate, i.quantity, i.unit],
            })),
          },
        ],
      };
    case 'activity':
      return {
        currency,
        stats: [],
        blocks: [
          {
            title: 'الأصناف الأكثر طلبًا · أول 20',
            headers: ['الصنف', 'الكمية', 'الطلبات', 'القيمة'],
            rows: r.topProducts.map((i) => ({
              cells: [i.sku + ' · ' + i.name, i.quantity, i.orderCount, fmt(i.valueMinor)],
            })),
          },
          {
            title: 'حالات التسليم',
            headers: ['الحالة', 'الطريقة', 'العدد'],
            rows: r.fulfillmentStatus.map((i) => ({
              cells: [
                status[i.status] ?? i.status,
                i.deliveryMethod === 'delivery' ? 'توصيل' : 'استلام',
                i.count,
              ],
            })),
          },
          {
            title: 'نشاط المندوبين · أول 20',
            headers: ['المندوب', 'المسندة', 'المسلّمة'],
            rows: r.couriers.map((i) => ({ cells: [i.courierName, i.assigned, i.delivered] })),
          },
          {
            title: 'الطلبات اليومية',
            headers: ['اليوم', 'العدد'],
            rows: r.dailyOrders.map((i) => ({ cells: [i.day, i.count] })),
          },
        ],
      };
  }
}
