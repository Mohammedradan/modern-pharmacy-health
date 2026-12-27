import { it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ReportsKpiStrip, SalesTrendChart, TopMovingChart, CategoryDonutChart } from '../src/reports/ReportsCharts';
import type { ReportsDashboard } from '../src/reports/reports-dashboard';

afterEach(() => cleanup());

const dashboard: ReportsDashboard = {
  tab: 'dashboard',
  branchId: 'A',
  range: { from: '2026-05-25', to: '2026-06-01' },
  base: { code: 'YER', scale: 2 },
  kpis: {
    totalSalesMinor: '1500000',
    grossSalesMinor: '1600000',
    discountMinor: '100000',
    salesCount: 12,
    netProfitMinor: '450000',
    inventoryValueMinor: '9875500',
    nearExpiryCount: 3,
    nearExpiryBatchCount: 2,
    nearExpiryQuantity: '140',
    lowStockCount: 4,
  },
  salesTrend: [
    { day: '2026-05-30', count: 5, netMinor: '600000', grossMinor: '650000' },
    { day: '2026-06-01', count: 7, netMinor: '900000', grossMinor: '950000' },
  ],
  topProducts: [
    { sku: 'PARA-500', name: 'باراسيتامول ٥٠٠', quantity: 120, orderCount: 9, valueMinor: '900000' },
    { sku: 'AMOX-250', name: 'أموكسيسيلين ٢٥٠', quantity: 40, orderCount: 4, valueMinor: '600000' },
  ],
  leastMoving: [
    { sku: 'VITC-1000', name: 'فيتامين سي', category: 'مكملات', quantity: 8 },
  ],
  salesByCategory: [
    { categoryId: 'c1', category: 'مسكنات', quantity: 120, totalMinor: '900000' },
    { categoryId: 'c2', category: 'مضادات حيوية', quantity: 40, totalMinor: '600000' },
  ],
};

const empty: ReportsDashboard = {
  ...dashboard,
  kpis: {
    totalSalesMinor: '0', grossSalesMinor: '0', discountMinor: '0', salesCount: 0,
    netProfitMinor: '0', inventoryValueMinor: '0', nearExpiryCount: 0,
    nearExpiryBatchCount: 0, nearExpiryQuantity: '0', lowStockCount: 0,
  },
  salesTrend: [],
  topProducts: [],
  leastMoving: [],
  salesByCategory: [],
};

it('renders the five KPI cards from the dashboard payload', () => {
  render(<ReportsKpiStrip dashboard={dashboard} />);
  for (const label of ['إجمالي المبيعات', 'صافي الربح', 'قيمة المخزون', 'أصناف قريبة الصلاحية', 'تحت حدّ الطلب']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(screen.getByText(/15,000\.00/)).toBeTruthy();
  expect(screen.getByText(/4,500\.00/)).toBeTruthy();
  expect(screen.getByText(/98,755\.00/)).toBeTruthy();
  expect(screen.getByText('12 عملية مرحّلة')).toBeTruthy();
});

it('renders the sales trend, bars and category donut from real series', () => {
  const { container } = render(
    <>
      <SalesTrendChart dashboard={dashboard} />
      <TopMovingChart dashboard={dashboard} />
      <CategoryDonutChart dashboard={dashboard} />
    </>,
  );
  expect(screen.getByRole('img', { name: /مسار المبيعات اليومية/ })).toBeTruthy();
  expect(screen.getAllByText('باراسيتامول ٥٠٠').length).toBeGreaterThan(0);
  expect(screen.getByText('فيتامين سي')).toBeTruthy();
  expect(screen.getByRole('img', { name: 'توزيع المبيعات حسب التصنيف' })).toBeTruthy();
  expect(screen.getAllByText(/مسكنات/).length).toBeGreaterThan(0);
  // Donut legend carries the share of the leading category (60%).
  expect(container.textContent).toContain('60');
  // Every chart point stays keyboard reachable; no emoji anywhere.
  expect(container.querySelectorAll('[tabindex]')).not.toHaveLength(0);
  expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
});

it('shows explicit empty states instead of invented geometry', () => {
  render(
    <>
      <SalesTrendChart dashboard={empty} />
      <TopMovingChart dashboard={empty} />
      <CategoryDonutChart dashboard={empty} />
    </>,
  );
  expect(screen.getByText('لا توجد مبيعات مرحّلة في الفترة المختارة لعرض مسار المبيعات.')).toBeTruthy();
  expect(screen.getByText('لا توجد أصناف لها حركة أو مخزون راكد في الفترة المختارة.')).toBeTruthy();
  expect(screen.getByText('لا توجد مبيعات مصنّفة في الفترة المختارة لعرض التوزيع.')).toBeTruthy();
});
