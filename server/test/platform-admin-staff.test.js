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
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-staff-'));
  const dbPath = join(dir, 'staff.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());

  const seedRoleUser = (userId, roleCode) => {
    db.prepare('INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)')
      .run(userId, userId, now, now);
    db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
      .run(boot.branchId, userId, now, boot.userId);
    const role = db.prepare('SELECT id FROM roles WHERE code = ?').get(roleCode);
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
      .run(`${userId}-role`, userId, role.id, boot.branchId, now, boot.userId);
    return createSession(db, { userId, now });
  };
  const manager = seedRoleUser('branch-manager', 'branch_manager');
  const courier = seedRoleUser('branch-courier', 'courier');

  const headersFor = session => ({
    origin, cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken
  });
  const ownerSession = createSession(db, { userId: boot.userId, now });
  const handler = createAdminHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return {
    db, ...boot, handler,
    ownerHeaders: headersFor(ownerSession),
    managerHeaders: headersFor(manager),
    courierHeaders: headersFor(courier)
  };
}

test('staff list requires users.read and supports the search filter', async t => {
  const { db, handler, ownerHeaders, courierHeaders, managerHeaders, branchId, userId } = setup(t);
  const denied = await handler({ method: 'GET', path: '/api/v1/admin/staff', headers: courierHeaders });
  assert.equal(denied.status, 403);

  const read = await handler({ method: 'GET', path: '/api/v1/admin/staff', headers: ownerHeaders });
  assert.equal(read.status, 200);
  assert.equal(read.body.branchId, branchId);
  assert.ok(read.body.staff.some(member => member.userId === userId));

  const managerRead = await handler({ method: 'GET', path: '/api/v1/admin/staff', headers: managerHeaders });
  assert.equal(managerRead.status, 200);
  assert.ok(managerRead.body.staff.some(member => member.userId === 'branch-manager'));

  const created = await handler({
    method: 'POST', path: '/api/v1/admin/staff', headers: ownerHeaders,
    body: {
      displayName: 'صيدلي منصور', phone: '+967731112233', email: 'mansour@example.test',
      password: 'StrongPassword123', branchId, roleCode: 'pharmacist'
    }
  });
  assert.equal(created.status, 201);

  const searched = await handler({
    method: 'GET', path: '/api/v1/admin/staff',
    query: { search: 'منصور' }, headers: ownerHeaders
  });
  assert.equal(searched.status, 200);
  assert.equal(searched.body.staff.length, 1);
  assert.equal(searched.body.staff[0].displayName, 'صيدلي منصور');
  assert.deepEqual(searched.body.staff[0].roleCodes, ['pharmacist']);
  assert.equal(searched.body.staff[0].accountActive, true);
  assert.equal(searched.body.staff[0].memberActive, true);
});

