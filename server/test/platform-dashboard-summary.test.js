import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeSalesTotals } from '../src/platform/services/dashboard.js';

test('dashboard sales totals preserve exact minor units and the currency scale', () => {
  assert.deepEqual(
    summarizeSalesTotals([
      { currencyCode: 'YER', minorUnitScale: 2, totalMinor: '9007199254740993', count: 3 },
    ]),
    {
      salesTotalMinor: '9007199254740993',
      salesCount: 3,
      currencyCode: 'YER',
      minorUnitScale: 2,
    },
  );
});

test('dashboard empty sales use the configured currency and exact zero', () => {
  assert.deepEqual(
    summarizeSalesTotals([], { currencyCode: 'YER', minorUnitScale: 2 }),
    { salesTotalMinor: '0', salesCount: 0, currencyCode: 'YER', minorUnitScale: 2 },
  );
});

test('dashboard refuses to add posted sales from different currencies', () => {
  assert.deepEqual(
    summarizeSalesTotals([
      { currencyCode: 'YER', minorUnitScale: 2, totalMinor: '5000', count: 2 },
      { currencyCode: 'USD', minorUnitScale: 2, totalMinor: '1200', count: 1 },
    ]),
    { salesTotalMinor: null, salesCount: 3, salesMixedCurrency: true },
  );
});
