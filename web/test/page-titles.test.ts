import { expect, it } from 'vitest';
import { pageTitleForPath } from '../src/lib/page-titles';

it('uses one contextual title for every requested administrative route', () => {
  const expected: Record<string, string> = {
    '/app/dashboard': 'لوحة الإدارة | الصيدلية الحديثة',
    '/app/accounting': 'المحاسبة | الصيدلية الحديثة',
    '/app/review': 'المراجعات | الصيدلية الحديثة',
    '/app/support': 'الدعم الفني | الصيدلية الحديثة',
    '/app/categories': 'الفئات والجهات | الصيدلية الحديثة',
    '/app/publishing': 'العروض والنشر | الصيدلية الحديثة',
    '/app/entities': 'طلبات الجهات | الصيدلية الحديثة',
    '/app/reports': 'التقارير والتحليلات | الصيدلية الحديثة',
  };
  for (const [path, title] of Object.entries(expected)) expect(pageTitleForPath(path)).toBe(title);
  expect(pageTitleForPath('/app/unknown')).toBe('الصيدلية الحديثة');
});
