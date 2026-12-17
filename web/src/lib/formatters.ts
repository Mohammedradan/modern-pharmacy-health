/** Shared Arabic formatting with Western digits and Gregorian dates. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat('ar-u-nu-latn', options).format(value);
}
export function formatDateTime(value: Date | number, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }) {
  return new Intl.DateTimeFormat('ar-u-nu-latn', { ...options, calendar: 'gregory' }).format(value);
}
