import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { hashPassword } from '../src/platform/authentication.js';
import { createAuthHttpHandlers } from '../src/platform/http-auth.js';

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
const cookieToken = setCookie => /__Host-pharmacy_session=([^;]+)/.exec(setCookie)?.[1];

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
  assert.match(login.headers['set-cookie'], /Secure/);
  assert.match(login.headers['set-cookie'], /HttpOnly/);
  assert.match(login.headers['set-cookie'], /SameSite=Lax/);
  assert.match(login.headers['set-cookie'], /Path=\//);
  assert.doesNotMatch(login.headers['set-cookie'], /Domain=/);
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
  assert.equal('password' in session.body.user, false);
  assert.equal('csrfToken' in session.body, false);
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

test('login rejects foreign or missing Origin before credential work', async t => {
  const { handler } = await fixture(t);
  const foreign = await handler({
    method: 'POST', path: '/api/v1/auth/login',
    headers: { origin: 'https://attacker.example' },
    body: { identifier: 'owner@example.test', password: 'wrong-password' }
  });
  assert.equal(foreign.status, 403);
  const missing = await handler({
    method: 'POST', path: '/api/v1/auth/login',
    headers: {}, body: { identifier: 'owner@example.test', password: 'wrong-password' }
  });
  assert.equal(missing.status, 403);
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
  assert.match(logout.headers['set-cookie'], /Max-Age=0/);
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


test('CSRF bootstrap requires exact Origin and a valid session, then replaces the prior token', async t => {
  const { db, password, handler } = await fixture(t);
  const login = await call(handler, 'POST', '/api/v1/auth/login', {
    body: { identifier: 'owner@example.test', password }
  });
  const token = cookieToken(login.headers['set-cookie']);
  const cookie = `__Host-pharmacy_session=${token}`;

  const anonymous = await handler({
    method: 'POST', path: '/api/v1/auth/csrf', headers: { origin }
  });
  assert.equal(anonymous.status, 401);

  const foreign = await handler({
    method: 'POST', path: '/api/v1/auth/csrf',
    headers: { origin: 'https://attacker.example', cookie }
  });
  assert.equal(foreign.status, 403);
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs WHERE action=\'auth.csrf.rotate\'').get().n, 0);

  const bootstrap = await handler({
    method: 'POST', path: '/api/v1/auth/csrf', headers: { origin, cookie }
  });
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.body.authenticated, true);
  assert.ok(bootstrap.body.csrfToken);
  assert.notEqual(bootstrap.body.csrfToken, login.body.csrfToken);
  assert.equal(bootstrap.headers['set-cookie'], undefined);

  const oldToken = await handler({
    method: 'POST', path: '/api/v1/auth/logout',
    headers: { origin, cookie, 'x-csrf-token': login.body.csrfToken }
  });
  assert.equal(oldToken.status, 403);
  const logout = await handler({
    method: 'POST', path: '/api/v1/auth/logout',
    headers: { origin, cookie, 'x-csrf-token': bootstrap.body.csrfToken }
  });
  assert.equal(logout.status, 204);
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs WHERE action=\'auth.csrf.rotate\'').get().n, 1);
});

test('CSRF bootstrap is POST-only', async t => {
  const { handler } = await fixture(t);
  const result = await call(handler, 'GET', '/api/v1/auth/csrf');
  assert.equal(result.status, 404);
});
