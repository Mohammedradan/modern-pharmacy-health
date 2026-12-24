import { createCustomerAccount } from '../src/platform/finance/service.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession, hashPassword } from '../src/platform/auth/authentication.js';
import { createAuthHttpHandlers } from '../src/platform/auth/http-auth.js';
import { createIdentityHttpHandlers } from '../src/platform/identity/http-identity.js';
import { createStorefrontHttpHandlers } from '../src/platform/storefront/http-storefront.js';
import { createPlatformApiHandler } from '../src/platform/services/dispatcher.js';

const origin = 'https://pharmacy.example.test';
const password = () => randomBytes(18).toString('base64url');
const profile = { displayName: 'عميل الاختبار', phone: '777123459', verificationNote: 'تم التحقق من الهوية حضورياً.' };

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pharmacy-workflows-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'demo.sqlite'), storageDir = join(dir, 'private');
  const seed = (options = {}) => spawnSync(process.execPath, [fileURLToPath(new URL('../seed-demo.mjs', import.meta.url))], {
    encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', PHARMACY_V1_DB: dbPath,
      PHARMACY_PRIVATE_FILES_DIR: storageDir, ...options }
  });
  return { dbPath, storageDir, seed };
}

function fixture(t, existing) {
  const dir = existing ?? directory(t);
  const { dbPath } = dir;
  if (!existing) {
    migrateDatabase({ dbPath });
    bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967777100000' });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON');
  t.after(() => db.close());
  const { userId, branchId } = db.prepare(`SELECT ur.user_id AS userId, ur.branch_id AS branchId
    FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE r.code='owner' AND ur.branch_id IS NOT NULL`).get();
  const options = { allowedOrigins: [origin], throttleSecret: randomBytes(32).toString('hex') };
  const dispatch = createPlatformApiHandler({
    authHandler: createAuthHttpHandlers(db, options), identityHandler: createIdentityHttpHandlers(db, options),
    storefrontHandler: createStorefrontHttpHandlers(db, options), catalogHandler: assert.fail, inventoryHandler: assert.fail
  });
  const headers = id => {
    const session = createSession(db, { userId: id });
    return { origin, cookie: '__Host-pharmacy_session=' + session.token, 'x-csrf-token': session.csrfToken };
  };
  const admin = headers(userId);
  const call = (method, path, body = {}, h = admin, query = {}) => dispatch({
    method, path: '/api/v1' + path, headers: h, body, query
  });
  const login = (identifier, password) => call('POST', '/auth/login', { identifier, password }, { origin });
  const base = '/branches/' + branchId;
  return { ...dir, db, userId, branchId, base, customers: base + '/customers', headers, admin, call, login };
}

function cookies(result) {
  assert.match(result.headers['set-cookie'][0], /HttpOnly/);
  return { origin, cookie: result.headers['set-cookie'][0].split(';')[0], 'x-csrf-token': result.body.csrfToken };
}

