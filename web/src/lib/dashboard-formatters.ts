import { formatCurrency, formatNumber } from './formatters';

export type SalesSummaryInput = {
  salesTotalMinor?: string | null | undefined;
  salesCount: number;
  currencyCode?: string | undefined;
  minorUnitScale?: number | undefined;
  salesMixedCurrency?: boolean | undefined;
};

export function salesSummaryLabels(today: SalesSummaryInput) {
  const amount = today.salesMixedCurrency
    ? 'عملات متعددة؛ راجع التقرير'
    : today.salesTotalMinor !== undefined &&
        today.salesTotalMinor !== null &&
        today.currencyCode &&
        today.minorUnitScale !== undefined
      ? formatCurrency(today.salesTotalMinor, today.minorUnitScale, today.currencyCode)
      : 'قيمة المبيعات غير متاحة';
  return {
    amount,
    count: formatNumber(today.salesCount),
  };
}