test('staff create is audited, rejects duplicates and grants only the requested role', async t => {
  const { db, handler, ownerHeaders, branchId } = setup(t);
  const created = await handler({
    method: 'POST', path: '/api/v1/admin/staff', headers: ownerHeaders,
    body: {
      displayName: 'محاسب رامي', phone: '00202020', email: 'rami@example.test',
      password: 'AnotherPass1234', branchId, roleCode: 'cashier'
    }
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.staff.roleCode, 'cashier');
  assert.equal(created.body.staff.displayName, 'محاسب رامي');

  const duplicate = await handler({
    method: 'POST', path: '/api/v1/admin/staff', headers: ownerHeaders,
    body: { displayName: 'مكرر', phone: '00202020', password: 'AnotherPass1234', branchId }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, 'CONTACT_TAKEN');

  const audit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action='staff.created'`).get();
  assert.equal(audit.n, 1);
  const passwordAudit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE after_json LIKE '%AnotherPass1234%'`).get();
  assert.equal(passwordAudit.n, 0, 'passwords must never reach the audit log');

  const credentials = db.prepare('SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?')
    .get(created.body.staff.userId);
  assert.equal(credentials.n, 1);
  const memberRole = db.prepare(`
    SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`)
    .get(created.body.staff.userId);
  assert.equal(memberRole.code, 'cashier');
});

test('staff update and password reset enforce permissions and revoke sessions', async t => {
  const { db, handler, ownerHeaders, courierHeaders, branchId } = setup(t);
  const created = await handler({
    method: 'POST', path: '/api/v1/admin/staff', headers: ownerHeaders,
    body: {
      displayName: 'موظف تجريبي', phone: '777999888', password: 'FirstPassword123',
      branchId, roleCode: 'courier'
    }
  });
  const userId = created.body.staff.userId;
  createSession(db, { userId, now });

  const updated = await handler({
    method: 'PATCH', path: `/api/v1/admin/staff/${userId}`, headers: ownerHeaders,
    body: { displayName: 'موظف محدث' }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.result.displayName, 'موظف محدث');

  const forbidden = await handler({
    method: 'PATCH', path: `/api/v1/admin/staff/${userId}`, headers: courierHeaders,
    body: { displayName: 'محاولة' }
  });
  assert.equal(forbidden.status, 403);

  const before = db.prepare('SELECT password_hash FROM credentials WHERE user_id=?').get(userId).password_hash;
  const reset = await handler({
    method: 'POST', path: `/api/v1/admin/staff/${userId}/password`, headers: ownerHeaders,
    body: { password: 'FreshPassword456' }
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.result.credentialUpdated, true);
  assert.ok(reset.body.result.revokedSessions >= 1, 'the active session must be revoked');
  const after = db.prepare('SELECT password_hash FROM credentials WHERE user_id=?').get(userId).password_hash;
  assert.notEqual(after, before);
  const sessions = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=? AND revoked_at IS NULL').get(userId);
  assert.equal(sessions.n, 0, 'password reset must revoke active sessions');
  const audit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action='staff.password_reset'`).get();
  assert.equal(audit.n, 1);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE after_json LIKE '%FreshPassword456%'`).get().n, 0
  );
});

test('roles matrix read/write requires roles.manage for writes and protects the owner role', async t => {
  const { db, handler, ownerHeaders, managerHeaders } = setup(t);

  const denied = await handler({
    method: 'PATCH', path: '/api/v1/admin/roles-matrix/courier', headers: managerHeaders,
    body: { permissionCodes: ['fulfillment.deliver.assigned'] }
  });
  assert.equal(denied.status, 403);

  const protectedOwner = await handler({
    method: 'PATCH', path: '/api/v1/admin/roles-matrix/owner', headers: ownerHeaders,
    body: { permissionCodes: ['orders.read'] }
  });
  assert.equal(protectedOwner.status, 409);
  assert.equal(protectedOwner.body.error, 'OWNER_ROLE_PROTECTED');

  const read = await handler({ method: 'GET', path: '/api/v1/admin/roles-matrix', headers: ownerHeaders });
  assert.equal(read.status, 200);
  assert.ok(read.body.roles.some(role => role.code === 'cashier'));
  assert.ok(read.body.permissions.some(permission => permission.code === 'reports.read'));
  assert.equal(read.body.canManage, true);
  assert.ok(Array.isArray(read.body.grants.courier));

  const patched = await handler({
    method: 'PATCH', path: '/api/v1/admin/roles-matrix/courier', headers: ownerHeaders,
    body: { permissionCodes: ['fulfillment.deliver.assigned', 'reports.read'] }
  });
  assert.equal(patched.status, 200);
  assert.deepEqual([...patched.body.result.permissionCodes].sort(),
    ['fulfillment.deliver.assigned', 'reports.read']);

  const stored = db.prepare(`
    SELECT p.code FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
    JOIN roles r ON r.id = rp.role_id
    WHERE r.code='courier' ORDER BY p.code`).all().map(row => row.code);
  assert.deepEqual(stored, ['fulfillment.deliver.assigned', 'reports.read']);

  const audit = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action='role.permissions.updated'`).get();
  assert.equal(audit.n, 1);
  const after = JSON.parse(db.prepare(`SELECT after_json FROM audit_logs WHERE action='role.permissions.updated'`).get().after_json);
  assert.deepEqual([...after.permissionCodes].sort(), ['fulfillment.deliver.assigned', 'reports.read']);
});

test('branch managers may read the matrix but never write it', async t => {
  const { handler, managerHeaders, ownerHeaders } = setup(t);
  const read = await handler({ method: 'GET', path: '/api/v1/admin/roles-matrix', headers: managerHeaders });
  assert.equal(read.status, 200);
  assert.equal(read.body.canManage, false);
  const ok = await handler({ method: 'GET', path: '/api/v1/admin/roles-matrix', headers: ownerHeaders });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.canManage, true);
});

test('staff workspace limits membership destinations to manageable branches and separates global actions', async t => {
  const {db, handler, managerHeaders, ownerHeaders, branchId, userId} = setup(t);
  db.prepare('INSERT INTO branches(id,code,name,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('other','OTHER','Other branch',now,now);
  for (const id of [userId,'branch-manager']) {
    db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)').run('other',id,now);
  }
  const read = async headers => (await handler({method:'GET',path:'/api/v1/admin/staff',headers,query:{workspace:'1'}})).body;
  const manager = await read(managerHeaders);
  assert.equal(manager.branchId,branchId);
  assert.deepEqual(manager.access,{actor:'branch-manager',manage:true,assign:true,accounts:false,matrix:true,destinations:[]});
  const owner = await read(ownerHeaders);
  assert.equal(owner.access.accounts,true);
  assert.deepEqual(owner.access.destinations,[{id:'other',name:'Other branch'}]);
});

test('matrix rejects obsolete permission snapshots without overwriting or auditing twice', async t => {
  const {db,handler,ownerHeaders:headers} = setup(t);
  const path='/api/v1/admin/roles-matrix';
  const read=async()=> (await handler({method:'GET',path,headers})).body.grants.courier;
  const expectedPermissionCodes=await read();
  assert.ok(expectedPermissionCodes.length);
  const save=permissionCodes=>handler({method:'PATCH',path:path+'/courier',headers,body:{permissionCodes,expectedPermissionCodes}});
  assert.equal((await save([])).status,200);
  const stale=await save(expectedPermissionCodes);
  assert.equal(stale.status,409);
  assert.equal(stale.body.error,'ROLE_CHANGED');
  assert.deepEqual(await read(),[]);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action='role.permissions.updated'").get().n,1);
});
