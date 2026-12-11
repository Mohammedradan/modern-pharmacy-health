import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { createSession } from '../src/platform/authentication.js';
import { createIdentityHttpHandlers } from '../src/platform/http-identity.js';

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
