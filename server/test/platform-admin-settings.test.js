import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { createSession } from '../src/platform/authentication.js';
import { createAdminHttpHandlers } from '../src/platform/http-admin.js';
import { createStorefrontHttpHandlers } from '../src/platform/http-storefront.js';
import { readStoreSettings, updateStoreSettings, DEFAULT_STORE_SETTINGS } from '../src/platform/settings.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-settings-'));
  const dbPath = join(dir, 'settings.sqlite');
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
  const storefrontHandler = createStorefrontHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return {
    db, ...boot, handler, storefrontHandler,
    ownerHeaders: headersFor(ownerSession),
    managerHeaders: headersFor(manager),
    courierHeaders: headersFor(courier)
  };
}

test('settings API returns the stored document with active currencies and requires settings.manage', async t => {
  const { handler, ownerHeaders, courierHeaders, managerHeaders } = setup(t);

  const denied = await handler({ method: 'GET', path: '/api/v1/settings', headers: courierHeaders });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'FORBIDDEN');

  const read = await handler({ method: 'GET', path: '/api/v1/settings', headers: ownerHeaders });
  assert.equal(read.status, 200);
  assert.equal(read.body.settings.ordersEnabled, DEFAULT_STORE_SETTINGS.ordersEnabled);
  assert.equal(read.body.settings.lowStockThreshold, 10);
  assert.ok(read.body.currencies.some(currency => currency.code === 'YER'));

  // Branch managers hold settings.manage inside their branch scope.
  const managerRead = await handler({ method: 'GET', path: '/api/v1/settings', headers: managerHeaders });
  assert.equal(managerRead.status, 200);
});

test('settings PATCH validates input, persists to app_settings and appends an audit event', async t => {
  const { db, handler, ownerHeaders, courierHeaders } = setup(t);

  const invalid = await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { taxRateBp: -5 }
  });
  assert.equal(invalid.status, 400);

  const unknown = await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { notASetting: true }
  });
  assert.equal(unknown.status, 400);

  const forbidden = await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: courierHeaders,
    body: { ordersEnabled: false }
  });
  assert.equal(forbidden.status, 403);

  const updated = await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: {
      ordersEnabled: false, maintenanceMode: true, announcement: 'إغلاق مؤقت',
      deliveryFeeMinor: 500, minimumOrderMinor: 2000, taxRateBp: 150,
      expiryAlertDays: 45, lowStockThreshold: 7, pharmacyName: 'الصيدلية الحديثة'
    }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.settings.ordersEnabled, false);
  assert.equal(updated.body.settings.deliveryFeeMinor, 500);

  const stored = readStoreSettings(db);
  assert.equal(stored.ordersEnabled, false);
  assert.equal(stored.announcement, 'إغلاق مؤقت');
  assert.equal(stored.lowStockThreshold, 7);

  const audit = db.prepare(`SELECT before_json, after_json FROM audit_logs
    WHERE action='settings.updated' ORDER BY occurred_at DESC LIMIT 1`).get();
  assert.ok(audit, 'settings update must be audited');
  assert.equal(JSON.parse(audit.after_json).ordersEnabled, false);

  // A later partial patch keeps unrelated fields.
  const partial = await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { lowStockThreshold: 12 }
  });
  assert.equal(partial.status, 200);
  assert.equal(partial.body.settings.maintenanceMode, true);
  assert.equal(partial.body.settings.lowStockThreshold, 12);
});

test('settings service refuses unknown currencies and non-boolean toggles', t => {
  const { db, userId } = setup(t);
  assert.throws(() => updateStoreSettings(db, {
    actorUserId: userId, patch: { ordersEnabled: 'yes' }, requestId: 'settings-1', now
  }), TypeError);
  assert.throws(() => updateStoreSettings(db, {
    actorUserId: userId, patch: { bogus: 1 }, requestId: 'settings-2', now
  }), TypeError);
  assert.throws(() => updateStoreSettings(db, {
    actorUserId: userId, patch: { currencyCode: 'NOPE' }, requestId: 'settings-3', now
  }), /العملة المحددة|CURRENCY_UNAVAILABLE/i);
});

test('public storefront settings expose checkout controls without staff-only fields', async t => {
  const { handler, storefrontHandler, ownerHeaders } = setup(t);
  await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { ordersEnabled: false, announcement: 'إعلان للعملاء', deliveryFeeMinor: 700 }
  });
  const response = await storefrontHandler({
    method: 'GET', path: '/api/v1/storefront/public-settings', headers: {}
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.settings.ordersEnabled, false);
  assert.equal(response.body.settings.announcement, 'إعلان للعملاء');
  assert.equal(response.body.settings.deliveryFeeMinor, 700);
  const serialized = JSON.stringify(response.body);
  assert.equal(serialized.includes('lowStockThreshold'), false);
  assert.equal(serialized.includes('expiryAlertDays'), false);
});

test('dashboard alert thresholds follow the settings document', async t => {
  const { db, handler, ownerHeaders } = setup(t);
  await handler({
    method: 'PATCH', path: '/api/v1/settings', headers: ownerHeaders,
    body: { lowStockThreshold: 3, expiryAlertDays: 21 }
  });
  const settings = readStoreSettings(db);
  assert.equal(settings.lowStockThreshold, 3);
  assert.equal(settings.expiryAlertDays, 21);
});