test('customer creation, immediate activation, directory and suspension revoke all sessions without disclosing credentials', async t => {
  const { call, customers, db, admin, login } = fixture(t);
  const ownerSession = await call('GET', '/auth/session', {}, admin);
  assert.ok(ownerSession.body.user.permissions.includes('users.account.manage'));
  assert.ok(ownerSession.body.user.permissions.includes('storefront.manage'));
  assert.ok(ownerSession.body.user.permissions.includes('orders.create'));
  const data = { ...profile, password: password() };
  assert.equal((await call('POST', customers, data, { origin, cookie: admin.cookie })).status, 403);
  assert.equal((await call('POST', customers, { ...data, password: 'short' })).status, 400);
  assert.equal((await call('POST', customers, { ...profile, phone: '777100000' })).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers').get().n, 0);
  const created = await call('POST', customers, data);
  assert.equal(created.status, 201);
  const { customerId, userId, status } = created.body.result;
  assert.equal(status, 'active');
  assert.equal((await call('POST', customers, profile)).status, 409);
  const first = cookies(await login(profile.phone, data.password));
  const second = cookies(await login('+967' + profile.phone, data.password));
  const found = (await call('GET', customers, {}, admin, { search: 'عميل', status: 'active' })).body.customers;
  assert.equal(found.length, 1);
  assert.ok(found[0].lastLoginAt);
  assert.equal(found[0].orderCount, 0);
  const path = `${customers}/${customerId}/status`;
  assert.equal((await call('PATCH', path, { isActive: false }, first)).status, 403);
  const suspended = await call('PATCH', path, { isActive: false });
  assert.equal(suspended.body.result.revokedSessions, 2);
  assert.equal((await login(profile.phone, data.password)).status, 401);
  assert.equal((await call('GET', customers, {}, admin, { status: 'suspended' })).body.customers[0].id, customerId);
  assert.equal((await call('PATCH', path, { isActive: true })).status, 200);
  for (const h of [first, second]) assert.equal((await call('GET', '/auth/session', {}, h)).body.authenticated, false);
  const session = cookies(await login(profile.phone, data.password));
  const changed = password();
  const reset = await call('POST', `${customers}/${customerId}/password`, { password: changed });
  assert.equal(reset.body.result.revokedSessions, 1);
  assert.equal((await call('GET', '/auth/session', {}, session)).body.authenticated, false);
  assert.equal((await login(profile.phone, data.password)).status, 401);
  assert.equal((await login(profile.phone, changed)).status, 200);
  const logs = db.prepare('SELECT * FROM audit_logs WHERE entity_id=?').all(userId);
  for (const action of ['customer.account.created', 'customer.account.activated', 'user.account.deactivated',
    'user.account.reactivated', 'customer.account.password_reset']) assert.ok(logs.some(row => row.action === action));
  for (const secret of [data.password, changed]) assert.ok(!JSON.stringify([logs, created, reset, found]).includes(secret));
});

test('one-time code enrollment and reset rotate prior codes, reject replay and respect suspension', async t => {
  const { db, call, customers, admin } = fixture(t);
  const result = (await call('POST', customers, profile)).body.result;
  const path = customers + '/' + result.customerId;
  assert.equal(result.status, 'pending');
  assert.ok(Date.parse(result.expiresAt) > Date.now());
  assert.equal((await call('GET', customers, {}, admin, { status: 'pending' })).body.customers.length, 1);
  const enroll = enrollmentToken => call('POST', '/auth/enroll', { identifier: profile.phone, enrollmentToken, password: password() }, { origin });
  const updated = (await call('POST', path + '/credential-enrollment')).body.result;
  assert.equal((await enroll(result.enrollmentToken)).status, 400);
  const session = cookies(await enroll(updated.enrollmentToken));
  assert.equal((await enroll(updated.enrollmentToken)).status, 400);
  const reset = (await call('POST', path + '/password')).body.result;
  assert.equal((await enroll(reset.enrollmentToken)).status, 201);
  assert.equal((await call('GET', '/auth/session', {}, session)).body.authenticated, false);
  const pending = (await call('POST', path + '/password')).body.result;
  await call('PATCH', path + '/status', { isActive: false });
  await call('PATCH', path + '/status', { isActive: true });
  assert.equal((await enroll(pending.enrollmentToken)).status, 400);
  const persisted = JSON.stringify([db.prepare('SELECT * FROM audit_logs').all(), db.prepare('SELECT * FROM credential_enrollments').all()]);
  for (const issued of [result, updated, reset, pending]) assert.ok(!persisted.includes(issued.enrollmentToken));
});

test('editing customer and branch requires management and both branch grants, preserves immutable history', async t => {
  const { db, userId, headers, call, customers, branchId, login } = fixture(t);
  const data = { ...profile, password: password() };
  const result = (await call('POST', customers, data)).body.result;
  const path = customers + '/' + result.customerId;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO branches(id,code,name,created_at,updated_at) VALUES(?,?,?,?,?)').run('b', 'SECOND', 'ثان', now, now);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run('manager', 'Manager', now, now);
  const membership = db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)');
  membership.run(branchId, 'manager', now, userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('manager', 'manager', 'role-branch-manager', branchId, now, userId);
  const manager = headers('manager');
  assert.equal((await call('POST', path + '/password', {}, manager)).status, 403);
  assert.equal((await call('PATCH', path + '/status', { isActive: false }, manager)).status, 403);
  const edit = { displayName: 'الاسم الجديد', phone: '777123460', targetBranchId: 'b' };
  assert.equal((await call('PATCH', path, edit)).status, 403);
  const customer = cookies(await login(profile.phone, data.password));
  membership.run('b', userId, now, userId);
  assert.equal((await call('PATCH', path, edit)).status, 200);
  assert.equal((await call('GET', '/auth/session', {}, customer)).body.authenticated, false);
  assert.equal((await call('GET', customers)).body.customers.length, 0);
  assert.equal((await call('POST', path + '/password')).status, 404);
  assert.equal((await call('GET', '/branches/b/customers')).body.customers[0].displayName, edit.displayName);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=?').get(result.customerId).n, 2);
  assert.equal((await login(edit.phone, data.password)).status, 200);
  assert.equal((await login(profile.phone, data.password)).status, 401);
});

test('self password change requires current password, Origin and CSRF, revoking sessions and outstanding reset codes', async t => {
  const { call, customers, login } = fixture(t);
  const data = { ...profile, password: password() };
  const { customerId } = (await call('POST', customers, data)).body.result;
  const current = cookies(await login(profile.phone, data.password));
  const { enrollmentToken } = (await call('POST', `${customers}/${customerId}/password`)).body.result;
  const payload = { currentPassword: data.password, password: password() };
  const change = (h, body = payload) => call('POST', '/auth/password', body, h);
  assert.equal((await change({ origin, cookie: current.cookie })).status, 403);
  assert.equal((await change({ ...current, origin: 'https://other.test' })).status, 403);
  assert.equal((await change(current, { ...payload, currentPassword: 'incorrect' })).status, 403);
  const changed = await change(current);
  assert.equal(changed.status, 200);
  assert.match(changed.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await change(current)).status, 401);
  assert.equal((await call('POST', '/auth/enroll', { identifier: profile.phone, enrollmentToken, password: password() }, { origin })).status, 400);
  assert.equal((await login(profile.phone, payload.password)).status, 200);
});

