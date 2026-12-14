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
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-reports-'));
  const dbPath = join(dir, 'reports.sqlite');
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

test('reports require reports.read and run every tab with a validated range', async t => {
  const { handler, ownerHeaders, managerHeaders, courierHeaders } = setup(t);
  const denied = await handler({ method: 'GET', path: '/api/v1/admin/reports', headers: courierHeaders });
  assert.equal(denied.status, 403);

  const managerRead = await handler({
    method: 'GET', path: '/api/v1/admin/reports', query: { tab: 'sales' }, headers: managerHeaders
  });
  assert.equal(managerRead.status, 200);

  for (const tab of ['sales', 'purchasing', 'inventory', 'activity']) {
    const response = await handler({
      method: 'GET', path: '/api/v1/admin/reports', query: { tab }, headers: ownerHeaders
    });
    assert.equal(response.status, 200, `tab ${tab} must run`);
    assert.equal(response.body.report.tab, tab);
    assert.ok(response.body.report.range);
  }

  const unknown = await handler({
    method: 'GET', path: '/api/v1/admin/reports', query: { tab: 'finance' }, headers: ownerHeaders
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'UNKNOWN_TAB');

  const future = await handler({
    method: 'GET', path: '/api/v1/admin/reports',
    query: { tab: 'sales', from: '2027-01-01', to: '2027-01-31' }, headers: ownerHeaders
  });
  assert.equal(future.status, 400);
  assert.equal(future.body.error, 'INVALID_RANGE');

  const inverted = await handler({
    method: 'GET', path: '/api/v1/admin/reports',
    query: { tab: 'sales', from: '2026-06-10', to: '2026-06-01' }, headers: ownerHeaders
  });
  assert.equal(inverted.status, 400);
});

test('reports return structured rows and a UTF-8 BOM CSV export', async t => {
  const { handler, ownerHeaders } = setup(t);
  const sales = await handler({
    method: 'GET', path: '/api/v1/admin/reports', query: { tab: 'sales' }, headers: ownerHeaders
  });
  assert.equal(sales.status, 200);
  const report = sales.body.report;
  assert.equal(typeof report.orders.count, 'number');
  assert.equal(typeof report.orders.valueMinor, 'string');
  assert.ok(Array.isArray(report.sales));
  assert.equal(typeof report.postedTotalMinor, 'string');

  const csv = await handler({
    method: 'GET', path: '/api/v1/admin/reports',
    query: { tab: 'sales', format: 'csv' }, headers: ownerHeaders
  });
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.match(csv.headers['content-disposition'], /report-sales\.csv/);
  const text = Buffer.isBuffer(csv.body) ? csv.body.toString('utf8') : String(csv.body);
  assert.equal(text.charCodeAt(0), 0xFEFF, 'CSV must start with the UTF-8 BOM');
  assert.ok(text.includes('القسم') || text.includes('التاريخ') || text.length > 10);
});

test('inventory report thresholds follow the settings document', async t => {
  const { handler, ownerHeaders } = setup(t);
  await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { lowStockThreshold: 4, expiryAlertDays: 30 }
  });
  const inventory = await handler({
    method: 'GET', path: '/api/v1/admin/reports', query: { tab: 'inventory' }, headers: ownerHeaders
  });
  assert.equal(inventory.status, 200);
  assert.equal(inventory.body.report.thresholds.lowStockThreshold, 4);
  assert.equal(inventory.body.report.thresholds.expiryAlertDays, 30);
  assert.ok(Array.isArray(inventory.body.report.lowStock));
  assert.ok(Array.isArray(inventory.body.report.nearExpiry));
});

test('workspace reports reject a changed branch, impossible dates and non-base amounts',async t=>{
  const {handler,ownerHeaders:headers,branchId,db}=setup(t);
  const read=query=>handler({method:'GET',headers,path:'/api/v1/admin/reports',query:{tab:'sales',workspace:'1',...query}});
  assert.equal((await read({expectedBranchId:'other'})).status,409);
  assert.equal((await read({from:'2026-02-30'})).status,400);
  const result=await read({expectedBranchId:branchId});
  assert.deepEqual({...result.body.report.base},{code:'YER',scale:2});
  assert.equal(db.prepare('SELECT CAST(report_quote(9007199254740993,2000,2000) AS TEXT) AS exact, report_quote(3,1,2) AS half').get().exact,'9007199254740993');
  assert.equal(db.prepare('SELECT report_quote(3,1,2) AS half').get().half,2);
  // Isolate the currency guard from sales workflows using a connection-local fixture.
  db.exec("CREATE TEMP TABLE sales(branch_id,currency_code,currency_minor_scale,posted_at,created_at,status,total_minor,discount_minor,tax_minor)");
  const add=db.prepare("INSERT INTO temp.sales VALUES(?,?,2,?,?,'posted',9007199254740993,0,0)");
  add.run(branchId,'YER',now,now);add.run('another','USD',now,now);
  assert.equal((await read({})).body.report.postedTotalMinor,'9007199254740993');
  add.run(branchId,'USD',now,now);
  assert.equal((await read({})).body.error,'MIXED_CURRENCY');
});
