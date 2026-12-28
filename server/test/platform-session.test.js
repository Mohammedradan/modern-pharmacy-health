import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  authPath, destinationFor, pagesFor, roleLabel, safeReturnTo, sessionUser
} from '../public/platform-session.js';

const owner = {
  roles: ['owner'],
  permissions: [
    'sales.sale.read', 'orders.read', 'inventory.read', 'catalog.product.read', 'purchasing.invoice.read',
    'inventory.receipt.post', 'prescriptions.read', 'customers.account.link',
    'support.manage', 'fulfillment.deliver.assigned',
    'reports.read','accounting.period.read', 'users.read', 'branches.manage', 'settings.manage', 'audit.read',
    'categories.manage', 'entities.manage', 'offers.publish', 'treatment_requests.read'
  ]
};
const entity = {
  roles: ['entity'],
  permissions: [],
  entity: { categoryName: 'صيدلية', categoryCode: 'pharmacy' }
};
const customer = { roles: ['customer'], permissions: ['customer.self.read'] };
const courier = { roles: ['courier'], permissions: ['fulfillment.deliver.assigned'] };
const paths = user => pagesFor(user).map(page => page.path);

test('the dashboard and the shared menu use the same authorized workspaces', () => {
  assert.deepEqual(paths(owner), [
    '/admin.html', '/pos.html', '/operations.html', '/inventory.html', '/catalog-browser.html', '/purchasing.html',
    '/receiving.html', '/prescriptions.html', '/customer-account-admin.html',
    '/staff-support.html', '/courier.html',
    '/reports.html', '/staff-admin.html', '/branches-admin.html', '/settings-admin.html',
    '/audit-logs.html', '/categories-admin.html', '/publishing-admin.html', '/entities-admin.html'
  ]);
  assert.deepEqual(paths(entity), ['/entity-portal.html']);
  assert.deepEqual(paths(customer), ['/storefront.html', '/treatment-request.html', '/customer-prescriptions.html', '/customer-support.html']);
  assert.deepEqual(paths(courier), ['/admin.html', '/courier.html']);
  assert.deepEqual(paths({ roles: ['pharmacist'], permissions: ['prescriptions.read','treatment_requests.read'] }),
    ['/admin.html', '/prescriptions.html', '/staff-support.html']);
  assert.deepEqual(paths({ roles: ['inventory_officer'], permissions: ['purchasing.return.read'] }),
    ['/admin.html', '/purchasing.html']);
  assert.deepEqual(paths({ roles: ['customer'], permissions: ['orders.read'] }), []);
  assert.deepEqual(paths({}), []);
  assert.equal(roleLabel(owner), 'مالك الصيدلية');
  assert.equal(roleLabel(customer), 'عميل');
  assert.equal(roleLabel(courier), 'مندوب توصيل');
});

test('post-login routing defaults to the dashboard for staff and the storefront for customers', () => {
  assert.equal(destinationFor(customer,'/app/care#treatment'),'/app/care#treatment');
  assert.equal(destinationFor(customer,'/app/review'),'/storefront.html');
  assert.equal(destinationFor(customer,'/app/help'),'/app/help');
  assert.equal(destinationFor(owner,'/app/help'),'/admin.html');
  assert.equal(destinationFor(owner,'/app/review'),'/app/review');
  assert.equal(destinationFor(customer,'/app/store#cart'),'/app/store#cart');
  assert.equal(destinationFor(owner,'/app/store#cart'),'/admin.html');
  assert.equal(destinationFor(owner,'/app/orders?status=submitted'),'/app/orders?status=submitted');
  assert.equal(destinationFor(courier,'/app/courier'),'/app/courier');
  assert.equal(destinationFor(customer,'/app/courier'),'/storefront.html');
  for (const path of ['/app/settings','/app/audit','/app/support', '/app/staff', '/app/branches','/app/orders','/app/purchasing','/app/receiving','/app/pos','/app/reports','/app/accounting']) {
    assert.equal(destinationFor(owner,path),path);
    assert.equal(destinationFor(courier,path),'/admin.html');
    assert.equal(destinationFor(customer,path),'/storefront.html');
  }
  assert.equal(destinationFor(owner, '/app/customers'), '/app/customers');
  assert.equal(destinationFor(customer, '/app/customers'), '/storefront.html');
  assert.equal(destinationFor(courier, '/app/suppliers'), '/admin.html');
  assert.equal(destinationFor({roles:['inventory_officer'], permissions:['purchasing.supplier.read']}, '/app/suppliers'), '/app/suppliers');
  assert.equal(destinationFor(owner, '/app/inventory#batches'), '/app/inventory#batches');
  assert.equal(destinationFor(courier, '/app/inventory'), '/admin.html');
  assert.equal(destinationFor(customer, '/app/inventory'), '/storefront.html');
  assert.equal(destinationFor(owner, '/app/catalog#new'), '/app/catalog#new');
  assert.equal(destinationFor(courier, '/app/catalog'), '/admin.html');
  assert.equal(destinationFor(customer, '/app/catalog'), '/storefront.html');
  assert.equal(destinationFor(owner, '/app/dashboard'), '/app/dashboard');
  assert.equal(destinationFor(customer, '/app/dashboard'), '/storefront.html');
  assert.equal(destinationFor(owner, '/app/guide'), '/app/guide');
  assert.equal(destinationFor(owner, '/app/guide#pos'), '/app/guide#pos');
  assert.equal(destinationFor(courier, '/app/guide'), '/app/guide');
  assert.equal(destinationFor(customer, '/app/guide'), '/storefront.html');
  assert.equal(destinationFor(owner, '/app/other'), '/admin.html');
  assert.equal(destinationFor(owner), '/admin.html');
  assert.equal(destinationFor(courier), '/admin.html');
  assert.equal(destinationFor(customer), '/storefront.html');
  assert.equal(destinationFor(customer, '/customer-support.html'), '/customer-support.html');
  assert.equal(destinationFor(owner, '/storefront.html'), '/admin.html');
  assert.equal(destinationFor(courier, '/inventory.html'), '/admin.html');
  assert.equal(destinationFor(customer, '/index.html'), '/storefront.html');
  assert.equal(destinationFor(customer, '/customer-account-admin.html'), '/storefront.html');
});

