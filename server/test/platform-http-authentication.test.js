import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession, hashPassword } from '../src/platform/auth/authentication.js';
import { createAuthHttpHandlers } from '../src/platform/auth/http-auth.js';

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-http-auth-'));
  const dbPath = join(dir, 'http-auth.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  const password = 'a-long-secure-passphrase-2026';
  const passwordHash = await hashPassword(password);
  db.prepare(`INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at)
    VALUES(?,?,?,?)`).run(boot.userId, passwordHash, 'scrypt', '2026-01-01T00:00:00.000Z');
  let time = new Date('2026-06-01T00:00:00.000Z');
  const handler = createAuthHttpHandlers(db, {
    allowedOrigins: ['https://pharmacy.example.test'],
    throttleSecret: randomBytes(32).toString('hex'),
    clock: () => time,
    limits: { identifierMax: 2, sourceMax: 4, windowMs: 900_000, idleLifetimeMs: 5 * 60_000 }
  });
  return {
    db, ...boot, password, handler,
    advance(ms) { time = new Date(time.getTime() + ms); }
  };
}
const origin = 'https://pharmacy.example.test';
const headers = { origin };
const call = (handler, method, path, extra = {}) =>
  handler({ method, path, headers, remoteAddress: '192.0.2.10', ...extra });
const cookieToken = setCookie => /__Host-pharmacy_session=([^;,]+)/.exec(String(setCookie))?.[1];
const csrfCookieToken = setCookie => /__Host-pharmacy_csrf=([^;,]+)/.exec(String(setCookie))?.[1];

