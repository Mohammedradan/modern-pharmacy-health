import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession, authenticatePassword } from '../src/platform/auth/authentication.js';
import { createAuthHttpHandlers } from '../src/platform/auth/http-auth.js';
import { createCustomer, createCustomerAddress, createOrder } from '../src/platform/orders/service.js';
import { createCatalogProduct } from '../src/platform/catalog/service.js';
import { createIdentityHttpHandlers } from '../src/platform/identity/http-identity.js';
import { createOrdersHttpHandlers } from '../src/platform/orders/http-orders.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-customer-self-'));
  const dbPath = join(dir, 'customer-self.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const staffSession = createSession(db, { userId: boot.userId, now });
  const staffHeaders = {
    origin, cookie: '__Host-pharmacy_session=' + staffSession.token,
    'x-csrf-token': staffSession.csrfToken
  };
  const identity = createIdentityHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  const orders = createOrdersHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return { db, ...boot, identity, orders, staffHeaders };
}

function addCustomer(db, actorUserId, branchId, id, displayName, phone) {
  return createCustomer(db, {
    actorUserId, branchId, displayName, phone,
    idempotencyKey: 'customer-create-' + id,
    now
  });
}

function addCustomerUser(db, id, phone) {
  db.prepare(`INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at)
    VALUES(?,?,?,1,?,?)`).run(id, 'Customer ' + id, phone, now, now);
}

