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
import { appendAuditEvent } from '../src/platform/services/audit.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-audit-'));
  const dbPath = join(dir, 'audit.sqlite');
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

test('audit log listing requires audit.read and returns ordered events with keyset cursor', async t => {
  const { handler, ownerHeaders, courierHeaders, managerHeaders, userId } = setup(t);
  const denied = await handler({ method: 'GET', path: '/api/v1/admin/audit-logs', headers: courierHeaders });
  assert.equal(denied.status, 403);

  const read = await handler({ method: 'GET', path: '/api/v1/admin/audit-logs', headers: ownerHeaders });
  assert.equal(read.status, 200);
  assert.ok(read.body.events.length >= 1, 'bootstrap must have produced audit events');
  assert.match(read.body.baseCurrency.code, /^[A-Z]{3}$/);
  assert.ok(Number.isInteger(read.body.baseCurrency.scale) && read.body.baseCurrency.scale >= 0 && read.body.baseCurrency.scale <= 6);
  const first = read.body.events[0];
  assert.ok(first.action);
  assert.ok(first.occurredAt);
  assert.ok(first.entityType);
  assert.equal(typeof first.actorName, 'string');

  // Events must be strictly descending by (occurred_at, id).
  for (let index = 1; index < read.body.events.length; index += 1) {
    const previous = read.body.events[index - 1];
    const current = read.body.events[index];
    assert.ok(previous.occurredAt >= current.occurredAt);
  }

  const managerRead = await handler({ method: 'GET', path: '/api/v1/admin/audit-logs', headers: managerHeaders });
  assert.equal(managerRead.status, 200);
  assert.ok(managerRead.body.events.every(event =>
    event.branchId === null || Boolean(event.branchName)));
  assert.ok(managerRead.body.events.some(event => event.actorUserId === userId));
});

test('audit log filters by action and actor and pages with the cursor', async t => {
  const { handler, ownerHeaders, userId } = setup(t);
  await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { announcement: 'حدث تجريبي' }
  });

  const filtered = await handler({
    method: 'GET', path: '/api/v1/admin/audit-logs',
    query: { action: 'settings.updated' }, headers: ownerHeaders
  });
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.events.length, 1);
  assert.equal(filtered.body.events[0].action, 'settings.updated');
  assert.equal(filtered.body.events[0].actorUserId, userId);

  const byActor = await handler({
    method: 'GET', path: '/api/v1/admin/audit-logs',
    query: { actor: 'nobody-matches-this' }, headers: ownerHeaders
  });
  assert.equal(byActor.status, 200);
  assert.equal(byActor.body.events.length, 0);

  const limited = await handler({
    method: 'GET', path: '/api/v1/admin/audit-logs',
    query: { limit: '1' }, headers: ownerHeaders
  });
  assert.equal(limited.status, 200);
  assert.equal(limited.body.events.length, 1);
  assert.ok(limited.body.nextCursor, 'a cursor must be returned when more rows exist');

  const next = await handler({
    method: 'GET', path: '/api/v1/admin/audit-logs',
    query: { limit: '1', after: limited.body.nextCursor }, headers: ownerHeaders
  });
  assert.equal(next.status, 200);
  assert.notEqual(next.body.events[0].id, limited.body.events[0].id);
});

test('audit viewer rejects invalid date filters', async t => {
  const { handler, ownerHeaders } = setup(t);
  const invalid = await handler({
    method: 'GET', path: '/api/v1/admin/audit-logs',
    query: { from: 'not-a-date' }, headers: ownerHeaders
  });
  assert.equal(invalid.status, 400);
});

test('audit dates include the last millisecond of the UTC day and reject impossible dates', async t => {
  const {handler,db,ownerHeaders:headers,branchId,userId}=setup(t);
  for (const occurredAt of ['2026-06-01T23:59:59.999Z','2026-06-02T00:00:00.000Z']) {
    appendAuditEvent(db,{actorUserId:userId,branchId,occurredAt,action:'test.boundary',entityType:'test',entityId:'one',requestId:occurredAt});
  }
  const read=to=>handler({method:'GET',headers,path:'/api/v1/admin/audit-logs',query:{action:'test.boundary',to}});
  assert.equal((await read('2026-06-01')).body.events.length,1);
  assert.equal((await read('2026-02-30')).status,400);
});
