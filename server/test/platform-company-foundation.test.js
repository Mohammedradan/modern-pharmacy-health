import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { assertCompanyBranchPermission } from '../src/platform/tenancy/company-scope.js';

const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));
const stamp = '2026-01-01T00:00:00.000Z';
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pharmacy-company-foundation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'test.sqlite');
  migrateDatabase({ dbPath });
  const { userId, branchId } = bootstrapPlatform({ dbPath, ownerName: 'مالك اختباري', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON');
  t.after(() => db.close());
  db.prepare('INSERT INTO branches(id,code,name,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('branch-b', 'B', 'فرع ب', stamp, stamp);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('user-b', 'موظف اختباري', stamp, stamp);
  const branchMember = db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)');
  branchMember.run('branch-b', userId, stamp); // Even global owner + branch grant is insufficient across companies.
  branchMember.run('branch-b', 'user-b', stamp);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)')
    .run('cashier-b', 'user-b', 'role-cashier', 'branch-b', stamp);
  const company = db.prepare('INSERT INTO tenant_companies(id,code,name,created_at,updated_at) VALUES(?,?,?,?,?)');
  company.run('company-a', 'A', 'شركة أ', stamp, stamp);
  company.run('company-b', 'B', 'شركة ب', stamp, stamp);
  const branch = db.prepare('INSERT INTO tenant_company_branches(company_id,branch_id,assigned_at) VALUES(?,?,?)');
  branch.run('company-a', branchId, stamp);
  branch.run('company-b', 'branch-b', stamp);
  const member = db.prepare('INSERT INTO tenant_company_members(company_id,user_id,assigned_at) VALUES(?,?,?)');
  member.run('company-a', userId, stamp);
  member.run('company-b', 'user-b', stamp);
  const grant = (user, companyId, branchId, permissionCode = 'sales.sale.post') =>
    assertCompanyBranchPermission(db, { userId: user, companyId, branchId, permissionCode });
  return { db, userId, branchId, grant };
}

test('company branch permission requires both active memberships and a branch-scoped grant', t => {
  const { db, userId, branchId, grant } = fixture(t);
  assert.deepEqual(grant(userId, 'company-a', branchId), { companyId: 'company-a', branchId });
  assert.deepEqual(grant('user-b', 'company-b', 'branch-b'), { companyId: 'company-b', branchId: 'branch-b' });
  for (const call of [
    () => grant(userId, 'company-b', 'branch-b'),
    () => grant(userId, 'company-a', 'branch-b'),
    () => grant('user-b', 'company-a', branchId),
    () => grant('user-b', 'company-b', 'branch-b', 'prescriptions.review'),
    () => grant(userId, 'company-a', branchId, 'branches.manage'),
    () => grant(userId, 'company-a', branchId, 'missing'),
    () => grant(userId, '', branchId),
    () => assertCompanyBranchPermission(db)
  ]) assert.throws(call, e => e.code === 'FORBIDDEN');
  db.prepare("UPDATE tenant_company_members SET is_active=0 WHERE company_id='company-a' AND user_id=?").run(userId);
  assert.throws(() => grant(userId, 'company-a', branchId), e => e.code === 'FORBIDDEN');
  db.prepare("UPDATE tenant_company_members SET is_active=1 WHERE company_id='company-a' AND user_id=?").run(userId);
  db.prepare("UPDATE tenant_companies SET is_active=0 WHERE id='company-a'").run();
  assert.throws(() => grant(userId, 'company-a', branchId), e => e.code === 'FORBIDDEN');
  db.prepare("UPDATE tenant_companies SET is_active=1 WHERE id='company-a'").run();
  db.prepare('UPDATE branch_users SET is_active=0 WHERE branch_id=? AND user_id=?').run(branchId, userId);
  assert.throws(() => grant(userId, 'company-a', branchId), e => e.code === 'FORBIDDEN');
  db.prepare('UPDATE branch_users SET is_active=1 WHERE branch_id=? AND user_id=?').run(branchId, userId);
  db.prepare('UPDATE branches SET is_active=0 WHERE id=?').run(branchId);
  assert.throws(() => grant(userId, 'company-a', branchId), e => e.code === 'FORBIDDEN');
});

test('branch ownership cannot be duplicated, moved, deleted or replaced', t => {
  const { db, branchId } = fixture(t);
  assert.throws(() => db.prepare('INSERT INTO tenant_company_branches(company_id,branch_id,assigned_at) VALUES(?,?,?)')
    .run('company-b', branchId, stamp));
  assert.throws(() => db.prepare('INSERT OR REPLACE INTO tenant_company_branches(company_id,branch_id,assigned_at) VALUES(?,?,?)')
    .run('company-b', branchId, stamp));
  assert.throws(() => db.prepare("UPDATE tenant_company_branches SET company_id='company-b' WHERE branch_id=?").run(branchId));
  assert.throws(() => db.prepare('DELETE FROM tenant_company_branches WHERE branch_id=?').run(branchId));
  assert.equal(db.prepare('SELECT company_id FROM tenant_company_branches WHERE branch_id=?').get(branchId).company_id, 'company-a');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('additive foundation migration does not backfill or change existing operational rows', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pharmacy-company-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prior = join(dir, 'prior'); mkdirSync(prior);
  for (const file of readdirSync(migrations).filter(name => /^\d{4}_/.test(name) && !name.startsWith('0030_') && !name.startsWith('0031_') && !name.startsWith('0032_') && !name.startsWith('0033_') && !name.startsWith('0034_') && !name.startsWith('0035_'))) {
    copyFileSync(join(migrations, file), join(prior, file));
  }
  const dbPath = join(dir, 'existing.sqlite');
  migrateDatabase({ dbPath, migrationsDir: prior });
  bootstrapPlatform({ dbPath, ownerName: 'مالك قديم', ownerEmail: 'existing@example.test' });
  const read = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { return ['branches', 'users', 'user_roles', 'branch_users', 'audit_logs', 'products', 'app_settings']
      .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()); }
    finally { db.close(); }
  };
  const before = read();
  assert.deepEqual(migrateDatabase({ dbPath }).applied, ['0030_company_isolation_foundation.sql', '0031_order_sale_charge_breakdown.sql', '0032_entity_accent_emerald.sql', '0033_partner_pharmacist.sql', '0034_partner_routing.sql', '0035_partner_integration.sql']);
  assert.deepEqual(read(), before);
  assert.deepEqual(migrateDatabase({ dbPath }).applied, []);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    for (const table of ['tenant_companies', 'tenant_company_branches', 'tenant_company_members'])
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
  } finally { db.close(); }
});