test('seed CLI runs twice without duplicating records, journals or private files; storefront orders reach authorized live KPIs', async t => {
  const dir = directory(t);
  const first = dir.seed();
  assert.equal(first.status, 0, first.stderr);
  const credentials = new Map([...first.stdout.matchAll(/(\+967\d+)\s+([\w-]{20,})/g)].map(([, phone, secret]) => [phone, secret]));
  assert.equal(credentials.size, 4);
  const { db, login, call, base, customers, branchId, admin } = fixture(t, dir);
  const counts = () => ['categories', 'products', 'batches', 'suppliers', 'goods_receipts', 'supplier_invoices',
    'orders', 'customers', 'users', 'prescriptions', 'support_tickets', 'journal_entries', 'audit_logs']
    .map(table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n);
  const before = counts();
  assert.deepEqual(before.slice(0, 11), [7, 20, 20, 2, 2, 2, 4, 1, 4, 1, 1]);
  assert.ok(before[11] > 0);
  const second = dir.seed();
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stdout, /\+967/);
  assert.deepEqual(counts(), before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(db.prepare('SELECT status FROM orders ORDER BY status').all().map(row => row.status),
    ['accepted', 'delivered', 'dispatched', 'under_review']);
  const folder = join(dir.storageDir, 'prescriptions');
  assert.equal(readdirSync(folder).length, 1);
  assert.equal(readFileSync(join(folder, readdirSync(folder)[0])).length, db.prepare('SELECT size_bytes FROM prescriptions').get().size_bytes);
  const user = async phone => cookies(await login(phone, credentials.get(phone)));
  const customer = await user('+967770900004');
  const pharmacist = await user('+967770900002');
  const courier = await user('+967770900003');
  assert.equal((await call('GET', '/dashboard', {}, {})).status, 401);
  assert.equal((await call('GET', '/dashboard', {}, customer)).status, 403);
  const overview = async (h = admin) => (await call('GET', '/dashboard', {}, h)).body;
  assert.equal((await overview(courier)).orders, undefined);
  assert.equal((await overview(pharmacist)).activeCustomers, undefined);
  const dashboard = await overview();
  assert.equal(dashboard.inventory.lowStock, 2);
  assert.equal(dashboard.inventory.nearExpiry, 2);
  assert.equal(dashboard.pendingPrescriptions, 1);
  assert.equal(dashboard.activeCustomers, 1);
  assert.equal(dashboard.openTickets, 1);
  assert.equal(dashboard.orders.underReview, 1);
  const store = base + '/storefront';
  assert.equal((await call('GET', store, {}, customer)).status, 403);
  assert.equal((await call('GET', store)).body.products.length, 20);
  const catalog = async () => (await call('GET', '/storefront/branches/' + branchId + '/products', {}, customer)).body.products;
  const product = (await catalog())[0];
  const lines = [{ productId: product.id, productUnitId: product.units[0].productUnitId, quantityNumerator: '1' }];
  const order = await call('POST', '/storefront/orders', { branchId, deliveryMethod: 'pickup', lines },
    { ...customer, 'idempotency-key': randomUUID() });
  assert.equal(order.status, 201);
  const updated = await overview();
  assert.equal(updated.orders.underReview, dashboard.orders.underReview + 1);
  assert.equal(updated.recentOrders[0].orderNumber, order.body.order.orderNumber);
  assert.equal((await call('GET', customers)).body.customers[0].orderCount, 5);
  await call('PATCH', store + '/products/' + product.id, { isVisible: false });
  assert.ok(!(await catalog()).some(p => p.id === product.id));
  await call('PATCH', store, { isEnabled: false });
  assert.equal((await call('GET', '/storefront/branches', {}, customer)).body.branches.length, 0);
});

