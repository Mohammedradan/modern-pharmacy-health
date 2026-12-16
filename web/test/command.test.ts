import { afterEach, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));

import { writer } from '../src/command';
import {
  activateSummaryContext,
  clearSummaryCache,
  readSummary,
  writeSummary,
} from '../src/summary-cache';

afterEach(() => {
  clearSummaryCache();
  request.mockReset();
});

it('invalidates dashboard data before an uncertain write response', async () => {
  const key = 'user|branch|inventory.adjust';
  const generation = activateSummaryContext(key);
  expect(writeSummary(key, generation, { inventory: 2 })).toBe(true);
  request.mockRejectedValueOnce(new TypeError('network response lost'));

  await expect(writer('branch')({
    path: '/inventory/adjustments',
    method: 'POST',
    body: { productId: 'product-test', quantity: '1' },
  })).rejects.toThrow('network response lost');

  expect(readSummary(key)).toBeUndefined();
});
