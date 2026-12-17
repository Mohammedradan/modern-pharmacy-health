import test from 'node:test';
import assert from 'node:assert/strict';
import { pagesFor } from '../public/platform-session.js';
import { dockItems } from '../public/care-nav.js';

const links = (role, permissions) => dockItems(pagesFor({roles: [role], permissions}), role === 'customer')
  .map(item => item.href);

test('the mobile dock follows available destinations, not a hard-coded staff role', () => {
  assert.deepEqual(links('courier', ['fulfillment.deliver.assigned']), ['/admin.html', '/courier.html']);
  assert.deepEqual(links('accountant', ['reports.read']), ['/admin.html', '/reports.html']);
  assert.deepEqual(links('owner', ['reports.read', 'inventory.read', 'orders.read', 'prescriptions.read']),
    ['/admin.html', '/operations.html', '/prescriptions.html', '/inventory.html']);
});

test('customer dock exposes store, offers, orders and cart in a stable order', () => {
  assert.deepEqual(links('customer', []), []);
  assert.deepEqual(links('customer', ['customer.self.read']), [
    '/storefront.html#view-shop', '/storefront.html#offers-section',
    '/storefront.html#order-history', '/storefront.html#shop-cart'
  ]);
  const pages = pagesFor({roles: ['customer'], permissions: ['customer.self.read']});
  assert.deepEqual(pages.map(page => page.path), [
    '/storefront.html', '/treatment-request.html', '/customer-prescriptions.html', '/customer-support.html'
  ]);
});

test('customer care, prescription, support and account screens remain available from the permission-filtered menu', () => {
  const pages = pagesFor({roles: ['customer'], permissions: ['customer.self.read']});
  assert.ok(pages.some(page => page.path === '/treatment-request.html'));
  assert.ok(pages.some(page => page.path === '/customer-prescriptions.html'));
  assert.ok(pages.some(page => page.path === '/customer-support.html'));
});

test('branch sales workspace is shown for sale readers, not for order access alone', () => {
  assert.deepEqual(links('cashier', ['sales.sale.read', 'orders.read']),
    ['/admin.html', '/pos.html', '/operations.html']);
  assert.deepEqual(links('accountant', ['sales.sale.read']), ['/admin.html', '/pos.html']);
  assert.deepEqual(links('pharmacist', ['orders.read']), ['/admin.html', '/operations.html']);
});
