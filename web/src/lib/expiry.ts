import { formatArabicCount, formatDate } from './formatters';

/** Whole days between two calendar dates in `YYYY-MM-DD` form. */
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000);

/** The same inclusive window the server uses for its near-expiry alerts. */
export const isNearExpiry = (date: string | null, today: string, alertDays: number) =>
  !!date && daysBetween(today, date) <= alertDays;

export const expiryDay = (date: string) => formatDate(date.slice(0, 10) + 'T00:00:00Z', 'UTC');

export const daysLeft = (date: string, today: string) =>
  formatArabicCount(Math.max(0, daysBetween(today, date)), {
    zero: 'أقل من يوم',
    one: 'يوم واحد',
    two: 'يومان',
    few: '{count} أيام',
    many: '{count} يومًا',
    other: '{count} يوم',
  });
