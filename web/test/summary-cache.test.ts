import { afterEach, expect, it, vi } from 'vitest';
import {
  SUMMARY_FRESH_MS,
  SUMMARY_MAX_STALE_MS,
  activateSummaryContext,
  beginSummaryRead,
  clearSummaryCache,
  currentSummaryGeneration,
  invalidateSummaryCache,
  isLatestSummaryRead,
  readSummary,
  summaryContextKey,
  writeSummary,
} from '../src/summary-cache';

afterEach(() => clearSummaryCache());

it('serves a fresh in-memory summary and then marks it stale within the maximum window', () => {
  const context = 'user-a|branch-a|orders.read';
  const generation = activateSummaryContext(context);
  expect(writeSummary(context, generation, { orders: 3 }, 1000)).toBe(true);
  expect(readSummary(context, 1000)).toEqual({ data: { orders: 3 }, stale: false });
  expect(readSummary(context, 1000 + SUMMARY_FRESH_MS - 1)?.stale).toBe(false);
  expect(readSummary(context, 1000 + SUMMARY_FRESH_MS)?.stale).toBe(true);
  expect(readSummary(context, 1000 + SUMMARY_MAX_STALE_MS)).toBeUndefined();
});

it('isolates users, branches and permissions and rejects late writes after invalidation', () => {
  const first = activateSummaryContext('user-a|branch-a|orders.read');
  expect(writeSummary('user-a|branch-a|orders.read', first, { value: 'private' }, 1000)).toBe(true);
  activateSummaryContext('user-a|branch-b|orders.read');
  expect(readSummary('user-a|branch-b|orders.read', 1000)).toBeUndefined();
  expect(readSummary('user-a|branch-a|orders.read', 1000)).toBeUndefined();

  const second = activateSummaryContext('user-a|branch-b|orders.read');
  invalidateSummaryCache();
  expect(writeSummary('user-a|branch-b|orders.read', second, { value: 'late' }, 2000)).toBe(false);
  expect(readSummary('user-a|branch-b|orders.read', 2000)).toBeUndefined();
  expect(currentSummaryGeneration()).toBeGreaterThan(second);
});

it('clears the active context on logout and account changes', () => {
  const generation = activateSummaryContext('user-a|branch-a|orders.read');
  writeSummary('user-a|branch-a|orders.read', generation, { count: 1 }, 1000);
  clearSummaryCache();
  expect(readSummary('user-a|branch-a|orders.read', 1000)).toBeUndefined();
  const next = activateSummaryContext('user-b|branch-a|orders.read');
  expect(writeSummary('user-a|branch-a|orders.read', generation, { count: 2 }, 1000)).toBe(false);
  expect(writeSummary('user-b|branch-a|orders.read', next, { count: 3 }, 1000)).toBe(true);
});

it('normalizes the permissions portion of the context key independent of array order', () => {
  expect(summaryContextKey('user', 'branch', ['orders.read', 'inventory.read']))
    .toBe(summaryContextKey('user', 'branch', ['inventory.read', 'orders.read']));
  expect(summaryContextKey('user', 'branch', ['orders.read']))
    .not.toBe(summaryContextKey('user', 'branch', ['inventory.read']));
});

it('rejects out-of-order summary responses and cancels in-flight reads after writes', () => {
  const context = 'user|branch|orders.read';
  activateSummaryContext(context);
  const earlier = beginSummaryRead();
  const later = beginSummaryRead();
  expect(isLatestSummaryRead(earlier)).toBe(false);
  expect(isLatestSummaryRead(later)).toBe(true);
  invalidateSummaryCache();
  expect(isLatestSummaryRead(later)).toBe(false);
});

it('invalidates the active summary after a successful same-tab API mutation event', () => {
  const context = 'user|branch|orders.read';
  const generation = activateSummaryContext(context);
  writeSummary(context, generation, { orders: 3 }, 1000);
  const refresh = vi.fn();
  window.addEventListener('pharmacy:summary-context-changed', refresh);
  window.dispatchEvent(new Event('pharmacy:platform-mutated'));
  window.removeEventListener('pharmacy:summary-context-changed', refresh);
  expect(readSummary(context, 1000)).toBeUndefined();
  expect(refresh).toHaveBeenCalledOnce();
});

it('invalidates the active summary after a non-sensitive cross-tab storage signal', () => {
  const context = 'user|branch|orders.read';
  const generation = activateSummaryContext(context);
  writeSummary(context, generation, { orders: 3 }, 1000);
  const refresh = vi.fn();
  window.addEventListener('pharmacy:summary-context-changed', refresh);
  window.dispatchEvent(new StorageEvent('storage', {
    key: 'pharmacy.platform.cache.invalidate',
    newValue: '123456789',
  }));
  window.removeEventListener('pharmacy:summary-context-changed', refresh);
  expect(readSummary(context, 1000)).toBeUndefined();
  expect(refresh).toHaveBeenCalledOnce();
});
