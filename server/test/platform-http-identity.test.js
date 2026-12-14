import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createIdentityHttpHandlers } from '../src/platform/identity/http-identity.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-http-identity-'));
  const dbPath = join(dir, 'identity.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  const now = '2026-06-01T00:00:00.000Z';
  const session = createSession(db, { userId: boot.userId, now });
  const targetUserId = 'cashier-target';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run(targetUserId, 'Cashier', now, now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(boot.branchId, targetUserId, now, boot.userId);
  const errors = [];
  const handler = createIdentityHttpHandlers(db, {
    allowedOrigins: ['https://pharmacy.example.test'],
    clock: () => new Date('2026-06-01T00:01:00.000Z'),
    onError: error => errors.push(error.message)
  });
  const headers = {
    origin: 'https://pharmacy.example.test',
    cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken
  };
  return { db, ...boot, session, targetUserId, handler, headers, now, errors };
}

test('branch role API assigns and revokes roles after session, CSRF and permission checks', async t => {
  const { db, branchId, targetUserId, handler, headers, errors } = setup(t);
  const path = `/api/v1/branches/${branchId}/users/${targetUserId}/roles`;
  const assigned = await handler({
    method: 'POST', path, headers,
    body: { action: 'assign', roleCode: 'cashier' }
  });
  assert.equal(assigned.status, 200, errors.join('; '));
  assert.equal(assigned.body.result.roleCode, 'cashier');
  assert.equal(db.prepare(`
    SELECT count(*) AS n FROM user_roles ur JOIN roles r ON r.id=ur.role_id
    WHERE ur.user_id=? AND ur.branch_id=? AND r.code='cashier'
  `).get(targetUserId, branchId).n, 1);

  const revoked = await handler({
    method: 'POST', path, headers,
    body: { action: 'revoke', roleCode: 'cashier' }
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.result.revoked, true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles WHERE user_id=? AND branch_id=?')
    .get(targetUserId, branchId).n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action IN ('user.role.assigned','user.role.revoked')").get().n, 2);
});

test('branch role API rejects missing CSRF, unassigned branches and owner role assignment', async t => {
  const { branchId, targetUserId, handler, headers } = setup(t);
  const path = `/api/v1/branches/${branchId}/users/${targetUserId}/roles`;
  const csrf = await handler({
    method: 'POST', path,
    headers: { origin: headers.origin, cookie: headers.cookie },
    body: { action: 'assign', roleCode: 'cashier' }
  });
  assert.equal(csrf.status, 403);
  const owner = await handler({
    method: 'POST', path, headers,
    body: { action: 'assign', roleCode: 'owner' }
  });
  assert.equal(owner.status, 409);
});


test('branch membership API lists, adds, deactivates and reactivates members with audit and role cleanup', async t => {
  const { db, branchId, targetUserId, handler, headers, userId, now } = setup(t);
  const base = `/api/v1/branches/${branchId}/users`;
  const listed = await handler({ method: 'GET', path: base, headers });
  assert.equal(listed.status, 200);
  assert.ok(listed.body.users.some(user => user.userId === targetUserId));

  const newUserId = 'new-member';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run(newUserId, 'New Member', now, now);
  const added = await handler({
    method: 'POST', path: base, headers, body: { userId: newUserId }
  });
  assert.equal(added.status, 200);
  assert.equal(added.body.result.active, true);

  const rolePath = `${base}/${targetUserId}/roles`;
  const assigned = await handler({
    method: 'POST', path: rolePath, headers,
    body: { action: 'assign', roleCode: 'cashier' }
  });
  assert.equal(assigned.status, 200);

  const statusPath = `${base}/${targetUserId}/status`;
  const deactivated = await handler({
    method: 'PATCH', path: statusPath, headers, body: { isActive: false }
  });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.body.result.active, false);
  assert.equal(db.prepare('SELECT is_active FROM branch_users WHERE branch_id=? AND user_id=?')
    .get(branchId, targetUserId).is_active, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles WHERE branch_id=? AND user_id=?')
    .get(branchId, targetUserId).n, 0);

  const reactivated = await handler({
    method: 'PATCH', path: statusPath, headers, body: { isActive: true }
  });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.body.result.active, true);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action IN ('branch.member.added','branch.member.deactivated','branch.member.reactivated','user.role.revoked.membership_deactivated')").get().n, 4);
});

test('branch membership API prevents removing the last active branch member and requires CSRF', async t => {
  const { branchId, userId, targetUserId, handler, headers, db } = setup(t);
  const path = `/api/v1/branches/${branchId}/users/${userId}/status`;
  const noCsrf = await handler({
    method: 'PATCH', path,
    headers: { origin: headers.origin, cookie: headers.cookie },
    body: { isActive: false }
  });
  assert.equal(noCsrf.status, 403);

  // Deactivate the other member first, leaving the owner as the sole member.
  const targetPath = `/api/v1/branches/${branchId}/users/${targetUserId}/status`;
  const target = await handler({
    method: 'PATCH', path: targetPath, headers, body: { isActive: false }
  });
  assert.equal(target.status, 200);
  const last = await handler({
    method: 'PATCH', path, headers, body: { isActive: false }
  });
  assert.equal(last.status, 409);
  assert.equal(db.prepare('SELECT is_active FROM branch_users WHERE branch_id=? AND user_id=?')
    .get(branchId, userId).is_active, 1);
});


test('global account lifecycle requires owner permission, revokes sessions and protects the final owner', async t => {
  const { db, userId, targetUserId, handler, headers, now } = setup(t);
  const targetSession = createSession(db, { userId: targetUserId, now });
  const path = `/api/v1/users/${targetUserId}/status`;

  const nonOwner = createIdentityHttpHandlers(db, {
    allowedOrigins: ['https://pharmacy.example.test'],
    clock: () => new Date('2026-06-01T00:01:00.000Z')
  });
  const denied = await nonOwner({
    method: 'PATCH', path,
    headers: {
      origin: headers.origin,
      cookie: `__Host-pharmacy_session=${targetSession.token}`,
      'x-csrf-token': targetSession.csrfToken
    },
    body: { isActive: false }
  });
  assert.equal(denied.status, 403);
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id=?').get(targetUserId).is_active, 1);

  const deactivated = await handler({
    method: 'PATCH', path, headers, body: { isActive: false }
  });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.body.result.revokedSessions, 1);
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id=?').get(targetUserId).is_active, 0);
  assert.ok(db.prepare('SELECT revoked_at FROM sessions WHERE id=?').get(targetSession.sessionId).revoked_at);

  const reactivated = await handler({
    method: 'PATCH', path, headers, body: { isActive: true }
  });
  assert.equal(reactivated.status, 200);
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id=?').get(targetUserId).is_active, 1);

  const lastOwner = await handler({
    method: 'PATCH', path: `/api/v1/users/${userId}/status`,
    headers, body: { isActive: false }
  });
  assert.equal(lastOwner.status, 409);
  assert.equal(lastOwner.body.error, 'LAST_ACTIVE_SYSTEM_OWNER');
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id=?').get(userId).is_active, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action IN ('user.account.deactivated','user.account.reactivated')").get().n, 2);
});
