import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { resolveActiveBranchId, resolveBranchContext } from '../src/platform/services/branches.js';
import { createBranch } from '../src/platform/admin/branches-admin.js';
import { readDashboard } from '../src/platform/services/dashboard.js';
import { createAdminHttpHandlers } from '../src/platform/admin/http-admin.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-branch-context-'));
  const dbPath = join(dir, 'branch-context.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId: boot.userId, now });
  const headers = {
    origin, cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken
  };
  const handler = createAdminHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return { db, ...boot, handler, headers };
}

test('branch context reads the stored preference and rejects foreign branches', async t => {
  const { db, handler, headers, branchId, userId } = setup(t);

  const initial = await handler({ method: 'GET', path: '/api/v1/admin/branch-context', headers });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.activeBranchId, branchId);
  assert.ok(initial.body.branches.some(branch => branch.id === branchId && branch.is_default === 1));

  const second = createBranch(db, {
    actorUserId: userId, name: 'فرع الخمار', code: 'KHA', now
  });
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(second.id, userId, now, userId);
  const noCsrf = await handler({
    method: 'PATCH', path: '/api/v1/admin/branch-context',
    headers: { origin, cookie: headers.cookie }, body: { branchId: second.id }
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.body.error, 'CSRF_REJECTED');

  const foreign = await handler({
    method: 'PATCH', path: '/api/v1/admin/branch-context', headers,
    body: { branchId: 'not-a-branch' }
  });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.error, 'BRANCH_FORBIDDEN');

  const switched = await handler({
    method: 'PATCH', path: '/api/v1/admin/branch-context', headers,
    body: { branchId: second.id }
  });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.activeBranchId, second.id);
  assert.equal(db.prepare('SELECT branch_id AS branchId FROM user_branch_preferences WHERE user_id=?').get(userId).branchId, second.id);

  const audit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs
    WHERE action='user.branch_context.changed'`).get();
  assert.equal(audit.n, 1);

  const reloaded = await handler({ method: 'GET', path: '/api/v1/admin/branch-context', headers });
  assert.equal(reloaded.body.activeBranchId, second.id);

  // Deactivating membership of the preferred branch falls back to the default branch.
  db.prepare('UPDATE branch_users SET is_active=0 WHERE user_id=? AND branch_id=?').run(userId, second.id);
  assert.equal(resolveActiveBranchId(db, userId), branchId);

  // Switching back to the default branch stores the preference again.
  const back = await handler({
    method: 'PATCH', path: '/api/v1/admin/branch-context', headers, body: { branchId }
  });
  assert.equal(back.body.activeBranchId, branchId);
});

test('dashboard resolves its branch from the user preference', async t => {
  const { db, headers, handler, branchId, userId } = setup(t);
  const second = createBranch(db, {
    actorUserId: userId, name: 'فرع الثورة', code: 'THW', now
  });
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(second.id, userId, now, userId);
  await handler({
    method: 'PATCH', path: '/api/v1/admin/branch-context', headers, body: { branchId: second.id }
  });

  const context = resolveBranchContext(db, { userId });
  assert.equal(context.id, second.id);
  const dashboard = readDashboard(db, { userId, now });
  assert.equal(dashboard.branchName, 'فرع الثورة');
  assert.equal(dashboard.branchId, second.id);
});
