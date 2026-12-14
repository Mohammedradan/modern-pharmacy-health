import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { listUserBranches, resolveBranchContext, BranchAccessError } from '../src/platform/services/branches.js';
import { appendAuditEvent } from '../src/platform/services/audit.js';
import { setBranchMemberActive } from '../src/platform/identity/branch-memberships.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m2-branch-'));
  const dbPath = join(dir, 'branch.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000001' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  return { db, ...boot };
}

test('resolves the default branch only when the user is an active member', t => {
  const { db, userId, branchId } = setup(t);
  assert.equal(resolveBranchContext(db, { userId }).id, branchId);
  assert.equal(listUserBranches(db, userId).length, 1);
});

test('does not allow a client-selected branch without active membership', t => {
  const { db, userId } = setup(t);
  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES('other','OTHER','Other',0,1,?,?)`).run('2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  assert.throws(
    () => resolveBranchContext(db, { userId, requestedBranchId: 'other' }),
    error => error instanceof BranchAccessError && error.code === 'BRANCH_FORBIDDEN'
  );
});

test('cannot deactivate the last globally active user when stale inactive accounts remain assigned', t => {
  const { db, userId, branchId } = setup(t);
  db.prepare(`INSERT INTO users(id,display_name,is_active,created_at,updated_at)
    VALUES('inactive-user','Inactive User',0,?,?)`).run('2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  db.prepare(`INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by)
    VALUES(?,?,1,?,?)`).run(branchId,'inactive-user','2026-01-01T00:00:00Z',userId);
  assert.throws(
    () => setBranchMemberActive(db, {
      actorUserId:userId, branchId, targetUserId:userId, isActive:false,
      requestId:'deactivate-last-active', now:'2026-06-01T00:00:00.000Z'
    }),
    /last active branch member/
  );
  assert.equal(db.prepare('SELECT is_active FROM branch_users WHERE branch_id=? AND user_id=?')
    .get(branchId,userId).is_active,1);
});

test('audit service appends structured before/after data and database prevents mutation', t => {
  const { db, userId, branchId } = setup(t);
  const id = appendAuditEvent(db, {
    actorUserId: userId,
    branchId,
    action: 'catalog.price.changed',
    entityType: 'product',
    entityId: 'product-1',
    before: { priceMinor: '100' },
    after: { priceMinor: '125' },
    reason: 'Approved price update',
    requestId: 'request-1'
  });
  const row = db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(id);
  assert.deepEqual(JSON.parse(row.before_json), { priceMinor: '100' });
  assert.deepEqual(JSON.parse(row.after_json), { priceMinor: '125' });
  assert.throws(() => db.prepare('UPDATE audit_logs SET reason = ? WHERE id = ?').run('tamper', id));
  assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id));
});
