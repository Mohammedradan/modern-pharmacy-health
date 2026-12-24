import { describe, expect, it } from 'vitest';
import { currencyDisplay, formatArabicCount, formatCurrency, formatDateTime } from '../src/lib/formatters';

describe('shared formatting', () => {
  it('formats minor-unit currency with exact scale, Western digits and the Yemeni symbol', () => {
    expect(currencyDisplay('YER')).toBe('ر.ي');
    expect(currencyDisplay('SAR')).toBe('SAR');
    expect(formatCurrency('86282000', 2, 'YER')).toBe('862,820.00 ر.ي');
    expect(formatCurrency('7', 2, 'YER')).toBe('0.07 ر.ي');
    expect(formatCurrency('-1234567', 3, 'USD')).toBe('-1,234.567 USD');
    expect(formatCurrency(1200n, 0, '')).toBe('1,200');
    expect(() => formatCurrency('100', 7, 'YER')).toThrow(RangeError);
  });

  it('uses Arabic zero, singular, dual, few, many and other forms', () => {
    const forms = {
      zero: 'لا مواقع نشطة',
      one: 'موقع نشط واحد',
      two: 'موقعان نشطان',
      few: '{count} مواقع نشطة',
      many: '{count} موقعًا نشطًا',
      other: '{count} موقع نشط',
    };
    expect(formatArabicCount(0, forms)).toBe('لا مواقع نشطة');
    expect(formatArabicCount(1, forms)).toBe('موقع نشط واحد');
    expect(formatArabicCount(2, forms)).toBe('موقعان نشطان');
    expect(formatArabicCount(3, forms)).toBe('3 مواقع نشطة');
    expect(formatArabicCount(11, forms)).toBe('11 موقعًا نشطًا');
    expect(formatArabicCount(100, forms)).toBe('100 موقع نشط');
    expect(() => formatArabicCount(-1, forms)).toThrow(RangeError);
  });

  it('formats Gregorian dates with Western digits and supports explicit local timezones', () => {
    const value = '2026-12-18T00:00:00.000Z';
    expect(formatDateTime(value, { hour: '2-digit', minute: '2-digit' }, 'Asia/Aden')).not.toMatch(/[٠-٩]/);
  });
});
