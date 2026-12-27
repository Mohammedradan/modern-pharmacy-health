/**
 * The directory's "activate" affordance must follow the real customer-account
 * lifecycle. This suite uses the platform HTTP handlers directly (no mocks) and
 * re-reads the customer directory after each write, so the button in the UI is
 * proven against what SQLite actually stores.
 *
 * Lifecycle as implemented by the server:
 *   pending (no login) --account-provision--> pending + accountLinked (token issued)
 *   pending --credential-enrollment--> refreshed one-time token
 *   suspended (login exists) --PATCH /status {isActive:true}--> active
 *   PATCH /status on a customer with no link --> 404 ACTIVE_LINK_NOT_FOUND
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCustomer } from '../src/platform/orders/service.js';
import { createIdentityHttpHandlers } from '../src/platform/identity/http-identity.js';

const now = '2026-12-27T09:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'customer-activation-flow-'));
  const dbPath = join(dir, 'activation.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId: boot.userId, now });
  const headers = {
    origin,
    cookie: '__Host-pharmacy_session=' + session.token,
    'x-csrf-token': session.csrfToken,
  };
  const identity = createIdentityHttpHandlers(db, { allowedOrigins: [origin], clock: () => new Date(now) });
  return { db, ...boot, headers, identity };
}

const directory = (identity, branchId, headers, query = {}) =>
  identity({ method: 'GET', path: `/api/v1/branches/${branchId}/customers`, headers, query: { limit: '50', ...query } });

test('a pending customer without a login cannot be flipped with PATCH /status', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'عميل بلا حساب', phone: '777123401',
    idempotencyKey: 'activation-pending-1', now,
  });

  const before = await directory(identity, branchId, headers);
  assert.equal(before.status, 200);
  const row = before.body.customers.find(entry => entry.id === customer.id);
  assert.deepEqual(
    { status: row.status, accountLinked: row.accountLinked, needsActivation: row.needsActivation },
    { status: 'pending', accountLinked: false, needsActivation: false },
  );

  // This is exactly what a naive activate button calls; it cannot work because
  // there is no user account to activate yet.
  const naive = await identity({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/status`,
    headers,
    body: { isActive: true, expectedBranchId: branchId },
  });
  assert.equal(naive.status, 404);
  assert.equal(naive.body.error, 'ACTIVE_LINK_NOT_FOUND');
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=?').get(customer.id).n,
    0,
  );
});

test('account-provision creates the login and issues a one-time activation link', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'سالم الصبري', phone: '777123402',
    idempotencyKey: 'activation-provision-1', now,
  });

  // A short verification note is rejected before anything is written.
  const tooShort = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`,
    headers,
    body: { verificationNote: 'قصير' },
  });
  assert.equal(tooShort.status, 400);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=?').get(customer.id).n, 0);

  const provisioned = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`,
    headers,
    body: { verificationNote: 'تحققت من هويته في الصيدلية قبل إصدار الرابط' },
  });
  assert.equal(provisioned.status, 201);
  assert.equal(provisioned.body.result.customerId, customer.id);
  assert.equal(provisioned.body.result.enrollmentIssued, true);
  assert.equal(typeof provisioned.body.result.enrollmentToken, 'string');
  assert.ok(provisioned.body.result.enrollmentToken.length >= 20);
  assert.equal(typeof provisioned.body.result.expiresAt, 'string');
  assert.equal(typeof provisioned.body.result.userId, 'string');

  // Re-reading the directory shows the link now exists; the customer is still
  // pending until they redeem the token, which is what the row must say.
  const after = await directory(identity, branchId, headers);
  assert.equal(after.status, 200);
  const row = after.body.customers.find(entry => entry.id === customer.id);
  assert.deepEqual(
    { status: row.status, accountLinked: row.accountLinked, needsActivation: row.needsActivation },
    { status: 'pending', accountLinked: true, needsActivation: true },
  );
  assert.equal(after.body.stats.pending, 1);
  assert.equal(after.body.stats.active, 0);

  // The login and its branch link are real rows, not just a response body.
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM customer_user_links WHERE customer_id=? AND revoked_at IS NULL')
      .get(customer.id).n,
    1,
  );
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM credentials WHERE user_id=?').get(provisioned.body.result.userId).n,
    0,
  );
});

test('a second activation link replaces the first, and status only works once the login exists', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'هدى المتوكل', phone: '777123403',
    idempotencyKey: 'activation-enroll-1', now,
  });
  const provisioned = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`,
    headers,
    body: { verificationNote: 'تحققت من هويته في الصيدلية قبل إصدار الرابط' },
  });
  assert.equal(provisioned.status, 201);
  const first = provisioned.body.result.enrollmentToken;

  const issued = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/credential-enrollment`,
    headers,
    body: {},
  });
  assert.equal(issued.status, 201);
  assert.equal(issued.body.result.userId, provisioned.body.result.userId);
  assert.notEqual(issued.body.result.enrollmentToken, first);

  // With a login present, suspension/reactivation is a real status change.
  const suspended = await identity({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/status`,
    headers,
    body: { isActive: false, expectedBranchId: branchId },
  });
  assert.equal(suspended.status, 200);
  assert.equal(suspended.body.result.isActive, false);
  const afterSuspend = await directory(identity, branchId, headers);
  assert.equal(afterSuspend.body.customers.find(entry => entry.id === customer.id).status, 'suspended');
  assert.equal(afterSuspend.body.stats.suspended, 1);

  const reactivated = await identity({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/status`,
    headers,
    body: { isActive: true, expectedBranchId: branchId },
  });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.body.result.isActive, true);
  const afterReactivate = await directory(identity, branchId, headers);
  const row = afterReactivate.body.customers.find(entry => entry.id === customer.id);
  // Activated again, but still pending: the invitee has not set a password yet.
  assert.equal(row.status, 'pending');
  assert.equal(row.accountLinked, true);
});

test('the directory action is gated by the same permissions as the endpoints', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'عميل الصلاحيات', phone: '777123404',
    idempotencyKey: 'activation-permissions-1', now,
  });
  // Branch manager: may link accounts (`customers.account.link`) but may not
  // activate users (`users.account.manage` is owner-only/global).
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('manager', 'Branch Manager', now, now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId, 'manager', now, userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('manager-branch-manager', 'manager', 'role-branch-manager', branchId, now, userId);
  const managerSession = createSession(db, { userId: 'manager', now });
  const managerHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + managerSession.token,
    'x-csrf-token': managerSession.csrfToken,
  };

  const provisioned = await identity({
    method: 'POST',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/account-provision`,
    headers: managerHeaders,
    body: { verificationNote: 'تحققت من هويته في الصيدلية قبل إصدار الرابط' },
  });
  assert.equal(provisioned.status, 201);

  const status = await identity({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/customers/${customer.id}/status`,
    headers: managerHeaders,
    body: { isActive: false, expectedBranchId: branchId },
  });
  assert.equal(status.status, 403);
  assert.equal(status.body.error, 'FORBIDDEN');

  // A user with no linking permission cannot reach the directory at all.
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('outsider', 'Outsider', now, now);
  const outsiderSession = createSession(db, { userId: 'outsider', now });
  const denied = await identity({
    method: 'GET',
    path: `/api/v1/branches/${branchId}/customers`,
    headers: {
      origin,
      cookie: '__Host-pharmacy_session=' + outsiderSession.token,
      'x-csrf-token': outsiderSession.csrfToken,
    },
    query: { limit: '50' },
  });
  assert.equal(denied.status, 403);
});
