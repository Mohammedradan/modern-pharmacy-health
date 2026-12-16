import type { Page } from '../dashboard';

// The session module remains the authority for permissions. This only groups
// the destinations it returned; it must never grant access to a destination.
export const navigationGroups = [
  { title: 'التشغيل اليومي والصرف', paths: ['/app/pos', '/app/orders', '/app/review', '/app/courier'] },
  { title: 'سلسلة الإمداد والمخزون', paths: ['/app/inventory', '/app/catalog', '/app/purchasing', '/app/receiving', '/app/suppliers'] },
  { title: 'العملاء والجهات والتسويق', paths: ['/app/customers', '/app/support', '/app/categories', '/app/entities', '/app/publishing', '/app/store', '/app/care', '/app/help'] },
  { title: 'المالية والحوكمة والإعدادات', paths: ['/app/accounting', '/app/reports', '/app/staff', '/app/branches', '/app/audit', '/app/settings'] },
] as const;

export function groupNavigation(pages: Page[]) {
  const assigned = new Set<string>(['/app/dashboard']);
  const groups: { title: string; pages: Page[] }[] = navigationGroups.map(({ title, paths }) => ({
    title,
    pages: pages.filter((page) => {
      if (assigned.has(page.path) || !(paths as readonly string[]).includes(page.path)) return false;
      assigned.add(page.path);
      return true;
    }),
  }));
  const remaining = pages.filter((page) => {
    if (assigned.has(page.path)) return false;
    assigned.add(page.path);
    return true;
  });
  if (remaining.length) groups.push({ title: 'خدمات أخرى', pages: remaining });
  return groups.filter((group) => group.pages.length);
}
