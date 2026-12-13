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

test('customer shortcuts require self access and keep cart and history distinct', () => {
  assert.deepEqual(links('customer', []), []);
  assert.deepEqual(links('customer', ['customer.self.read']), [
    '/storefront.html#view-shop', '/storefront.html#order-history',
    '/treatment-request.html', '/storefront.html#shop-cart'
  ]);
});

test('branch sales workspace is shown for sale readers, not for order access alone', () => {
  assert.deepEqual(links('cashier', ['sales.sale.read', 'orders.read']),
    ['/admin.html', '/pos.html', '/operations.html']);
  assert.deepEqual(links('accountant', ['sales.sale.read']), ['/admin.html', '/pos.html']);
  assert.deepEqual(links('pharmacist', ['orders.read']), ['/admin.html', '/operations.html']);
});
