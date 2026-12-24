/** Shared display formatters: Gregorian dates, Western digits and exact minor-unit money. */
export function formatNumber(value: number | bigint, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat('ar-YE-u-nu-latn', options).format(value);
}

export type DateInput = Date | number | string;

export function formatDateTime(
  value: DateInput,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
  timeZone?: string,
) {
  const date = value instanceof Date ? value : new Date(value);
  const dateOptions: Intl.DateTimeFormatOptions = {
    ...options,
    calendar: 'gregory',
    numberingSystem: 'latn',
  };
  if (timeZone) dateOptions.timeZone = timeZone;
  return new Intl.DateTimeFormat('ar-YE-u-nu-latn', dateOptions).format(date);
}

export function formatDate(value: DateInput, timeZone?: string) {
  return formatDateTime(value, { dateStyle: 'medium' }, timeZone);
}

export function formatTime(value: DateInput, timeZone?: string) {
  return formatDateTime(value, { hour: '2-digit', minute: '2-digit' }, timeZone);
}

const pluralRules = new Intl.PluralRules('ar');
export type ArabicCountForms = {
  zero?: string;
  one: string;
  two?: string;
  few: string;
  many?: string;
  other: string;
};

/**
 * Select an Arabic plural phrase. Include `{count}` in forms that need the
 * Western-digit count; forms without the token can express the count in words.
 */
export function formatArabicCount(count: number, forms: ArabicCountForms) {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('Arabic counts must be non-negative safe integers.');
  }
  const category = pluralRules.select(count);
  const phrase = forms[category] ?? forms.other;
  return phrase.replaceAll('{count}', formatNumber(count));
}

const currencyLabels: Record<string, string> = { YER: 'ر.ي' };

/** Display a currency code in Arabic without exposing raw ISO 'YER' in the UI. */
export function currencyDisplay(code: string) {
  return currencyLabels[code] ?? code;
}

/** Format an integer amount in minor units without floating-point conversion. */
export function formatCurrency(minor: string | number | bigint, scale: number, currencyCode: string) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 6) {
    throw new RangeError('Currency scale must be an integer between 0 and 6.');
  }
  if (typeof minor === 'number' && !Number.isSafeInteger(minor)) {
    throw new RangeError('Numeric minor units must be safe integers; pass an exact string or bigint.');
  }
  const source = String(minor);
  if (!/^-?\d+$/.test(source)) throw new TypeError('Minor units must be a signed integer.');
  if (currencyCode !== '' && !/^[A-Z]{3}$/.test(currencyCode)) {
    throw new TypeError('Currency code must be an uppercase three-letter code.');
  }
  const value = typeof minor === 'bigint' ? minor : BigInt(source);
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const factor = 10n ** BigInt(scale);
  const whole = absolute / factor;
  const fraction = scale ? '.' + String(absolute % factor).padStart(scale, '0') : '';
  const amount = (negative ? '-' : '') + whole.toLocaleString('en-US') + fraction;
  const label = currencyLabels[currencyCode] ?? currencyCode;
  return label ? `${amount} ${label}` : amount;
}