async function link(identity, branchId, customerId, userId, headers) {
  return identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customerId}/account-link`,
    headers,
    body: { userId, verificationNote: 'Identity verified in person at the pharmacy.' }
  });
}

test('customer account link requires staff authorization, verified phone match and records an auditable global role', async t => {
  const { db, userId, branchId, identity, staffHeaders } = fixture(t);
  const customer = addCustomer(db, userId, branchId, 'a', 'Customer A', '777123456');
  addCustomerUser(db, 'customer-a', '+967777123456');

  const noCsrf = await link(identity, branchId, customer.id, 'customer-a', { origin, cookie: staffHeaders.cookie });
  assert.equal(noCsrf.status, 403);

  const linked = await link(identity, branchId, customer.id, 'customer-a', staffHeaders);
  assert.equal(linked.status, 201);
  assert.equal(linked.body.result.changed, true);
  assert.equal(db.prepare('SELECT verification_method FROM customer_user_links WHERE customer_id=?')
    .get(customer.id).verification_method, 'in_person');
  assert.equal(db.prepare(`SELECT count(*) AS n FROM user_roles ur
    JOIN roles r ON r.id=ur.role_id
    WHERE ur.user_id='customer-a' AND ur.branch_id IS NULL AND r.code='customer'`).get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='customer.account.linked'").get().n, 1);
  const linkId = db.prepare('SELECT id FROM customer_user_links WHERE customer_id=?').get(customer.id).id;
  assert.throws(() => db.prepare('UPDATE customer_user_links SET user_id=? WHERE id=?').run('other-user', linkId));
  assert.throws(() => db.prepare('DELETE FROM customer_user_links WHERE id=?').run(linkId));

  const replay = await link(identity, branchId, customer.id, 'customer-a', staffHeaders);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.result.changed, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=? AND revoked_at IS NULL')
    .get(customer.id).n, 1);
});

test('customer account link rejects mismatched phones and staff accounts', async t => {
  const { db, userId, branchId, identity, staffHeaders } = fixture(t);
  const customer = addCustomer(db, userId, branchId, 'b', 'Customer B', '777123457');
  addCustomerUser(db, 'wrong-phone-user', '+967777000000');
  const mismatch = await link(identity, branchId, customer.id, 'wrong-phone-user', staffHeaders);
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, 'VERIFIED_PHONE_MISMATCH');

  const staffCustomer = addCustomer(db, userId, branchId, 'staff', 'Staff Contact', '777123458');
  const staffTarget = 'existing-staff';
  addCustomerUser(db, staffTarget, '+967777123458');
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId, staffTarget, now, userId);
  const rejected = await link(identity, branchId, staffCustomer.id, staffTarget, staffHeaders);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error, 'STAFF_ACCOUNT_CANNOT_BE_CUSTOMER');
});

test('customer self endpoints expose only linked customer orders, details and addresses', async t => {
  const { db, userId, branchId, identity, orders, staffHeaders } = fixture(t);
  const customerA = addCustomer(db, userId, branchId, 'c-a', 'Customer A', '777123461');
  const customerB = addCustomer(db, userId, branchId, 'c-b', 'Customer B', '777123462');
  addCustomerUser(db, 'customer-a', '+967777123461');
  addCustomerUser(db, 'customer-b', '+967777123462');
  assert.equal((await link(identity, branchId, customerA.id, 'customer-a', staffHeaders)).status, 201);
  assert.equal((await link(identity, branchId, customerB.id, 'customer-b', staffHeaders)).status, 201);

  const product = createCatalogProduct(db, {
    actorUserId: userId, branchId, sku: 'SELF-READ-001', name: 'دواء اختبار',
    baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required', now
  });
  const orderA = createOrder(db, {
    actorUserId: userId, branchId, channel: 'manual', customerId: customerA.id,
    deliveryMethod: 'pickup', currencyCode: 'YER', contactName: 'Customer A',
    contactPhone: '+967777123461',
    lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 2 }],
    idempotencyKey: 'self-order-customer-a', now
  });
  const orderB = createOrder(db, {
    actorUserId: userId, branchId, channel: 'manual', customerId: customerB.id,
    deliveryMethod: 'pickup', currencyCode: 'YER', contactName: 'Customer B',
    contactPhone: '+967777123462',
    lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 1 }],
    idempotencyKey: 'self-order-customer-b', now
  });
  createCustomerAddress(db, {
    actorUserId: userId, branchId, customerId: customerA.id, contactName: 'Customer A',
    contactPhone: '777123461', addressText: 'صنعاء - عنوان العميل أ',
    idempotencyKey: 'self-address-customer-a', now
  });
  createCustomerAddress(db, {
    actorUserId: userId, branchId, customerId: customerB.id, contactName: 'Customer B',
    contactPhone: '777123462', addressText: 'صنعاء - عنوان العميل ب',
    idempotencyKey: 'self-address-customer-b', now
  });

  const sessionA = createSession(db, { userId: 'customer-a', now });
  const headersA = { cookie: '__Host-pharmacy_session=' + sessionA.token };
  const profile = await orders({ method: 'GET', path: '/api/v1/customer/me', headers: headersA });
  assert.equal(profile.status, 200);
  assert.equal(profile.body.customer.id, customerA.id);

  assert.equal('viewerId' in profile.body,false);
  for (const route of ['me','orders','orders/'+orderA.id,'addresses']) {
    const view=await orders({method:'GET',path:'/api/v1/customer/'+route,headers:headersA,query:{workspace:'1'}});
    assert.equal(view.body.viewerId,'customer-a');
    if(route==='me')assert.equal(view.body.canOrder,true);
  }
  const history = await orders({ method: 'GET', path: '/api/v1/customer/orders', headers: headersA });
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.orders.map(order => order.id), [orderA.id]);
  const detail = await orders({
    method: 'GET', path: '/api/v1/customer/orders/' + orderA.id, headers: headersA
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.order.lines[0].quantityNumerator, '2');
  assert.equal('events' in detail.body.order, false);

  const foreignOrder = await orders({
    method: 'GET', path: '/api/v1/customer/orders/' + orderB.id, headers: headersA
  });
  assert.equal(foreignOrder.status, 404);

  const addresses = await orders({ method: 'GET', path: '/api/v1/customer/addresses', headers: headersA });
  assert.equal(addresses.status, 200);
  assert.equal(addresses.body.addresses.length, 1);
  assert.equal(addresses.body.addresses[0].addressText, 'صنعاء - عنوان العميل أ');

  const legacyStaffRead = await orders({ method: 'GET', path: '/api/v1/orders', headers: headersA });
  assert.equal(legacyStaffRead.status, 403);
});

test('revoking a customer account link removes self-service permission and preserves immutable link history', async t => {
  const { db, userId, branchId, identity, orders, staffHeaders } = fixture(t);
  const customer = addCustomer(db, userId, branchId, 'revoke', 'Customer Revoke', '777123469');
  addCustomerUser(db, 'customer-revoke', '+967777123469');
  assert.equal((await link(identity, branchId, customer.id, 'customer-revoke', staffHeaders)).status, 201);
  const session = createSession(db, { userId: 'customer-revoke', now });
  const customerHeaders = { cookie: '__Host-pharmacy_session=' + session.token };
  assert.equal((await orders({ method: 'GET', path: '/api/v1/customer/me', headers: customerHeaders })).status, 200);

  const revoked = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-link/revoke`,
    headers: staffHeaders, body: { reason: 'Customer account ownership was reassigned.' }
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.result.revoked, true);
  assert.equal((await orders({ method: 'GET', path: '/api/v1/customer/me', headers: customerHeaders })).status, 403);
  assert.equal(db.prepare('SELECT revoked_at FROM customer_user_links WHERE customer_id=?').get(customer.id).revoked_at, now);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_user_links').get().n, 1);
});


