import { expect, it } from 'vitest';
import { groupNavigation } from '../src/config/navigation';
import { pagesFor } from '../src/lib/session';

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
  expect(groups.flatMap((group) => group.pages.map((page) => page.path))).toEqual([
    '/app/orders', '/app/inventory', '/app/new-service',
  ]);
});

it('filters role navigation by permission and preserves each destination for multi-role accounts', () => {
  const courierPages = pagesFor({
    roles: ['courier'],
    permissions: ['fulfillment.deliver.assigned'],
  }).filter((page) => page !== undefined);
  expect(courierPages.map((page) => page.path)).toEqual(['/admin.html', '/courier.html']);

  const combinedPages = pagesFor({
    roles: ['courier', 'customer'],
    permissions: ['fulfillment.deliver.assigned', 'customer.self.read'],
  }).filter((page) => page !== undefined);
  expect(combinedPages.map((page) => page.path)).toEqual([
    '/admin.html', '/courier.html', '/storefront.html', '/treatment-request.html',
    '/customer-prescriptions.html', '/customer-support.html',
  ]);
  expect(combinedPages.some((page) => page.path === '/staff-admin.html')).toBe(false);
});

it('keeps entity navigation isolated to the entity portal', () => {
  const pages = pagesFor({
    entity: { categoryName: 'عيادة' },
    roles: ['owner'],
    permissions: ['users.manage', 'entities.manage'],
  }).filter((page) => page !== undefined);
  expect(pages.map((page) => page.path)).toEqual(['/entity-portal.html']);
});
