const SQLITE_INTEGER_MAX = 9_223_372_036_854_775_807n;

function integer(value, name) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  throw new TypeError(`${name} must be an exact integer (BigInt, integer string, or safe integer).`);
}

function positiveInteger(value, name) {
  const parsed = integer(value, name);
  if (parsed <= 0n || parsed > SQLITE_INTEGER_MAX) {
    throw new RangeError(`${name} must be between 1 and SQLite's signed 64-bit integer maximum.`);
  }
  return parsed;
}

function gcd(left, right) {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export function normalizeConversion({ numerator, denominator }) {
  const n = positiveInteger(numerator, 'numerator');
  const d = positiveInteger(denominator, 'denominator');
  const divisor = gcd(n, d);
  return Object.freeze({ numerator: n / divisor, denominator: d / divisor });
}

/**
 * Converts an exact entered quantity through an exact product-unit ratio.
 * Returns a BigInt base quantity; callers serialize it as a decimal string for JSON.
 */
export function convertToBase({
  quantityNumerator,
  quantityDenominator = 1,
  conversionNumerator,
  conversionDenominator,
  precisionPolicy = 'integer'
}) {
  if (!['integer', 'decimal'].includes(precisionPolicy)) {
    throw new TypeError('precisionPolicy must be integer or decimal.');
  }
  const qn = positiveInteger(quantityNumerator, 'quantityNumerator');
  const qd = positiveInteger(quantityDenominator, 'quantityDenominator');
  const conversion = normalizeConversion({
    numerator: conversionNumerator,
    denominator: conversionDenominator
  });
  if (precisionPolicy === 'integer' && qd !== 1n) {
    throw new RangeError('This unit accepts whole entered quantities only.');
  }

  const numerator = qn * conversion.numerator;
  const denominator = qd * conversion.denominator;
  const divisor = gcd(numerator, denominator);
  const reducedNumerator = numerator / divisor;
  const reducedDenominator = denominator / divisor;
  if (reducedDenominator !== 1n) {
    throw new RangeError('The entered quantity does not convert to a whole base-unit quantity.');
  }
  if (reducedNumerator > SQLITE_INTEGER_MAX) {
    throw new RangeError('The converted quantity exceeds SQLite signed 64-bit integer range.');
  }
  return reducedNumerator;
}

export function normalizeLookupCode(value, name = 'code') {
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string.`);
  const normalized = value.normalize('NFKC').trim().toLocaleLowerCase('und');
  if (!normalized || normalized.length > 256) throw new RangeError(`${name} is empty or too long.`);
  return normalized;
}

export function normalizeSearchText(value, name = 'search text') {
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string.`);
  const normalized = value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('und');
  if (!normalized || normalized.length > 512) throw new RangeError(`${name} is empty or too long.`);
  return normalized;
}

export const SQLITE_MAX_INTEGER = SQLITE_INTEGER_MAX;
