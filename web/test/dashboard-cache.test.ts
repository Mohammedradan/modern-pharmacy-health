import { afterEach, expect, it, vi } from 'vitest';
import type { Summary } from '../src/dashboard';
import {
  clearDashboardSummaryCache,
  dashboardSummaryCacheIsCurrent,
  dashboardSummaryCacheRevision,
  readDashboardSummaryCache,
  writeDashboardSummaryCache,
} from '../src/dashboard-cache';

const data: Summary = {
  branchId: 'b',
  branchName: 'الفرع',
  asOf: '2026-12-16T06:00:00.000Z',
  today: { orders: 4, salesCount: 3 },
  recentOrders: [{
    orderNumber: 'ORD-100',
    name: 'اسم عميل',
    status: 'submitted',
    submittedAt: '2026-12-16T05:00:00.000Z',
    totalMinor: 1000,
  }],
};
afterEach(() => {
  clearDashboardSummaryCache();
  vi.useRealTimers();
});

it('scopes summary cache by viewer, branch, permissions and allowed pages', () => {
  writeDashboardSummaryCache('u', 'b', ['orders.read'], ['/app/dashboard'], data);
  expect(readDashboardSummaryCache('u', 'b', ['orders.read'], ['/app/dashboard'])?.data.branchId).toBe('b');
  expect(readDashboardSummaryCache('other', 'b', ['orders.read'], ['/app/dashboard'])).toBeUndefined();
  expect(readDashboardSummaryCache('u', 'other', ['orders.read'], ['/app/dashboard'])).toBeUndefined();
  expect(readDashboardSummaryCache('u', 'b', ['inventory.read'], ['/app/dashboard'])).toBeUndefined();
  expect(readDashboardSummaryCache('u', 'b', ['orders.read'], ['/app/orders'])).toBeUndefined();
});

it('uses a 45-second freshness window and drops entries after five minutes', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T06:00:00.000Z'));
  writeDashboardSummaryCache('u', 'b', [], ['/app/dashboard'], data);
  expect(readDashboardSummaryCache('u', 'b', [], ['/app/dashboard'])?.fresh).toBe(true);
  vi.advanceTimersByTime(46_000);
  expect(readDashboardSummaryCache('u', 'b', [], ['/app/dashboard'])?.fresh).toBe(false);
  vi.advanceTimersByTime(5 * 60_000);
  expect(readDashboardSummaryCache('u', 'b', [], ['/app/dashboard'])).toBeUndefined();
});

it('does not retain customer names or order payment totals and supports generation invalidation', () => {
  const before = dashboardSummaryCacheRevision();
  writeDashboardSummaryCache('u', 'b', [], ['/app/dashboard'], data);
  const cached = readDashboardSummaryCache('u', 'b', [], ['/app/dashboard']);
  expect(cached?.data.recentOrders).toBeUndefined();
  expect('salesTotalMinor' in (cached?.data.today ?? {})).toBe(false);
  clearDashboardSummaryCache();
  expect(dashboardSummaryCacheIsCurrent(before)).toBe(false);
  expect(readDashboardSummaryCache('u', 'b', [], ['/app/dashboard'])).toBeUndefined();
});
