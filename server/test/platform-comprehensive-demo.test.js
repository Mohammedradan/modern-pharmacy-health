import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { authenticatePassword, verifyPassword } from '../src/platform/auth/authentication.js';
import { inspectDemo } from '../inspect-demo.mjs';
import { reconcileAccounting } from '../src/platform/accounting/service.js';
import { readDashboard } from '../src/platform/services/dashboard.js';
import { runReport } from '../src/platform/services/reports.js';
import { listUserBranches, resolveBranchContext } from '../src/platform/services/branches.js';
import { getCustomerTreatmentRequest } from '../src/platform/treatment-requests/service.js';

const seed = fileURLToPath(new URL('../seed-demo.mjs', import.meta.url));
const reset = fileURLToPath(new URL('../reset-demo.mjs', import.meta.url));
const summary = fileURLToPath(new URL('../summary-demo.mjs', import.meta.url));
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pharmacy-comprehensive-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'demo.sqlite'), privateDir = join(dir, 'private');
  const password = randomBytes(24).toString('base64url');
  const env = { ...process.env, NODE_ENV: 'test', PHARMACY_V1_DB: dbPath,
    PHARMACY_PRIVATE_FILES_DIR: privateDir, PHARMACY_DEMO_PASSWORD: password, PHARMACY_DEMO_ROOT: dir };
  const run = (script, options = {}) => spawnSync(process.execPath,
    script === seed ? [script, '--comprehensive'] : [script], { env: { ...env, ...options }, encoding: 'utf8' });
  return { dir, dbPath, privateDir, password, run };
}