test('explicit demo setup preserves an existing owner and refuses production and operational data', async t => {
  const { db, seed, userId, customers, call } = fixture(t);
  const hash = await hashPassword(password());
  db.prepare("INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at) VALUES(?,?,'scrypt',?)")
    .run(userId, hash, new Date().toISOString());
  const owner = () => db.prepare('SELECT * FROM users JOIN credentials ON user_id=id WHERE id=?').get(userId);
  const before = owner();
  assert.notEqual(seed({ NODE_ENV: 'production' }).status, 0);
  const result = seed();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /المالك|777100000/);
  assert.deepEqual(owner(), before);
  const audited = fixture(t);
  audited.db.prepare(`INSERT INTO audit_logs(id,actor_user_id,branch_id,action,entity_type,entity_id,request_id,occurred_at)
    VALUES('prior-audit',?,?,'auth.login','session','prior-session','prior-request',?)`).run(audited.userId,audited.branchId,'2026-06-01T00:00:00.000Z');
  assert.notEqual(audited.seed().status, 0);
  assert.equal(audited.db.prepare('SELECT count(*) AS n FROM products').get().n, 0);
  const another = fixture(t);
  assert.equal((await another.call('POST', another.customers, profile)).status, 201);
  assert.notEqual(another.seed().status, 0);
  assert.equal(another.db.prepare('SELECT count(*) AS n FROM products').get().n, 0);
  assert.equal((await call('GET', customers)).body.customers.length, 1);
});


test('customer directory guards writes and only returns scoped credit data with financial permission', async t => {
  const { call, customers, db, admin, userId, branchId } = fixture(t);
  const stale = await call('POST', customers, { ...profile, expectedBranchId: 'other' });
  assert.equal(stale.body.error, 'BRANCH_CHANGED');
  const created = await call('POST', customers, { ...profile, expectedBranchId: branchId });
  const { customerId } = created.body.result;
  createCustomerAccount(db, { actorUserId:userId, branchId, customerId, currencyCode:'YER',
    creditLimitMinor:'9007199254740993', idempotencyKey:'credit-directory' });
  const path = customers + '/' + customerId + '/details';
  assert.equal('accounts' in (await call('GET', path)).body, false);
  const read = () => call('GET', path, {}, admin, { finance:'1' });
  const account = (await read()).body.accounts[0];
  assert.equal(account.creditLimit, '9007199254740993');
  assert.equal(account.balance, '0');
  assert.equal(account.scale, 2);
  assert.deepEqual(account.entries, []);
  db.prepare("DELETE FROM role_permissions WHERE permission_id='customer.account.read'").run();
  const limited = await read();
  assert.equal(limited.status, 200);
  assert.equal('accounts' in limited.body, false);
});
