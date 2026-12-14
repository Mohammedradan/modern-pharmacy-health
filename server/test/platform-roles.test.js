import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { assignBranchRole, revokeBranchRole } from '../src/platform/identity/roles.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m2-roles-'));
  const dbPath = join(dir, 'roles.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('manager-user','Manager',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run(boot.branchId,'manager-user',now);
  const managerRole = db.prepare("SELECT id FROM roles WHERE code='branch_manager'").get().id;
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)')
    .run('manager-role-assignment','manager-user',managerRole,boot.branchId,now);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('cashier-user','Cashier',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run(boot.branchId,'cashier-user',now);
  t.after(() => db.close());
  return { db, branchId: boot.branchId };
}

test('branch manager can assign and revoke a permitted role with audit events', t => {
  const { db, branchId } = setup(t);
  const assigned = assignBranchRole(db, {
    actorUserId: 'manager-user', targetUserId: 'cashier-user',
    roleCode: 'cashier', branchId, requestId: 'assign-request'
  });
  assert.equal(assigned.roleCode, 'cashier');
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles WHERE user_id=? AND branch_id=?').get('cashier-user',branchId).n, 1);
  const revoked = revokeBranchRole(db, {
    actorUserId: 'manager-user', targetUserId: 'cashier-user',
    roleCode: 'cashier', branchId, requestId: 'revoke-request'
  });
  assert.equal(revoked.revoked, true);
  const events = db.prepare("SELECT action FROM audit_logs WHERE action IN ('user.role.assigned','user.role.revoked') ORDER BY occurred_at, action").all();
  assert.equal(events.length, 2);
});

test('branch manager cannot assign System Owner role', t => {
  const { db, branchId } = setup(t);
  assert.throws(() => assignBranchRole(db, {
    actorUserId: 'manager-user', targetUserId: 'cashier-user',
    roleCode: 'owner', branchId, requestId: 'owner-assign'
  }), /only be assigned through controlled platform bootstrap/);
});

test('user without role assignment permission cannot manage roles', t => {
  const { db, branchId } = setup(t);
  db.prepare('DELETE FROM user_roles WHERE user_id=?').run('manager-user');
  assert.throws(() => assignBranchRole(db, {
    actorUserId: 'manager-user', targetUserId: 'cashier-user',
    roleCode: 'cashier', branchId, requestId: 'denied-assign'
  }), error => error.code === 'FORBIDDEN');
});

test('role assignment rejects self-assignment', t => {
  const { db, branchId } = setup(t);
  assert.throws(() => assignBranchRole(db, {
    actorUserId: 'manager-user', targetUserId: 'manager-user',
    roleCode: 'cashier', branchId, requestId: 'self-assign'
  }), /Self-assignment/);
});
