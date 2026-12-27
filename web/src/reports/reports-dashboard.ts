import { z } from 'zod';
import { api } from '../dashboard';
import { isRecord } from '../lib/errors';
import { filterKeys, type ReportFilters } from './reports-model';

/**
 * Read model for `/api/v1/admin/reports-dashboard`: the KPI strip and the
 * three chart series behind the reports screen. It is a separate read from
 * the per-tab report so switching tabs never refetches the aggregates, and a
 * failure here degrades to empty charts instead of blocking the tables.
 */
const text = z.string();
const minor = text.regex(/^-?\d+$/);
const count = z.int().nonnegative();
const scan = z.union([z.number(), text]).transform((value) => (typeof value === 'number' ? value : Number(value)));

export const reportsDashboardSchema = z.object({
  tab: z.literal('dashboard'),
  branchId: text,
  range: z.object({ from: text, to: text }),
  base: z.object({ code: text, scale: count.max(6) }),
  kpis: z.object({
    totalSalesMinor: minor,
    grossSalesMinor: minor,
    discountMinor: minor,
    salesCount: count,
    netProfitMinor: minor,
    inventoryValueMinor: minor,
    nearExpiryCount: count,
    nearExpiryBatchCount: count,
    nearExpiryQuantity: minor,
    lowStockCount: count,
  }),
  salesTrend: z.array(z.object({
    day: text, count, netMinor: minor, grossMinor: minor,
  })),
  topProducts: z.array(z.object({
    sku: text, name: text, quantity: scan, orderCount: count, valueMinor: minor,
  })),
  leastMoving: z.array(z.object({
    sku: text, name: text, category: text.nullable(), quantity: scan,
  })),
  salesByCategory: z.array(z.object({
    categoryId: text.nullable(), category: text, quantity: scan, totalMinor: minor,
  })),
});

export type ReportsDashboard = z.infer<typeof reportsDashboardSchema>;

export class ReportsDashboardShapeError extends Error {
  constructor() {
    super('تعذّر التحقق من مؤشرات الأداء. حدّث الصفحة ثم أعد المحاولة.');
    this.name = 'ReportsDashboardShapeError';
  }
}

export function dashboardQuery(filters: ReportFilters): string {
  const params = new URLSearchParams({
    workspace: '1',
    from: filters.from,
    to: filters.to,
    branchId: filters.branchId,
    expectedBranchId: filters.branchId,
  });
  for (const key of filterKeys) if (filters[key]) params.set(key, filters[key] as string);
  return params.toString();
}

export async function readReportsDashboard(
  filters: ReportFilters,
  signal: AbortSignal,
): Promise<ReportsDashboard> {
  const response = await api.request('/admin/reports-dashboard?' + dashboardQuery(filters), {
    signal,
    expectedBranch: filters.branchId,
  });
  const raw = isRecord(response) ? response.dashboard : undefined;
  if (!isRecord(raw)) throw new ReportsDashboardShapeError();
  const parsed = reportsDashboardSchema.safeParse(raw);
  if (!parsed.success) throw new ReportsDashboardShapeError();
  if (parsed.data.branchId !== filters.branchId) throw new ReportsDashboardShapeError();
  if (parsed.data.range.from !== filters.from || parsed.data.range.to !== filters.to) {
    throw new ReportsDashboardShapeError();
  }
  return parsed.data;
}