test('a protected destination survives login and enrollment, including its query and fragment', () => {
  const original = '/inventory.html?tab=batches&limit=20#search';
  for (const path of ['/login.html', '/enroll.html']) {
    const url = new URL(authPath(path, original), 'https://pharmacy.example.test');
    assert.equal(url.pathname, path);
    const returnTo = url.searchParams.get('returnTo');
    assert.equal(returnTo, original);
    assert.equal(destinationFor(owner, returnTo), original);
    assert.equal(destinationFor(customer, returnTo), '/storefront.html');
  }
});

test('return destinations must be known local workspaces, never external, auth or API routes', () => {
  for (const path of [
    'https://example.test/inventory.html', '//example.test', '/\\example.test', '/%2Fexample.test',
    '/inventory.html/../login.html', 'javascript:void(0)', '/login.html', '/enroll.html',
    '/api/v1/auth/logout', '/unknown.html', '/inventory.html\n', '/?' + 'x'.repeat(2048)
  ]) {
    assert.equal(safeReturnTo(path), '');
    assert.equal(authPath('/login.html', path), '/login.html');
    assert.equal(destinationFor(owner, path), '/admin.html');
  }
});

test('the guard accepts an authenticated session only and distinguishes expiry from failed reads', async () => {
  assert.equal(await sessionUser({ session: async () => ({ authenticated: true, user: owner }) }), owner);
  assert.equal(await sessionUser({ session: async () => ({ authenticated: false, user: owner }) }), null);
  const failed = status => ({ session: async () => { throw Object.assign(new Error('failed'), { status }); } });
  assert.equal(await sessionUser(failed(401)), null);
  for (const status of [0, 403, 404, 500]) await assert.rejects(sessionUser(failed(status)), { status });
});

test('one sign-in form and one shared guard cover every platform HTML entry point', () => {
  const root = new URL('../public/', import.meta.url);
  const read = name => readFileSync(new URL(name, root), 'utf8');
  const files = readdirSync(root).filter(file => file.endsWith('.html'));
  assert.deepEqual(files.filter(file => read(file).includes('id="login-form"')), ['login.html']);
  assert.match(read('login.js'), /api\.login\(/);
  assert.match(read('auth-form.js'), /sessionUser\(api\)/);
  assert.match(read('platform-shell.js'), /api\.logout\(/);
  const protectedFiles = [...paths(owner), ...paths(customer), ...paths(entity)].map(path => path.slice(1)).filter(file => file !== 'storefront.html');
  assert.deepEqual(files.sort(), ['index.html', 'login.html', 'enroll.html', 'register.html', 'storefront.html', ...protectedFiles].sort());
  const registration = read('register.html');
  assert.ok(registration.includes('id="register-form"'));
  assert.ok(registration.includes('src="/register.js"'));
  assert.ok(registration.includes('href="/login.html"'));
  for (const file of protectedFiles) {
    const html = read(file);
    assert.match(html, /<main [^>]*hidden>/, file);
    assert.match(html, /href="\/platform-shell\.css\?v=20261220c"/, file);
    assert.doesNotMatch(html, /type="password"|login-panel|id="logout|class="topbar"/, file);
    const script = read(/<script type="module" src="\/([\w-]+\.js)"/.exec(html)[1]);
    assert.match(script, /from '\.\/platform-shell\.js'/, file);
    assert.match(script, /startWorkspace\(/, file);
    assert.doesNotMatch(script, /api\.(login|logout|session)\(|localStorage|sessionStorage/, file);
  }
});
