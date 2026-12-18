import { expect, it } from 'vitest';
import { salesSummaryLabels } from '../src/lib/dashboard-formatters';

it('formats the daily dashboard amount in its returned currency and scale', () => {
  expect(salesSummaryLabels({
    salesTotalMinor: '12500',
    salesCount: 3,
    currencyCode: 'YER',
    minorUnitScale: 2,
  })).toEqual({ amount: '125.00 ر.ي', count: '3 عمليات بيع' });
});

it("does not render a false total when the day's posted sales use multiple currencies", () => {
  expect(salesSummaryLabels({
    salesTotalMinor: null,
    salesCount: 4,
    salesMixedCurrency: true,
  })).toEqual({ amount: 'عملات متعددة؛ راجع التقرير', count: '4 عمليات بيع' });
});

it('does not guess a currency or scale when metadata is missing', () => {
  expect(salesSummaryLabels({
    salesTotalMinor: '12500',
    salesCount: 1,
  })).toEqual({ amount: 'قيمة المبيعات غير متاحة', count: 'عملية بيع واحدة' });
});
