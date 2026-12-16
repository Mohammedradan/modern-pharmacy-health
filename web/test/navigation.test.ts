import { expect, it } from 'vitest';
import { groupNavigation } from '../src/config/navigation';

it('groups only authorized destinations and never duplicates a path or the home link', () => {
  const pages = [
    { path: '/app/dashboard', label: 'home', icon: 'dashboard' },
    { path: '/app/orders', label: 'orders', icon: 'orders' },
    { path: '/app/orders', label: 'duplicate', icon: 'orders' },
    { path: '/app/inventory', label: 'inventory', icon: 'inventory' },
    { path: '/app/new-service', label: 'other', icon: 'menu' },
  ];
  const groups = groupNavigation(pages);
  expect(groups.map((group) => group.title)).toEqual(['التشغيل اليومي والصرف', 'سلسلة الإمداد والمخزون', 'خدمات أخرى']);
  expect(groups.flatMap((group) => group.pages.map((page) => page.path))).toEqual(['/app/orders', '/app/inventory', '/app/new-service']);
});
