import { expect, it } from 'vitest';
import { cacheSafeSummary, type Summary } from '../src/dashboard';

it('omits customer/order details and payment totals from the browser summary cache', () => {
  const live: Summary = {
    branchId: 'branch-test',
    branchName: 'فرع الاختبار',
    asOf: '2026-12-16T08:00:00.000Z',
    today: { orders: 4, salesTotalMinor: '12500', salesCount: 3, currencyCode: 'YER', minorUnitScale: 2 },
    recentOrders: [{
      orderNumber: 'ORD-TEST-001',
      name: 'اسم عميل تجريبي',
      status: 'submitted',
      submittedAt: '2026-12-16T07:55:00.000Z',
      totalMinor: '12500',\n      currencyCode: 'YER',\n      minorUnitScale: 2,
    }],
  };
  const cached = cacheSafeSummary(live);
  expect(cached.today).toEqual({ orders: 4, salesCount: 3, currencyCode: 'YER', minorUnitScale: 2 });
  expect(cached).not.toHaveProperty('recentOrders');
  expect(JSON.stringify(cached)).not.toContain('اسم عميل تجريبي');
  expect(JSON.stringify(cached)).not.toContain('ORD-TEST-001');
  expect(JSON.stringify(cached)).not.toContain('12500');
});