test('staff provisions a customer account with a one-time enrollment token that creates the credential', async t => {
  const { db, userId, branchId, identity, staffHeaders } = fixture(t);
  const customer = addCustomer(db, userId, branchId, 'provision', 'Provisioned Customer', '777123470');
  const branches = await identity({ method: 'GET', path: '/api/v1/branches', headers: staffHeaders });
  assert.equal(branches.status, 200);
  assert.equal(branches.body.branches.some(branch => branch.id === branchId), true);
  const directoryBefore = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers`,
    headers: staffHeaders, query: { search: 'Provisioned' }
  });
  assert.equal(directoryBefore.status, 200);
  assert.equal(directoryBefore.body.customers.length, 1);
  assert.equal(directoryBefore.body.customers[0].accountLinked, false);
  const path = `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`;
  const provisioned = await identity({
    method: 'POST', path, headers: staffHeaders,
    body: { verificationNote: 'Customer identity verified in person at the pharmacy.' }
  });
  assert.equal(provisioned.status, 201);
  const result = provisioned.body.result;
  assert.equal(result.createdUser, true);
  assert.equal(result.linked, true);
  assert.equal(result.credentialRequired, true);
  assert.equal(result.enrollmentIssued, true);
  assert.ok(result.enrollmentToken.length >= 32);
  const directoryAfterProvision = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers`, headers: staffHeaders
  });
  assert.equal(directoryAfterProvision.body.customers[0].accountLinked, true);
  assert.equal(directoryAfterProvision.body.customers[0].needsActivation, true);

  const account = db.prepare('SELECT id,phone,is_active FROM users WHERE id=?').get(result.userId);
  assert.equal(account.phone, '+967777123470');
  assert.equal(account.is_active, 1);
  assert.equal(db.prepare('SELECT user_id FROM customer_user_links WHERE customer_id=? AND revoked_at IS NULL')
    .get(customer.id).user_id, result.userId);
  const expectedHash = createHash('sha256').update(result.enrollmentToken).digest('hex');
  const storedEnrollment = db.prepare(`SELECT token_hash,expires_at,consumed_at
    FROM credential_enrollments WHERE user_id=? AND consumed_at IS NULL`).get(result.userId);
  assert.equal(storedEnrollment.token_hash, expectedHash);
  assert.notEqual(storedEnrollment.token_hash, result.enrollmentToken);
  assert.equal(storedEnrollment.consumed_at, null);

  const reissued = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/credential-enrollment`,
    headers: staffHeaders, body: {}
  });
  assert.equal(reissued.status, 201);
  assert.notEqual(reissued.body.result.enrollmentToken, result.enrollmentToken);
  assert.notEqual(db.prepare('SELECT consumed_at FROM credential_enrollments WHERE token_hash=?')
    .get(expectedHash).consumed_at, null);
  const activeToken = reissued.body.result.enrollmentToken;
  const activeHash = createHash('sha256').update(activeToken).digest('hex');

  const auth = createAuthHttpHandlers(db, {
    allowedOrigins: [origin], throttleSecret: 'customer-enrollment-test-secret-'.padEnd(48, 'x'),
    clock: () => new Date('2026-06-01T00:02:00.000Z')
  });
  const activated = await auth({
    method: 'POST', path: '/api/v1/auth/enroll', headers: { origin },
    body: {
      userId: result.userId, enrollmentToken: activeToken,
      password: 'SecureCustomerPassphrase!2026'
    }
  });
  assert.equal(activated.status, 201);
  assert.equal(activated.body.authenticated, true);
  assert.equal(Array.isArray(activated.headers['set-cookie']), true);
  const session = await auth({
    method: 'GET', path: '/api/v1/auth/session',
    headers: { cookie: activated.headers['set-cookie'][0].split(';')[0] }
  });
  assert.deepEqual(session.body.user.roles, ['customer']);
  assert.deepEqual(session.body.user.permissions, ['customer.self.read']);
  const authenticated = await authenticatePassword(db, {
    identifier: '+967777123470', password: 'SecureCustomerPassphrase!2026',
    now: '2026-06-01T00:03:00.000Z'
  });
  assert.equal(authenticated.userId, result.userId);
  const directoryAfterActivation = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers`, headers: staffHeaders
  });
  assert.equal(directoryAfterActivation.body.customers[0].hasCredentials, true);
  assert.equal(directoryAfterActivation.body.customers[0].needsActivation, false);

  const replay = await auth({
    method: 'POST', path: '/api/v1/auth/enroll', headers: { origin },
    body: {
      userId: result.userId, enrollmentToken: result.enrollmentToken,
      password: 'AnotherSecurePassphrase!2026'
    }
  });
  assert.equal(replay.status, 400);
  assert.equal(db.prepare('SELECT consumed_at FROM credential_enrollments WHERE token_hash=?')
    .get(activeHash).consumed_at !== null, true);

  const afterActivation = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/credential-enrollment`,
    headers: staffHeaders, body: {}
  });
  assert.equal(afterActivation.status, 409);
  assert.equal(afterActivation.body.error, 'CREDENTIAL_ALREADY_EXISTS');

  const repeatedProvision = await identity({
    method: 'POST', path, headers: staffHeaders,
    body: { verificationNote: 'Customer identity rechecked in person at pharmacy.' }
  });
  assert.equal(repeatedProvision.status, 200);
  assert.equal(repeatedProvision.body.result.credentialRequired, false);
  assert.equal(repeatedProvision.body.result.enrollmentIssued, false);
});

test('customer account provisioning rejects missing in-person verification notes without leaving orphan users', async t => {
  const { db, userId, branchId, identity, staffHeaders } = fixture(t);
  const customer = addCustomer(db, userId, branchId, 'provision-invalid', 'Unverified Customer', '777123471');
  const response = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`,
    headers: staffHeaders, body: { verificationNote: 'short' }
  });
  assert.equal(response.status, 400);
  assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE phone='+967777123471'").get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=?').get(customer.id).n, 0);
});


test('customer provisioning does not create a duplicate when an existing phone is stored in a non-normalized format', async t => {
  const { db, userId, branchId, identity, staffHeaders } = fixture(t);
  const customer = addCustomer(db, userId, branchId, 'phone-normalization', 'Phone Format Customer', '777123472');
  db.prepare(`INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at)
    VALUES(?,?,?,1,?,?)`).run('raw-phone-account','Existing Account','777123472',now,now);
  const response = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`,
    headers: staffHeaders,
    body: { verificationNote: 'Phone identity checked in person at the pharmacy.' }
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.error, 'USER_PHONE_NORMALIZATION_REQUIRED');
  assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE phone IN ('777123472','+967777123472')").get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=?').get(customer.id).n, 0);
});
