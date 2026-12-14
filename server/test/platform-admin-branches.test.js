import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createAdminHttpHandlers } from '../src/platform/admin/http-admin.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-branches-admin-'));
  const dbPath = join(dir, 'branches.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());

  db.prepare('INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)')
    .run('branch-manager', 'branch-manager', now, now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(boot.branchId, 'branch-manager', now, boot.userId);
  const managerRole = db.prepare("SELECT id FROM roles WHERE code='branch_manager'").get();
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('manager-role', 'branch-manager', managerRole.id, boot.branchId, now, boot.userId);
  const manager = createSession(db, { userId: 'branch-manager', now });

  const ownerSession = createSession(db, { userId: boot.userId, now });
  const headersFor = session => ({
    origin, cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken
  });
  const handler = createAdminHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return {
    db, ...boot, handler,
    ownerHeaders: headersFor(ownerSession),
    managerHeaders: headersFor(manager)
  };
}

test('branches console lists all branches and requires branches.manage', async t => {
  const { handler, ownerHeaders, managerHeaders, branchId } = setup(t);
  const denied = await handler({ method: 'GET', path: '/api/v1/admin/branches', headers: managerHeaders });
  assert.equal(denied.status, 403);

  const read = await handler({ method: 'GET', path: '/api/v1/admin/branches', headers: ownerHeaders });
  assert.equal(read.status, 200);
  const main = read.body.branches.find(branch => branch.id === branchId);
  assert.ok(main);
  assert.equal(main.isDefault, true);
  assert.equal(main.isActive, true);
  assert.ok(main.memberCount >= 1);
});

test('branch create validates the code, audits creation and appears in the listing', async t => {
  const { db, handler, ownerHeaders } = setup(t);
  const invalid = await handler({
    method: 'POST', path: '/api/v1/admin/branches', headers: ownerHeaders,
    body: { code: 'bad code!', name: 'فرع' }
  });
  assert.equal(invalid.status, 400);

  const created = await handler({
    method: 'POST', path: '/api/v1/admin/branches', headers: ownerHeaders,
    body: { code: 'SANA', name: 'فرع صنعاء الرئيسي', hoursText: 'السبت – الخميس: 8 ص – 11 م' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.branch.code, 'SANA');
  assert.equal(created.body.branch.isActive, true);

  const duplicate = await handler({
    method: 'POST', path: '/api/v1/admin/branches', headers: ownerHeaders,
    body: { code: 'sana', name: 'مكرر' }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, 'BRANCH_CODE_TAKEN');

  const audit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action='branch.created'`).get();
  assert.equal(audit.n, 1);
  const read = await handler({ method: 'GET', path: '/api/v1/admin/branches', headers: ownerHeaders });
  assert.ok(read.body.branches.some(branch => branch.code === 'SANA'));
});

test('branch update changes details, switches the default and guards deactivation', async t => {
  const { db, handler, ownerHeaders, branchId } = setup(t);
  const created = await handler({
    method: 'POST', path: '/api/v1/admin/branches', headers: ownerHeaders,
    body: { code: 'TAIZ', name: 'فرع تعز' }
  });
  const newId = created.body.branch.id;

  const renamed = await handler({
    method: 'PATCH', path: `/api/v1/admin/branches/${newId}`, headers: ownerHeaders,
    body: { name: 'فرع تعز الجديد', hoursText: 'يومياً 9 ص – 10 م' }
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.branch.name, 'فرع تعز الجديد');
  assert.equal(renamed.body.branch.hoursText, 'يومياً 9 ص – 10 م');

  const demotedDefault = await handler({
    method: 'PATCH', path: `/api/v1/admin/branches/${branchId}`, headers: ownerHeaders,
    body: { isDefault: false }
  });
  assert.equal(demotedDefault.status, 200);

  const promoted = await handler({
    method: 'PATCH', path: `/api/v1/admin/branches/${newId}`, headers: ownerHeaders,
    body: { isDefault: true }
  });
  assert.equal(promoted.status, 200);
  const defaults = db.prepare('SELECT COUNT(*) AS n FROM branches WHERE is_default = 1').get();
  assert.equal(defaults.n, 1, 'exactly one default branch must remain');

  const deactivateDefault = await handler({
    method: 'PATCH', path: `/api/v1/admin/branches/${newId}`, headers: ownerHeaders,
    body: { isActive: false }
  });
  assert.equal(deactivateDefault.status, 409);
  assert.equal(deactivateDefault.body.error, 'DEFAULT_BRANCH_REQUIRED');

  const audit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action='branch.updated'`).get();
  assert.ok(audit.n >= 2);
});

test('branch settings endpoints deny callers without branches.manage', async t => {
  const { handler, ownerHeaders, managerHeaders } = setup(t);
  const read = await handler({ method: 'GET', path: '/api/v1/admin/branches', headers: managerHeaders });
  assert.equal(read.status, 403);
  const write = await handler({
    method: 'POST', path: '/api/v1/admin/branches', headers: managerHeaders,
    body: { code: 'NOPE', name: 'محاولة' }
  });
  assert.equal(write.status, 403);
  const ownerOk = await handler({ method: 'GET', path: '/api/v1/admin/branches', headers: ownerHeaders });
  assert.equal(ownerOk.status, 200);
});
