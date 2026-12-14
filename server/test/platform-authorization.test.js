import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { assertPermission, hasPermission, AuthorizationError } from '../src/platform/services/authorization.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m2-auth-'));
  const dbPath = join(dir, 'auth.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  return db;
}

test('system owner receives explicit global and branch-scoped permissions', t => {
  const db = setup(t);
  const owner = db.prepare('SELECT id FROM users LIMIT 1').get().id;
  const branch = db.prepare('SELECT id FROM branches LIMIT 1').get().id;
  assert.equal(hasPermission(db, { userId: owner, permissionCode: 'platform.setup.manage' }), true);
  assert.equal(hasPermission(db, { userId: owner, permissionCode: 'sales.sale.post', branchId: branch }), true);
});

test('branch-scoped permissions require active membership and branch context', t => {
  const db = setup(t);
  const owner = db.prepare('SELECT id FROM users LIMIT 1').get().id;
  assert.equal(hasPermission(db, { userId: owner, permissionCode: 'sales.sale.post' }), false);
  db.prepare('UPDATE branch_users SET is_active = 0 WHERE user_id = ?').run(owner);
  const branch = db.prepare('SELECT id FROM branches LIMIT 1').get().id;
  assert.equal(hasPermission(db, { userId: owner, permissionCode: 'sales.sale.post', branchId: branch }), false);
});

test('global permissions require a global role assignment', t => {
  const db = setup(t);
  const owner = db.prepare('SELECT id FROM users LIMIT 1').get().id;
  db.prepare('DELETE FROM user_roles WHERE user_id = ? AND branch_id IS NULL').run(owner);
  assert.equal(hasPermission(db, { userId: owner, permissionCode: 'platform.setup.manage' }), false);
});

test('cashier template does not grant exceptional discount override', t => {
  const db = setup(t);
  const branch = db.prepare('SELECT id FROM branches LIMIT 1').get().id;
  const cashierRole = db.prepare("SELECT id FROM roles WHERE code='cashier'").get().id;
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('cashier-user','Cashier',new Date().toISOString(),new Date().toISOString());
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run(branch,'cashier-user',new Date().toISOString());
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)')
    .run('cashier-assignment','cashier-user',cashierRole,branch,new Date().toISOString());
  assert.equal(hasPermission(db, { userId: 'cashier-user', permissionCode: 'sales.sale.post', branchId: branch }), true);
  assert.equal(hasPermission(db, { userId: 'cashier-user', permissionCode: 'sales.discount.override', branchId: branch }), false);
});

test('assertPermission throws a stable forbidden error', t => {
  const db = setup(t);
  assert.throws(
    () => assertPermission(db, { userId: 'missing-user', permissionCode: 'sales.sale.post', branchId: 'missing-branch' }),
    error => error instanceof AuthorizationError && error.code === 'FORBIDDEN'
  );
});