test('comprehensive fixture is repeatable, operationally reconciled and uses protected attachments', async t => {
  const { dbPath, privateDir, password, run } = setup(t);
  const first = run(seed);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!first.stdout.includes(password));
  const before = hash(dbPath);
  const second = run(seed);
  assert.equal(second.status, 0, second.stderr);
  const reportSummary = run(summary);
  assert.equal(reportSummary.status, 0, reportSummary.stderr);
  const counts = JSON.parse(reportSummary.stdout).tables;
  assert.equal(counts.products, '20');
  assert.equal(counts.orders, '11');
  assert.equal(counts.goods_receipts, '5');
  assert.equal(hash(dbPath), before);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  t.after(() => db.close());
  assert.equal(inspectDemo(db).ok, true);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  for (const branch of db.prepare('SELECT id FROM branches').all()) assert.equal(reconcileAccounting(db, { branchId: branch.id }).reconciles, true);
  const count = table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  for (const [table, n] of Object.entries({ branches: 2, users: 9, customers: 3, products: 20, suppliers: 2,
    goods_receipts: 5, orders: 11, invoices: 7, payments: 7, treatment_requests: 4, support_tickets: 4, entity_profiles: 2, entity_offers: 5 })) assert.equal(count(table), n, table);
  assert.equal(db.prepare("SELECT count(*) AS n FROM goods_receipts WHERE status='draft'").get().n, 1);
  const statuses = table => new Set(db.prepare(`SELECT DISTINCT status FROM ${table}`).all().map(row => row.status));
  for (const status of ['submitted', 'under_review', 'preparing', 'ready', 'dispatched', 'delivered', 'delivery_failed']) assert.ok(statuses('orders').has(status), status);
  for (const status of ['published', 'paused', 'pending_review']) assert.ok(statuses('entity_offers').has(status));
  assert.ok(db.prepare("SELECT count(*) AS n FROM products p WHERE (SELECT COALESCE(SUM(on_hand_base),0) FROM inventory_balances WHERE product_id=p.id)=0").get().n >= 1);
  assert.ok(db.prepare('SELECT count(*) AS n FROM (SELECT branch_id,product_id,count(*) AS n FROM batches GROUP BY branch_id,product_id HAVING n>1)').get().n >= 1);
  assert.ok(db.prepare("SELECT count(*) AS n FROM sale_issue_lines l JOIN batches b ON b.id=l.batch_id WHERE b.batch_number='DEMO-FEFO-NEAR'").get().n > 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM treatment_request_messages WHERE sender_role=?').get('patient').n, 4);
  const attachment = db.prepare("SELECT attachment_storage_key AS k,attachment_size_bytes AS size FROM treatment_requests WHERE attachment_storage_key IS NOT NULL").get();
  assert.equal(readFileSync(join(privateDir, 'treatment-requests', attachment.k + '.bin')).length, attachment.size);
  const accounts = db.prepare('SELECT u.id,u.phone,c.password_hash FROM users u JOIN credentials c ON c.user_id=u.id').all();
  assert.equal(accounts.length, 9);
  for (const account of accounts) {
    assert.equal(await verifyPassword(password, account.password_hash), true);
    assert.equal((await authenticatePassword(db, { identifier: account.phone, password })).userId, account.id);
  }
  const owner = accounts.find(account => account.phone === '+967770900001');
  assert.equal(listUserBranches(db, owner.id).length, 2);
  const cashier = accounts.find(account => account.phone === '+967770900005');
  const branch2 = db.prepare("SELECT id FROM branches WHERE code='SABAIN'").get().id;
  assert.throws(() => resolveBranchContext(db, { userId: cashier.id, requestedBranchId: branch2 }), error => error.code === 'BRANCH_FORBIDDEN');
  const firstPatient = accounts.find(account => account.phone === '+967770900004');
  const otherPatient = accounts.find(account => account.phone === '+967770900006');
  const requestId = db.prepare('SELECT id FROM treatment_requests WHERE created_by=? LIMIT 1').get(firstPatient.id).id;
  assert.ok(getCustomerTreatmentRequest(db, { userId: firstPatient.id, requestId }));
  assert.equal(getCustomerTreatmentRequest(db, { userId: otherPatient.id, requestId }), null);
  const dashboard = readDashboard(db, { userId: owner.id, now: new Date().toISOString() });
  assert.ok(dashboard.today.salesCount >= 1);\n  assert.equal(dashboard.today.currencyCode, 'YER');\n  assert.equal(dashboard.today.minorUnitScale, 2);\n  assert.match(dashboard.today.salesTotalMinor, /^\\d+$/);\n  assert.ok(dashboard.recentOrders.every(order => typeof order.totalMinor === 'string' && order.currencyCode === 'YER' && order.minorUnitScale === 2));
  assert.ok(dashboard.inventory.nearExpiry >= 1);
  assert.ok(dashboard.orders.submitted >= 1);
  const report = runReport(db, { actorUserId: owner.id, branchId: dashboard.branchId, tab: 'sales' });
  assert.ok(report.orders.count >= 11);
  assert.ok(report.sales.some(row => row.status === 'posted' && row.count >= 7));
  assert.equal(db.prepare(`WITH moves AS (
    SELECT l.branch_id,l.location_id,l.product_id,l.batch_id,SUM(l.qty) AS qty FROM (
      SELECT m.branch_id,s.to_location_id AS location_id,s.product_id,s.batch_id,s.quantity_base AS qty
      FROM stock_movements m JOIN stock_movement_lines s ON s.movement_id=m.id AND s.branch_id=m.branch_id
      WHERE m.status='posted' AND s.to_location_id IS NOT NULL
      UNION ALL
      SELECT m.branch_id,s.from_location_id,s.product_id,s.batch_id,-s.quantity_base
      FROM stock_movements m JOIN stock_movement_lines s ON s.movement_id=m.id AND s.branch_id=m.branch_id
      WHERE m.status='posted' AND s.from_location_id IS NOT NULL
    ) l GROUP BY l.branch_id,l.location_id,l.product_id,l.batch_id
  ) SELECT count(*) AS n FROM moves m LEFT JOIN inventory_balances b
    ON b.branch_id=m.branch_id AND b.location_id=m.location_id AND b.product_id=m.product_id AND b.batch_id=m.batch_id
    WHERE m.qty<>COALESCE(b.on_hand_base,0)`).get().n, 0);
});

test('new path and production guards reject unsafe targets; reset creates new environment without deletion', t => {
  const { dir, dbPath, run } = setup(t);
  writeFileSync(dbPath, 'do not modify');
  const before = hash(dbPath);
  assert.notEqual(run(seed).status, 0);
  assert.equal(hash(dbPath), before);
  assert.notEqual(run(summary).status, 0);
  assert.notEqual(run(seed, { NODE_ENV: 'production' }).status, 0);
  assert.equal(hash(dbPath), before);
  assert.notEqual(run(reset, { NODE_ENV: 'production' }).status, 0);
  assert.deepEqual(readdirSync(dir), ['demo.sqlite']);
  const first = run(reset);
  assert.equal(first.status, 0, first.stderr);
  const envs = () => readdirSync(dir).filter(name => name.startsWith('demo-'));
  assert.equal(envs().length, 1);
  const old = join(dir, envs()[0], 'demo.sqlite');
  assert.ok(existsSync(old));
  const oldHash = hash(old);
  const second = run(reset);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(envs().length, 2);
  assert.equal(hash(old), oldHash);
  assert.equal(hash(dbPath), before);
  const occupied = join(dir, 'occupied'); mkdirSync(occupied); writeFileSync(join(occupied, 'file'), 'preserve');
  const newDb = join(dir, 'new.sqlite');
  assert.notEqual(run(seed, { PHARMACY_V1_DB: newDb, PHARMACY_PRIVATE_FILES_DIR: occupied }).status, 0);
  assert.equal(existsSync(newDb), false);
});
