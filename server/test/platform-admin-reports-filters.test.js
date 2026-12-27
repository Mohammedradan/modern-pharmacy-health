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
import { createInventoryHttpHandlers } from '../src/platform/inventory/http-inventory.js';
import { createCatalogProduct } from '../src/platform/catalog/service.js';
import { toCsv } from '../src/platform/services/reports.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';
const day = offset => new Date(Date.parse(now) + offset * 86400000).toISOString().slice(0, 10);

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-report-filters-'));
  const dbPath = join(dir, 'reports-filters.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000201' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());

  const seedUser = (userId, roleCode) => {
    db.prepare('INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)')
      .run(userId, userId, now, now);
    db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
      .run(boot.branchId, userId, now, boot.userId);
    const role = db.prepare('SELECT id FROM roles WHERE code = ?').get(roleCode);
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
      .run(`${userId}-role`, userId, role.id, boot.branchId, now, boot.userId);
    return createSession(db, { userId, now });
  };
  const managerSession = seedUser('branch-manager', 'branch_manager');
  const courierSession = seedUser('branch-courier', 'courier');
  const ownerSession = createSession(db, { userId: boot.userId, now });
  const headersFor = session => ({
    origin, cookie: `__Host-pharmacy_session=${session.token}`, 'x-csrf-token': session.csrfToken
  });
  const ownerHeaders = headersFor(ownerSession);
  const errors = [];
  const handler = createAdminHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now), onError: error => errors.push(error)
  });
  const inventory = createInventoryHttpHandlers(db, { allowedOrigins: [origin], clock: () => new Date(now) });

  // A second branch exists so every option list can be proven branch-scoped.
  db.prepare('INSERT INTO branches(id,code,name,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('branch-b', 'B', 'فرع ب', now, now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run('branch-b', boot.userId, now, boot.userId);
  const addSupplier = (id, branchId, code, name) => db.prepare(
    'INSERT INTO suppliers(id,branch_id,supplier_code,name,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)'
  ).run(id, branchId, code, name, boot.userId, now, now);
  addSupplier('supplier-a', boot.branchId, 'SUP-A', 'مورد الفرع أ');
  addSupplier('supplier-b', 'branch-b', 'SUP-B', 'مورد الفرع ب');
  const addMethod = (id, branchId, code, name) => db.prepare(`INSERT INTO payment_methods
    (id,branch_id,code,name,method_type,requires_cash_shift,requires_external_reference,is_active,created_by,created_at,updated_at)
    VALUES(?,?,?,?,'cash',1,0,1,?,?,?)`).run(id, branchId, code, name, boot.userId, now, now);
  addMethod('method-cash-a', boot.branchId, 'CASH-A', 'صندوق الفرع أ');
  addMethod('method-cash-b', 'branch-b', 'CASH-B', 'صندوق الفرع ب');
  // A non-cash method needs no cash shift, so financial fixtures stay independent
  // of the settlement workflow.
  db.prepare(`INSERT INTO payment_methods
    (id,branch_id,code,name,method_type,requires_cash_shift,requires_external_reference,is_active,created_by,created_at,updated_at)
    VALUES(?,?,?,?,'bank_transfer',0,0,1,?,?,?)`)
    .run('method-bank-a', boot.branchId, 'BANK-A', 'حساب بنكي', boot.userId, now, now);

  const report = (query, headers = ownerHeaders) => handler({
    method: 'GET', path: '/api/v1/admin/reports', headers, query
  });

  return {
    db, ...boot, handler, inventory, report, errors,
    ownerHeaders, managerHeaders: headersFor(managerSession), courierHeaders: headersFor(courierSession)
  };
}

