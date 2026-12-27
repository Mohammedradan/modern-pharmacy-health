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
import { createCatalogProduct, createCatalogCategory, addProductUnitVersion, setBranchProductPrice } from '../src/platform/catalog/service.js';
import { createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt } from '../src/platform/inventory/service.js';
import { createSale, postSale } from '../src/platform/sales/service.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t, { seed = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-dashboard-'));
  const dbPath = join(dir, 'dashboard.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000301' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const { userId, branchId } = boot;

  const seedUser = (id, roleCode) => {
    db.prepare('INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)').run(id, id, now, now);
    db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)').run(branchId, id, now, userId);
    const role = db.prepare('SELECT id FROM roles WHERE code = ?').get(roleCode);
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)').run(`${id}-role`, id, role.id, branchId, now, userId);
    return createSession(db, { userId: id, now });
  };
  const headersFor = (session) => ({ origin, cookie: `__Host-pharmacy_session=${session.token}`, 'x-csrf-token': session.csrfToken });
  const ownerHeaders = headersFor(createSession(db, { userId, now }));
  const courierHeaders = headersFor(seedUser('dash-courier', 'courier'));
  const handler = createAdminHttpHandlers(db, { allowedOrigins: [origin], clock: () => new Date(now) });

  const seeded = { categoryA: null, categoryB: null, productA: null, productB: null, productC: null };
  if (seed) {
    const categoryA = createCatalogCategory(db, { actorUserId: userId, branchId, code: 'PAIN', name: 'مسكنات', now });
    const categoryB = createCatalogCategory(db, { actorUserId: userId, branchId, code: 'ANTIB', name: 'مضادات حيوية', now });
    const makeProduct = (sku, name, categoryId) => {
      const created = createCatalogProduct(db, { actorUserId: userId, branchId, sku, name, categoryId, baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required', now });
      const unit = addProductUnitVersion(db, { actorUserId: userId, branchId, productId: created.id, unitId: 'unit-strip', numerator: 10, denominator: 1, effectiveAt: now, now });
      return { ...created, stripUnitId: unit.id };
    };
    const productA = makeProduct('DASH-A-001', 'باراسيتامول ٥٠٠', categoryA.id);
    const productB = makeProduct('DASH-B-001', 'أموكسيسيلين ٢٥٠', categoryB.id);
    const productC = makeProduct('DASH-C-001', 'فيتامين سي', categoryA.id);
    Object.assign(seeded, { categoryA, categoryB, productA, productB, productC });

    const loc = createStockLocation(db, { actorUserId: userId, branchId, code: 'MAIN', name: 'الرئيسي', locationType: 'saleable', idempotencyKey: 'dash-loc', now });
    const receive = (key, product, qty, expiry, batch) => {
      const receipt = createGoodsReceipt(db, { actorUserId: userId, branchId, receiptNumber: `GR-${key}`, sourceType: 'opening', receivedAt: now, idempotencyKey: `dash-rec-${key}`, now });
      addGoodsReceiptLine(db, { actorUserId: userId, branchId, receiptId: receipt.id, productId: product.id, productUnitId: product.stripUnitId, quantityNumerator: qty, quantityDenominator: 1, batchNumber: batch, expiryDate: expiry, locationId: loc.id, unitCostScaled: '2500000', idempotencyKey: `dash-line-${key}`, now });
      postGoodsReceipt(db, { actorUserId: userId, branchId, receiptId: receipt.id, idempotencyKey: `dash-post-${key}`, now });
    };
    receive('A', productA, 10, '2027-01-01', 'LOT-A'); // 100 tablets, long expiry
    receive('B', productB, 5, '2026-07-15', 'LOT-B'); // 50 tablets, near expiry (44 days)
    receive('C', productC, 1, '2027-01-01', 'LOT-C'); // 10 tablets, at the reorder threshold

    setBranchProductPrice(db, { actorUserId: userId, branchId, productId: productA.id, productUnitId: productA.baseProductUnitId, currencyCode: 'YER', amountMinor: '500', effectiveAt: now, idempotencyKey: 'dash-price-a', now });
    const sale = createSale(db, { actorUserId: userId, branchId, currencyCode: 'YER', lines: [{ productId: productA.id, productUnitId: productA.baseProductUnitId, quantityNumerator: 30 }], idempotencyKey: 'dash-sale-1', now });
    postSale(db, { actorUserId: userId, branchId, saleId: sale.id, idempotencyKey: 'dash-sale-post-1', now });
  }
  return { db, ...boot, ...seeded, handler, ownerHeaders, courierHeaders };
}

const get = (f, path, query, headers) => f.handler({ method: 'GET', path, query, headers: headers ?? f.ownerHeaders });

test('reports dashboard endpoint returns KPI cards and chart series from real postings', async (t) => {
  const f = setup(t);
  const denied = await get(f, '/api/v1/admin/reports-dashboard', { workspace: '1' }, f.courierHeaders);
  assert.equal(denied.status, 403);

  const res = await get(f, '/api/v1/admin/reports-dashboard', { workspace: '1', from: '2026-05-25', to: '2026-06-01', branchId: f.branchId, expectedBranchId: f.branchId });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const d = res.body.dashboard;
  assert.equal(d.tab, 'dashboard');
  assert.equal(d.branchId, f.branchId);
  assert.equal(d.kpis.salesCount, 1);
  assert.notEqual(d.kpis.totalSalesMinor, '0');
  assert.ok(Number(d.kpis.netProfitMinor) > 0, `profit must be positive, got ${d.kpis.netProfitMinor}`);
  assert.notEqual(d.kpis.inventoryValueMinor, '0');
  assert.ok(d.kpis.nearExpiryBatchCount >= 1, 'batch B expires within the alert window');
  assert.ok(d.kpis.nearExpiryCount >= 1);
  assert.equal(d.kpis.lowStockCount, 1, 'only product C sits at the reorder threshold');

  assert.equal(d.salesTrend.length, 1);
  assert.equal(d.salesTrend[0].day, '2026-06-01');
  assert.equal(d.salesTrend[0].count, 1);
  assert.equal(d.topProducts[0].sku, 'DASH-A-001');
  assert.ok(d.leastMoving.some((row) => row.sku === 'DASH-B-001'), 'unsold product B is stagnant');
  assert.ok(!d.leastMoving.some((row) => row.sku === 'DASH-A-001'), 'sold product A is not stagnant');
  assert.equal(d.salesByCategory[0].category, 'مسكنات');

  const stale = await get(f, '/api/v1/admin/reports-dashboard', { workspace: '1', from: '2026-05-25', to: '2026-06-01', expectedBranchId: 'other-branch' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'BRANCH_CHANGED');
});

test('reports dashboard renders explicit empty states for a branch without postings', async (t) => {
  const f = setup(t, { seed: false });
  const res = await get(f, '/api/v1/admin/reports-dashboard', { workspace: '1', from: '2026-05-25', to: '2026-06-01' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const d = res.body.dashboard;
  assert.equal(d.kpis.salesCount, 0);
  assert.equal(d.kpis.totalSalesMinor, '0');
  assert.equal(d.kpis.netProfitMinor, '0');
  assert.equal(d.kpis.inventoryValueMinor, '0');
  assert.equal(d.kpis.nearExpiryCount, 0);
  assert.deepEqual(d.salesTrend, []);
  assert.deepEqual(d.topProducts, []);
  assert.deepEqual(d.salesByCategory, []);
});

test('activity report carries directional movements narrowed by search and category', async (t) => {
  const f = setup(t);
  const all = await get(f, '/api/v1/admin/reports', { tab: 'activity', workspace: '1', from: '2026-05-25', to: '2026-06-01' });
  assert.equal(all.status, 200, JSON.stringify(all.body).slice(0, 400));
  const movements = all.body.report.movements;
  assert.ok(Array.isArray(movements) && movements.length >= 4, 'receipts plus the sale issue');
  assert.ok(movements.some((m) => m.direction === 'in' && m.sku === 'DASH-A-001'));
  assert.ok(movements.some((m) => m.direction === 'out' && m.sku === 'DASH-A-001'));
  assert.ok(movements.every((m) => ['in', 'out', 'adjustment'].includes(m.direction)));
  assert.ok(movements.every((m) => typeof m.quantity === 'string'));

  const bySearch = await get(f, '/api/v1/admin/reports', { tab: 'activity', workspace: '1', from: '2026-05-25', to: '2026-06-01', search: 'DASH-B-001' });
  assert.equal(bySearch.status, 200);
  assert.ok(bySearch.body.report.movements.length >= 1);
  assert.ok(bySearch.body.report.movements.every((m) => m.sku === 'DASH-B-001'));
  assert.equal(bySearch.body.report.filters.search, 'DASH-B-001');

  const byCategory = await get(f, '/api/v1/admin/reports', { tab: 'activity', workspace: '1', from: '2026-05-25', to: '2026-06-01', categoryId: f.categoryB.id });
  assert.equal(byCategory.status, 200);
  assert.ok(byCategory.body.report.movements.length >= 1);
  assert.ok(byCategory.body.report.movements.every((m) => m.category === 'مضادات حيوية'));

  const tooLong = await get(f, '/api/v1/admin/reports', { tab: 'activity', workspace: '1', search: 'x'.repeat(121) });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.body.error, 'INVALID_FILTER');
});