test('one-time enrollment endpoint consumes token, creates credential and starts session', async t => {
  const { db, userId, handler } = await fixture(t);
  db.prepare('DELETE FROM credentials WHERE user_id = ?').run(userId);
  const enrollmentToken = randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO credential_enrollments(id,user_id,token_hash,created_at,expires_at)
    VALUES(?,?,?,?,?)`).run(
      'owner-enrollment', userId,
      createHash('sha256').update(enrollmentToken).digest('hex'),
      '2026-06-01T00:00:00.000Z', '2026-06-01T00:15:00.000Z'
    );
  const enrolled = await call(handler, 'POST', '/api/v1/auth/enroll', {
    body: { userId, enrollmentToken, password: 'new-owner-secure-passphrase-2026' }
  });
  assert.equal(enrolled.status, 201);
  assert.equal(enrolled.body.authenticated, true);
  assert.ok(cookieToken(enrolled.headers['set-cookie']));
  assert.equal(db.prepare('SELECT consumed_at FROM credential_enrollments WHERE id=?')
    .get('owner-enrollment').consumed_at, '2026-06-01T00:00:00.000Z');
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password: 'new-owner-secure-passphrase-2026' }
  });
  assert.equal(login.status, 200);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='auth.enrollment.complete'").get().n, 1);
});

test('HTTP login issues secure host-only cookie and session endpoint reveals only safe user data', async t => {
  const { db, userId, password, handler } = await fixture(t);
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'OWNER@example.test', password }
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.authenticated, true);
  assert.ok(login.body.csrfToken);
  const setCookies = login.headers['set-cookie'];
  assert.equal(Array.isArray(setCookies), true);
  const sessionCookie = setCookies.find(value => value.startsWith('__Host-pharmacy_session='));
  const csrfCookie = setCookies.find(value => value.startsWith('__Host-pharmacy_csrf='));
  assert.match(sessionCookie, /Secure/);
  assert.match(sessionCookie, /HttpOnly/);
  assert.match(sessionCookie, /SameSite=Lax/);
  assert.match(sessionCookie, /Path=\//);
  assert.doesNotMatch(sessionCookie, /Domain=/);
  assert.match(csrfCookie, /Secure/);
  assert.match(csrfCookie, /SameSite=Lax/);
  assert.doesNotMatch(csrfCookie, /HttpOnly/);
  assert.equal(csrfCookieToken(setCookies), login.body.csrfToken);
  const token = cookieToken(login.headers['set-cookie']);
  assert.ok(token);
  assert.equal(db.prepare('SELECT token_hash FROM sessions').get().token_hash,
    createHash('sha256').update(token).digest('hex'));
  const session = await handler({
    method: 'GET', path: '/api/v1/auth/session',
    headers: { cookie: `__Host-pharmacy_session=${token}` }
  });
  assert.equal(session.status, 200);
  assert.equal(session.body.authenticated, true);
  assert.equal(session.body.user.id, userId);
  assert.equal(session.body.user.display_name, 'Owner');
  assert.equal(session.body.user.email, 'owner@example.test');
  assert.deepEqual(session.body.user.roles, ['owner']); // owner has both global and branch assignments
  const { permissions } = session.body.user;
  assert.equal(new Set(permissions).size, permissions.length);
  assert.ok(permissions.includes('orders.read'));
  assert.ok(permissions.includes('customers.account.link'));
  assert.ok(!permissions.includes('platform.setup.manage'));
  assert.ok(!permissions.includes('customer.self.read'));
  assert.equal('password' in session.body.user, false);
  assert.equal('csrfToken' in session.body, false);
});

test('session navigation uses active roles and memberships without mixing branch grants', async t => {
  const { db, userId, branchId, handler } = await fixture(t);
  const now = '2026-06-01T00:00:00.000Z';
  const path = '/api/v1/auth/session';
  assert.deepEqual((await handler({ method: 'GET', path })).body, { authenticated: false });
  db.prepare('INSERT INTO branches(id,code,name,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('other', 'OTHER', 'Other branch', now, now);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('staff', 'Staff', now, now);
  for (const [branch, role] of [[branchId, 'role-courier'], ['other', 'role-branch-manager']]) {
    db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
      .run(branch, 'staff', now, userId);
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
      .run('staff-' + role, 'staff', role, branch, now, userId);
  }
  const { token } = createSession(db, { userId: 'staff', now });
  const read = async () => (await handler({
    method: 'GET', path, headers: { cookie: '__Host-pharmacy_session=' + token }
  })).body.user;
  const staff = await read();
  assert.deepEqual(staff.roles, ['branch_manager', 'courier']);
  // Account linking has its own branch picker. The operations queue follows the active branch.
  assert.deepEqual(staff.permissions, ['customers.account.link', 'fulfillment.deliver.assigned']);
  db.prepare('INSERT INTO user_branch_preferences(user_id,branch_id,updated_at) VALUES(?,?,?)').run('staff','other',now);
  const switched = await read();
  for (const permission of ['settings.manage','audit.read','storefront.manage','support.manage','support.reply','prescriptions.read','prescriptions.review','treatment_requests.read','treatment_requests.review','reports.read','accounting.account.read','accounting.reconcile','accounting.journal.read','accounting.period.read','accounting.period.manage','accounting.period.close','accounting.period.reopen','customer.account.read', 'cash.shift.read', 'cash.shift.open', 'cash.shift.close', 'cash.shift.close.any','inventory.receipt.post','purchasing.invoice.read','purchasing.invoice.post','purchasing.payment.read','purchasing.payment.post','purchasing.return.read','purchasing.return.post','orders.read','orders.review','fulfillment.dispatch','fulfillment.deliver.assigned','users.read','users.manage','roles.read','roles.assign','inventory.read','inventory.adjust','catalog.product.read','catalog.product.manage','catalog.price.change']) {
    assert.ok(switched.permissions.includes(permission));
  }
  db.prepare('DELETE FROM user_branch_preferences WHERE user_id=?').run('staff');
  db.prepare('UPDATE branch_users SET is_active=0 WHERE user_id=? AND branch_id=?').run('staff', branchId);
  assert.deepEqual((await read()).permissions, ['customers.account.link']);
  db.prepare('UPDATE roles SET is_active=0 WHERE code=?').run('branch_manager');
  assert.deepEqual((await read()).roles, []);
  assert.deepEqual((await read()).permissions, []);
});

test('HTTP session refresh uses the configured idle timeout', async t => {
  const { db, password, handler, advance } = await fixture(t);
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password }
  });
  const token = cookieToken(login.headers['set-cookie']);
  advance(60_000);
  const session = await handler({
    method: 'GET', path: '/api/v1/auth/session',
    headers: { cookie: `__Host-pharmacy_session=${token}` }
  });
  assert.equal(session.body.authenticated, true);
  const row = db.prepare('SELECT idle_expires_at FROM sessions').get();
  assert.equal(row.idle_expires_at, '2026-06-01T00:06:00.000Z');
});

test('login and enrollment still reject foreign or missing Origin before credential work', async t => {
  const { handler } = await fixture(t);
  for (const path of ['/api/v1/auth/login', '/api/v1/auth/enroll']) {
    for (const headers of [{ origin: 'https://attacker.example' }, {}]) {
      const result = await handler({
        method: 'POST', path, headers,
        body: { identifier: 'owner@example.test', password: 'wrong-password' }
      });
      assert.equal(result.status, 403);
      assert.equal(result.body.error, 'ORIGIN_REJECTED');
    }
  }
});

test('login throttles repeated failures without disclosing account existence or extending lockout on blocked retries', async t => {
  const { db, handler } = await fixture(t);
  const attempt = () => call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password: 'incorrect-password' }
  });
  assert.equal((await attempt()).status, 401);
  assert.equal((await attempt()).status, 401);
  const limited = await attempt();
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error, 'LOGIN_THROTTLED');
  assert.ok(limited.headers['retry-after']);
  const recordedBeforeRetry = db.prepare('SELECT count(*) AS n FROM login_attempts WHERE succeeded=0').get().n;
  assert.equal(recordedBeforeRetry, 2);
  assert.equal((await attempt()).status, 429);
  assert.equal((await attempt()).status, 429);
  const recordedAfterRetries = db.prepare('SELECT count(*) AS n FROM login_attempts WHERE succeeded=0').get().n;
  assert.equal(recordedAfterRetries, recordedBeforeRetry);
});

test('HTTP refresh rotates the cookie and CSRF token, invalidating the previous pair', async t => {
  const { db, password, handler } = await fixture(t);
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password }
  });
  const oldToken = cookieToken(login.headers['set-cookie']);
  const refreshed = await handler({
    method: 'POST', path: '/api/v1/auth/refresh',
    headers: {
      origin, cookie: `__Host-pharmacy_session=${oldToken}`,
      'x-csrf-token': login.body.csrfToken
    }
  });
  assert.equal(refreshed.status, 200);
  const newToken = cookieToken(refreshed.headers['set-cookie']);
  assert.ok(newToken);
  assert.notEqual(newToken, oldToken);
  assert.notEqual(refreshed.body.csrfToken, login.body.csrfToken);
  assert.equal(csrfCookieToken(refreshed.headers['set-cookie']), refreshed.body.csrfToken);
  assert.equal(csrfCookieToken(refreshed.headers['set-cookie']), refreshed.body.csrfToken);
  const oldSession = await handler({
    method: 'GET', path: '/api/v1/auth/session',
    headers: { cookie: `__Host-pharmacy_session=${oldToken}` }
  });
  assert.equal(oldSession.body.authenticated, false);
  const newSession = await handler({
    method: 'GET', path: '/api/v1/auth/session',
    headers: { cookie: `__Host-pharmacy_session=${newToken}` }
  });
  assert.equal(newSession.body.authenticated, true);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='auth.session.rotate'").get().n, 1);
});

test('logout requires Origin and matching CSRF token, then revokes session', async t => {
  const { db, handler, password } = await fixture(t);
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password }
  });
  const token = cookieToken(login.headers['set-cookie']);
  const cookie = `__Host-pharmacy_session=${token}`;
  const rejected = await handler({
    method: 'POST', path: '/api/v1/auth/logout',
    headers: { origin, cookie, 'x-csrf-token': 'wrong-csrf-token' }
  });
  assert.equal(rejected.status, 403);
  const logout = await handler({
    method: 'POST', path: '/api/v1/auth/logout',
    headers: { origin, cookie, 'x-csrf-token': login.body.csrfToken }
  });
  assert.equal(logout.status, 204);
  assert.equal(Array.isArray(logout.headers['set-cookie']), true);
  assert.equal(logout.headers['set-cookie'].length, 2);
  assert.ok(logout.headers['set-cookie'].every(value => /Max-Age=0/.test(value)));
  assert.equal(db.prepare('SELECT revoked_at FROM sessions').get().revoked_at, '2026-06-01T00:00:00.000Z');
});



test('refresh rejects an invalid CSRF token without rotating the active session', async t => {
  const { db, password, handler } = await fixture(t);
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password }
  });
  const token = cookieToken(login.headers['set-cookie']);
  const rejected = await handler({
    method: 'POST', path: '/api/v1/auth/refresh',
    headers: {
      origin, cookie: `__Host-pharmacy_session=${token}`,
      'x-csrf-token': 'invalid-csrf-token'
    }
  });
  assert.equal(rejected.status, 403);
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs WHERE action=\'auth.session.rotate\'').get().n, 0);
  const session = await handler({
    method: 'GET', path: '/api/v1/auth/session',
    headers: { cookie: `__Host-pharmacy_session=${token}` }
  });
  assert.equal(session.body.authenticated, true);
});