test('filter option lists stay inside the requested branch and never reach a CSV download', async t => {
  const { db, report, ownerHeaders } = setup(t);
  const sales = await report({ tab: 'sales', workspace: '1' }, ownerHeaders);
  assert.equal(sales.status, 200);
  const options = sales.body.report.options;
  assert.deepEqual(options.suppliers.map(row => row.id), ['supplier-a']);
  assert.deepEqual(options.paymentMethods.map(row => row.id), ['method-bank-a', 'method-cash-a']);
  assert.ok(!options.paymentMethods.some(row => row.id === 'method-cash-b'),
    'another branch payment method never leaks');
  assert.ok(options.employees.some(row => row.id === 'branch-manager'));
  assert.ok(options.categories.every(row => typeof row.name === 'string'));
  assert.ok(options.orderStatuses.includes('delivered'));
  assert.equal(sales.body.report.pharmacyName, '');
  assert.deepEqual(sales.body.report.filters, {
    employeeId: null, supplierId: null, categoryId: null, paymentMethodId: null, orderStatus: null, search: null
  });

  // The catalogue is platform-wide by schema (no branch column); suppliers and
  // payment methods are branch-owned and must never leak across branches.
  db.prepare('INSERT INTO categories(id,code,normalized_code,name,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    .run('category-mix', 'MIX', 'mix', 'تصنيف', now, now);
  const again = await report({ tab: 'inventory', workspace: '1' }, ownerHeaders);
  assert.deepEqual(again.body.report.options.categories.map(row => row.id), ['category-mix']);

  const csv = await report({ tab: 'sales', workspace: '1', format: 'csv' });
  assert.equal(csv.status, 200);
  const text = Buffer.isBuffer(csv.body) ? csv.body.toString('utf8') : String(csv.body);
  assert.equal(text.charCodeAt(0), 0xFEFF);
  assert.ok(!text.includes('employees'), 'a CSV download must not pay for the option lists');
  assert.ok(!text.includes('supplier-a'));
});

test('filters narrow the sales read query and reject unknown order states', async t => {
  const { db, report, branchId, userId } = setup(t);
  const addOrder = (id, status, createdBy) => db.prepare(`INSERT INTO orders
    (id,branch_id,order_number,channel,status,delivery_method,currency_code,contact_name,contact_phone,
     created_by,updated_by,submitted_at,created_at,updated_at)
    VALUES(?,?,?,'counter',?,'pickup','YER','عميل','+967700000001',?,?,?,?,?)`)
    .run(id, branchId, id, status, createdBy, createdBy, now, now, now);
  addOrder('order-owner', 'submitted', userId);
  db.prepare('INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)')
    .run('pharmacist-b', 'pharmacist-b', now, now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(branchId, 'pharmacist-b', now, userId);
  addOrder('order-pharmacist', 'delivered', 'pharmacist-b');

  const all = await report({ tab: 'sales', workspace: '1' });
  assert.equal(all.status, 200);
  assert.equal(all.body.report.orders.count, 2);

  const byEmployee = await report({ tab: 'sales', workspace: '1', employeeId: 'pharmacist-b' });
  assert.equal(byEmployee.body.report.orders.count, 1);
  assert.deepEqual(byEmployee.body.report.orders.byStatus, { delivered: 1 });
  assert.equal(byEmployee.body.report.filters.employeeId, 'pharmacist-b');

  const byStatus = await report({ tab: 'sales', workspace: '1', orderStatus: 'submitted' });
  assert.deepEqual(byStatus.body.report.orders.byStatus, { submitted: 1 });

  const unknownStatus = await report({ tab: 'sales', workspace: '1', orderStatus: 'archived' });
  assert.equal(unknownStatus.status, 400);
  assert.equal(unknownStatus.body.error, 'INVALID_FILTER');

  // Backward compatibility: the historical tabs and keys are untouched.
  for (const tab of ['sales', 'purchasing', 'inventory', 'activity']) {
    const response = await report({ tab });
    assert.equal(response.status, 200, tab);
    assert.equal(response.body.report.tab, tab);
    assert.ok(response.body.report.range.from <= response.body.report.range.to);
  }
  const sales = await report({ tab: 'sales' });
  assert.equal(typeof sales.body.report.orders.count, 'number');
  assert.equal(typeof sales.body.report.orders.valueMinor, 'string');
  assert.equal(typeof sales.body.report.postedTotalMinor, 'string');
  assert.ok(Array.isArray(sales.body.report.sales));
  assert.equal((await report({ tab: 'finance' })).status, 400);
});

test('expiry buckets, blocked batches and write-offs come from real batch rows', async t => {
  const { db, inventory, report, branchId, userId, ownerHeaders } = setup(t);
  const product = createCatalogProduct(db, {
    actorUserId: userId, branchId, sku: 'RPT-EXP-1', name: 'صنف الصلاحية', baseUnitId: 'unit-tablet', now
  });
  const location = await inventory({
    method: 'POST', path: '/api/v1/inventory/locations',
    headers: { ...ownerHeaders, 'idempotency-key': 'rpt-location-1' },
    body: { code: 'SALE', name: 'صالة البيع', locationType: 'saleable' }
  });
  assert.equal(location.status, 201, JSON.stringify(location.body));
  const receipt = await inventory({
    method: 'POST', path: '/api/v1/inventory/receipts',
    headers: { ...ownerHeaders, 'idempotency-key': 'rpt-receipt-1' },
    body: { receiptNumber: 'RPT-GR-1', sourceType: 'opening', receivedAt: now }
  });
  assert.equal(receipt.status, 201, JSON.stringify(receipt.body));
  const addLine = (key, batchNumber, expiryDate, quantity) => inventory({
    method: 'POST', path: `/api/v1/inventory/receipts/${receipt.body.receipt.id}/lines`,
    headers: { ...ownerHeaders, 'idempotency-key': key },
    body: {
      productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: quantity,
      batchNumber, expiryDate, locationId: location.body.location.id, unitCostScaled: '1500000'
    }
  });
  assert.equal((await addLine('rpt-line-1', 'LOT-30', day(20), 10)).status, 201);
  assert.equal((await addLine('rpt-line-2', 'LOT-75', day(75), 4)).status, 201);
  assert.equal((await addLine('rpt-line-3', 'LOT-HOLD', day(10), 6)).status, 201);
  const posted = await inventory({
    method: 'POST', path: `/api/v1/inventory/receipts/${receipt.body.receipt.id}/post`,
    headers: { ...ownerHeaders, 'idempotency-key': 'rpt-receipt-post' }, body: {}
  });
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  db.prepare("UPDATE batches SET status='quarantine' WHERE batch_number='LOT-HOLD' AND branch_id=?")
    .run(branchId);

  const inventoryReport = await report({ tab: 'inventory', workspace: '1' });
  assert.equal(inventoryReport.status, 200, JSON.stringify(inventoryReport.body));
  const expiry = inventoryReport.body.report.expiry;
  assert.deepEqual(expiry.buckets.map(bucket => bucket.days), [30, 60, 90]);
  assert.equal(expiry.buckets[0].batchCount, 1, 'the 20-day batch is inside the 30-day window');
  assert.equal(expiry.buckets[0].quantity, 10);
  assert.equal(expiry.buckets[1].batchCount, 0);
  assert.equal(expiry.buckets[2].batchCount, 1, 'the 75-day batch lands in the 90-day window');
  assert.equal(expiry.buckets[2].quantity, 4);
  assert.equal(expiry.blocked.batchCount, 1, 'a quarantined batch is reported separately');
  assert.equal(expiry.blocked.quantity, 6);
  // Historical fields keep their exact shape.
  assert.equal(inventoryReport.body.report.expired.batchCount, 0);
  assert.ok(Array.isArray(inventoryReport.body.report.nearExpiry));
  assert.ok(inventoryReport.body.report.nearExpiry.some(row => row.batchNumber === 'LOT-30'));
  assert.ok(!inventoryReport.body.report.nearExpiry.some(row => row.batchNumber === 'LOT-HOLD'));
  assert.equal(typeof inventoryReport.body.report.writeOff.quantity, 'number');
  assert.equal(inventoryReport.body.report.thresholds.expiryAlertDays, 90);
});

test('financial summary aggregates sales and collections and stays read-only', async t => {
  const { db, report, branchId, userId, courierHeaders, errors } = setup(t);
  db.prepare(`INSERT INTO sales(id,branch_id,sale_number,source_type,currency_code,currency_minor_scale,status,
    subtotal_minor,discount_minor,tax_minor,total_minor,created_by,posted_by,created_at,posted_at,updated_at)
    VALUES(?,?,?,'pos','YER',2,'posted',10000,1000,0,9000,?,?,?,?,?)`)
    .run('sale-1', branchId, 'S-1', userId, userId, now, now, now);
  // Payments can only be posted through the settlement workflow (allocation and FX
  // triggers). Isolate the read query with connection-local fixtures, exactly like
  // the frozen workspace-report test does for `sales`.
  db.exec('CREATE TEMP TABLE payment_methods(id,branch_id,code,name,method_type,is_active)');
  db.exec(`CREATE TEMP TABLE payments(branch_id,payment_method_id,currency_code,currency_minor_scale,
    amount_minor,status,posted_at)`);
  const addMethod = db.prepare('INSERT INTO temp.payment_methods VALUES(?,?,?,?,?,1)');
  addMethod.run('method-bank-a', branchId, 'BANK-A', 'حساب بنكي', 'bank_transfer');
  addMethod.run('method-cash-a', branchId, 'CASH-A', 'صندوق الفرع أ', 'cash');
  addMethod.run('method-cash-b', 'branch-b', 'CASH-B', 'صندوق الفرع ب', 'cash');
  const addPayment = db.prepare(`INSERT INTO temp.payments VALUES(?,?,'YER',2,?,'posted',?)`);
  addPayment.run(branchId, 'method-bank-a', 9000, now);
  addPayment.run(branchId, 'method-cash-a', 1500, now);
  addPayment.run('branch-b', 'method-cash-b', 5000, now);

  const denied = await report({ tab: 'financial', workspace: '1' }, courierHeaders);
  assert.equal(denied.status, 403);
  const result = await report({ tab: 'financial', workspace: '1' });
  assert.equal(result.status, 200,
    JSON.stringify(result.body) + ' ' + (errors[0]?.stack ?? ''));
  const summary = result.body.report;
  assert.equal(summary.revenue.netMinor, '9000');
  assert.equal(summary.revenue.grossMinor, '10000');
  assert.equal(summary.revenue.discountMinor, '1000');
  assert.equal(summary.collections.totalMinor, '10500', 'only this branch collections are summed');
  assert.deepEqual(summary.collections.byMethod.map(row => row.methodId).sort(),
    ['method-bank-a', 'method-cash-a']);
  assert.equal(summary.collections.byMethod.find(row => row.methodId === 'method-bank-a').methodType, 'تحويل بنكي');
  assert.equal(summary.cash.receiptMinor, '0');
  assert.equal(summary.payables.invoiceMinor, '0');
  assert.deepEqual(summary.options.paymentMethods.map(row => row.id), ['method-bank-a', 'method-cash-a']);

  const filtered = await report({ tab: 'financial', workspace: '1', paymentMethodId: 'method-bank-a' });
  assert.equal(filtered.body.report.collections.totalMinor, '9000');
  assert.deepEqual(filtered.body.report.collections.byMethod.map(row => row.methodId), ['method-bank-a']);

  // Nothing was written by the report itself.
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM journal_entries').get().n, 0);
});

test('CSV keeps the header first and escapes formulas without breaking negative balances', () => {
  const csv = toCsv([
    { الاسم: '=SUM(A1:A2)', الرصيد: '-1500.25', ملاحظة: '+cmd', بريد: '@user', نص: 'a,b "c"' },
    { الاسم: '-normal', الرصيد: '-12', ملاحظة: 'x', بريد: 'b', نص: '\ttab' }
  ]);
  assert.equal(csv.charCodeAt(0), 0xFEFF, 'the file starts with the UTF-8 BOM');
  const lines = csv.slice(1).split('\r\n');
  assert.deepEqual(lines[0].split(','), ['الاسم', 'الرصيد', 'ملاحظة', 'بريد', 'نص'],
    'the first line is the header row, never a title or comment');
  assert.ok(lines[1].startsWith(`"'=SUM(A1:A2)"`), 'a formula cell is neutralised');
  assert.ok(lines[1].includes(`-1500.25`), 'a pure negative number stays a number');
  assert.ok(!lines[1].includes(`'-1500`), 'a numeric balance is not turned into text');
  assert.ok(lines[1].includes(`'+cmd`));
  assert.ok(lines[1].includes(`'@user`));
  assert.ok(lines[1].includes(`"a,b ""c"""`), 'commas and quotes stay Excel-safe');
  assert.ok(lines[2].includes(`'-normal`));
  assert.ok(lines[2].includes(`-12`) && !lines[2].includes(`'-12`));
  assert.ok(lines[2].includes(`"'\ttab"`), 'leading control whitespace is quoted and guarded');
  assert.equal(toCsv([]), '\uFEFF');
});
