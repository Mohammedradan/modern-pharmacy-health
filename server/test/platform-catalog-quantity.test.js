import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertToBase, normalizeConversion, normalizeLookupCode,
  normalizeSearchText, SQLITE_MAX_INTEGER
} from '../src/platform/catalog/quantity.js';

test('normalizes conversion ratios using exact BigInt arithmetic', () => {
  assert.deepEqual(normalizeConversion({ numerator: '100', denominator: '10' }), {
    numerator: 10n, denominator: 1n
  });
});

test('converts carton/strip/tablet quantities without floating point', () => {
  const tabletsPerCarton = convertToBase({
    quantityNumerator: 10, conversionNumerator: 100, conversionDenominator: 1
  });
  const tabletsSold = convertToBase({
    quantityNumerator: 2, conversionNumerator: 10, conversionDenominator: 1
  }) + convertToBase({
    quantityNumerator: 1, conversionNumerator: 1, conversionDenominator: 1
  });
  assert.equal(tabletsPerCarton, 1000n);
  assert.equal(tabletsSold, 21n);
  assert.equal((tabletsPerCarton - tabletsSold).toString(), '979');
});

test('rejects fractional base quantities rather than rounding', () => {
  assert.throws(() => convertToBase({
    quantityNumerator: 1, conversionNumerator: 1, conversionDenominator: 2
  }), /whole base-unit quantity/);
});

test('enforces entered precision and positive bounded factors', () => {
  assert.throws(() => convertToBase({
    quantityNumerator: 1, quantityDenominator: 2,
    conversionNumerator: 10, conversionDenominator: 1,
    precisionPolicy: 'integer'
  }), /whole entered quantities/);
  assert.throws(() => normalizeConversion({ numerator: 0, denominator: 1 }), /between 1/);
  assert.throws(() => normalizeConversion({ numerator: '1.5', denominator: 1 }), /exact integer/);
  assert.throws(() => convertToBase({
    quantityNumerator: SQLITE_MAX_INTEGER.toString(),
    conversionNumerator: 2, conversionDenominator: 1
  }), /exceeds SQLite/);
});

test('normalizes lookup and Arabic search text without changing display input', () => {
  assert.equal(normalizeLookupCode('  SKU-ABC  '), 'sku-abc');
  assert.equal(normalizeSearchText('  دواء   ضغط  '), 'دواء ضغط');
});
