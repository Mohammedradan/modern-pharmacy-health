import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCatalogProduct, setBranchProductPrice } from '../src/platform/catalog/service.js';
import {
  createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt
} from '../src/platform/inventory/service.js';
import { createOrder, acceptOrder, getOrder } from '../src/platform/orders/service.js';
import {
  DEFAULT_ORDER_PLAN, ORDER_PLAN_FIXED_RULES, activateOrderPlan, previewOrderPlan,
  readActiveOrderPlan, readOrderPlanState, validateOrderPlan
} from '../src/platform/orders/plan.js';
import { readStoreSettings } from '../src/platform/services/settings.js';
import { createAdminHttpHandlers } from '../src/platform/admin/http-admin.js';
import { routeCustomerOrderToPartner, createExchangeRequest } from '../src/platform/partner/service.js';

const NOW = '2026-07-01T09:00:00.000Z';
const HOUR = 60 * 60 * 1000;
const ORIGIN = 'https://pharmacy.example.test';
const migrationsDir = resolve(import.meta.dirname, '..', 'migrations');

function sessionHeaders(session, extra = {}) {
  return {
    origin: ORIGIN,
    cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken,
    ...extra
  };
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mph-order-plan-'));
  const dbPath = join(dir, 'app.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000001' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());

  const makeStaff = (id, roleId, phone) => {
    db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id, id, phone, NOW, NOW);
    db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
      .run(boot.branchId, id, NOW, boot.userId);
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
      .run(`${id}-role`, id, roleId, boot.branchId, NOW, boot.userId);
    return { userId: id, session: createSession(db, { userId: id, now: NOW }) };
  };

  const owner = { userId: boot.userId, session: createSession(db, { userId: boot.userId, now: NOW }) };
  const manager = makeStaff('staff-manager', 'role-branch-manager', '+967700000002');
  const pharmacist = makeStaff('staff-pharmacist', 'role-pharmacist', '+967700000003');

  const location = createStockLocation(db, {
    actorUserId: boot.userId, branchId: boot.branchId, code: 'MAIN',
    name: 'المخزن الرئيسي', locationType: 'saleable', idempotencyKey: 'plan-loc-1', now: NOW
  });

  const addProduct = ({ sku, name, quantity = 20, requiresPrescription = false }) => {
    const product = createCatalogProduct(db, {
      actorUserId: boot.userId, branchId: boot.branchId, sku, name,
      baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required',
      requiresPrescription, now: NOW
    });
    setBranchProductPrice(db, {
      actorUserId: boot.userId, branchId: boot.branchId, productId: product.id,
      productUnitId: product.baseProductUnitId, currencyCode: 'YER', amountMinor: '500',
      effectiveAt: NOW, idempotencyKey: `plan-price-${sku}`, now: NOW
    });
    const receipt = createGoodsReceipt(db, {
      actorUserId: boot.userId, branchId: boot.branchId, receiptNumber: `GR-${sku}`,
      sourceType: 'opening', receivedAt: NOW, idempotencyKey: `plan-gr-${sku}`, now: NOW
    });
    addGoodsReceiptLine(db, {
      actorUserId: boot.userId, branchId: boot.branchId, receiptId: receipt.id,
      productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: quantity,
      batchNumber: `LOT-${sku}`, expiryDate: '2028-01-01', locationId: location.id,
      unitCostScaled: '1000000', idempotencyKey: `plan-grl-${sku}`, now: NOW
    });
    postGoodsReceipt(db, {
      actorUserId: boot.userId, branchId: boot.branchId, receiptId: receipt.id,
      idempotencyKey: `plan-grp-${sku}`, now: NOW
    });
    return product;
  };

  const makePartner = (id, businessName, phone) => {
    db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id, businessName, phone, NOW, NOW);
    db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,business_name,status,created_at,updated_at)
      VALUES(?,?,'partner_pharmacist',?,'approved',?,?)`)
      .run(id, id, businessName, NOW, NOW);
    return db.prepare('SELECT * FROM entity_profiles WHERE id=?').get(id);
  };

  const customerId = (() => {
    db.exec('BEGIN IMMEDIATE');
    const id = 'plan-customer-1';
    db.prepare(`INSERT INTO customers(id,display_name,phone_display,phone_normalized,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?)`).run(id, 'عميل الخطة', '777000111', '+967777000111', boot.userId, NOW, NOW);
    db.prepare('INSERT INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by) VALUES(?,?,?,?)')
      .run(id, boot.branchId, NOW, boot.userId);
    db.exec('COMMIT');
    return id;
  })();

  const createPlainOrder = (product, key, { actorUserId = owner.userId } = {}) => createOrder(db, {
    actorUserId, branchId: boot.branchId, channel: 'manual', customerId,
    deliveryMethod: 'pickup', currencyCode: 'YER', contactName: 'عميل الخطة',
    contactPhone: '777000111',
    lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 2 }],
    idempotencyKey: key, now: NOW
  });

  return {
    db, dir, dbPath, branchId: boot.branchId, owner, manager, pharmacist,
    addProduct, makePartner, customerId, createPlainOrder
  };
}

function activate(db, params, now = NOW) {
  const active = readActiveOrderPlan(db);
  return activateOrderPlan(db, {
    actorUserId: params.actorUserId,
    plan: { ...active.plan, ...params.plan },
    expectedVersion: params.expectedVersion ?? active.version,
    confirm: params.confirm ?? true,
    now
  });
}

test('0037 seeds a baseline plan, freezes plan versions, and backfills existing orders', t => {
  const f = setup(t);
  const active = readActiveOrderPlan(f.db);
  assert.equal(active.version, 1);
  assert.deepEqual(active.plan, DEFAULT_ORDER_PLAN);

  const seeded = f.db.prepare("SELECT * FROM order_plan_versions WHERE id='order-plan-v1'").get();
  assert.equal(seeded.approved_by, null);
  assert.equal(seeded.branch_id, null);

  // Version rows are append-only.
  assert.throws(
    () => f.db.prepare("UPDATE order_plan_versions SET summary='تعديل' WHERE id='order-plan-v1'").run(),
    /append-only/
  );
  assert.throws(
    () => f.db.prepare("DELETE FROM order_plan_versions WHERE id='order-plan-v1'").run(),
    /cannot be deleted/
  );

  // The plan version is frozen on the order itself.
  const product = f.addProduct({ sku: 'PLAN-BASE', name: 'دواء الخطة' });
  const order = f.createPlainOrder(product, 'plan-order-base');
  assert.equal(order.status, 'under_review');
  const stored = f.db.prepare('SELECT plan_version FROM orders WHERE id=?').get(order.id);
  assert.equal(stored.plan_version, 1);
  assert.throws(
    () => f.db.prepare('UPDATE orders SET plan_version=2 WHERE id=?').run(order.id),
    /plan version is immutable/
  );
});

test('0037 backfills orders that existed before the migration with version 1', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-plan-backfill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacyDir = join(dir, 'migrations');
  mkdirSync(legacyDir);
  for (const name of readdirSync(migrationsDir)) {
    if (name === '0037_order_plan_versions.sql') continue;
    copyFileSync(join(migrationsDir, name), join(legacyDir, name));
  }
  const dbPath = join(dir, 'legacy.sqlite');
  migrateDatabase({ dbPath, migrationsDir: legacyDir });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000009' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  db.exec('BEGIN IMMEDIATE');
  db.prepare('INSERT INTO customers(id,display_name,created_by,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('legacy-cust', 'عميل قديم', boot.userId, NOW, NOW);
  db.prepare('INSERT INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by) VALUES(?,?,?,?)')
    .run('legacy-cust', boot.branchId, NOW, boot.userId);
  db.prepare(`INSERT INTO orders
    (id,branch_id,order_number,channel,customer_id,status,approval_required,delivery_method,currency_code,
     contact_name,contact_phone,submitted_at,created_by,updated_by,created_at,updated_at)
    VALUES('legacy-order',?,'ORD-LEGACY','manual','legacy-cust','under_review',1,'pickup','YER',
     'عميل قديم','777000999',?,?,?,?,?)`)
    .run(boot.branchId, NOW, boot.userId, boot.userId, NOW, NOW);
  db.exec('COMMIT');

  migrateDatabase({ dbPath });
  const upgraded = new DatabaseSync(dbPath);
  t.after(() => upgraded.close());
  assert.equal(upgraded.prepare("SELECT plan_version FROM orders WHERE id='legacy-order'").get().plan_version, 1);
  assert.equal(upgraded.prepare('SELECT max(version_no) AS v FROM order_plan_versions').get().v, 1);
});

test('previewOrderPlan drives every plan option and keeps the fixed safety rules visible', () => {
  const manual = previewOrderPlan({ plan: DEFAULT_ORDER_PLAN });
  assert.equal(manual.tracks.length, 5);
  assert.deepEqual(manual.tracks.map(track => track.key), [
    'customer_order', 'prescription_order', 'partner_wholesale', 'partner_exchange', 'partner_routed'
  ]);
  const customerManual = manual.tracks[0];
  assert.equal(customerManual.steps.some(step => step.title === 'موافقة الإدارة والقبول'), true);
  assert.match(customerManual.steps.at(-1).title, /إسناد مندوب/);
  assert.equal(manual.fixedRules.length, 9);
  assert.equal(manual.fixedRules.length, ORDER_PLAN_FIXED_RULES.length);
  assert.deepEqual(manual.changes, []);

  const auto = previewOrderPlan({
    plan: { ...DEFAULT_ORDER_PLAN, orderApprovalPolicy: 'auto_standard' },
    baseline: DEFAULT_ORDER_PLAN
  });
  const customerAuto = auto.tracks[0];
  assert.equal(customerAuto.steps.some(step => step.permission === 'orders.approve'), false);
  assert.match(customerAuto.steps[0].title, /تلقائي/);
  // The prescription gate never disappears.
  const rxAuto = auto.tracks[1];
  assert.equal(rxAuto.steps.some(step => step.title === 'اعتماد الوصفة الطبية'), true);
  assert.equal(auto.changes.length, 1);
  assert.equal(auto.changes[0].key, 'orderApprovalPolicy');
  assert.equal(auto.changes[0].afterLabel, 'تلقائي للطلبات العادية');

  // Wholesale approval and prescription approval are not affected by any option.
  assert.equal(previewOrderPlan({
    plan: { ...DEFAULT_ORDER_PLAN, orderApprovalPolicy: 'auto_standard' }
  }).tracks[2].steps.some(step => step.permission === 'orders.approve'), true);

  const windows = previewOrderPlan({
    plan: {
      ...DEFAULT_ORDER_PLAN,
      partnerResponseWindowHours: 8,
      exchangeWindowHours: 48,
      reservationTtlHours: 1
    }
  });
  assert.match(windows.tracks[4].steps[1].constraint, /8 ساعة/);
  assert.match(windows.tracks[3].steps[0].constraint, /48 ساعة/);
  assert.match(windows.tracks[0].steps[1].constraint, /1 ساعة/);

  const paused = previewOrderPlan({ plan: { ...DEFAULT_ORDER_PLAN, partnerRoutingEnabled: false } });
  assert.match(paused.tracks[4].steps[0].decision, /غير متاح/);
  assert.match(paused.tracks[4].steps[0].constraint, /توقف/);
});

test('activation appends an immutable version, records the owner and the diff, and mirrors store settings', async t => {
  const f = setup(t);
  const handler = createAdminHttpHandlers(f.db, { allowedOrigins: [ORIGIN], clock: () => new Date(NOW) });
  const headers = extra => sessionHeaders(f.owner.session, extra);

  const before = await handler({ method: 'GET', path: '/api/v1/admin/orders-plan', headers: headers(), query: {} });
  assert.equal(before.status, 200);
  assert.equal(before.body.version, 1);
  assert.equal(before.body.canApprove, true);
  assert.equal(before.body.history[0].version, 1);
  assert.equal(before.body.history[0].approvedByName, 'الخطة الأساسية');

  const activated = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/activate',
    // The browser always sends its active branch, and the plan is platform-wide.
    headers: headers({
      'idempotency-key': 'plan-activate-1',
      'x-expected-viewer': f.owner.userId,
      'x-expected-branch': f.branchId
    }),
    body: {
      plan: {
        orderApprovalPolicy: 'auto_standard', partnerRoutingEnabled: false,
        partnerResponseWindowHours: 8, exchangeWindowHours: 48, reservationTtlHours: 4
      },
      expectedVersion: 1, confirm: true
    },
    query: {}
  });
  assert.equal(activated.status, 200);
  assert.equal(activated.body.result.version, 2);
  assert.equal(activated.body.result.changes.length, 5);
  assert.equal(activated.body.state.version, 2);
  assert.equal(activated.body.state.history[0].version, 2);
  assert.equal(activated.body.state.history[0].approvedByName, 'Owner');
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM order_plan_versions WHERE branch_id IS NULL").get().n, 2);

  const audit = f.db.prepare("SELECT * FROM audit_logs WHERE action='orders_plan.activated'").get();
  assert.ok(audit);
  assert.equal(audit.actor_user_id, f.owner.userId);
  assert.equal(audit.branch_id, null);
  const after = JSON.parse(audit.after_json);
  assert.equal(after.version, 2);
  assert.equal(after.changes.length, 5);
  assert.equal(after.changes[0].key, 'orderApprovalPolicy');
  assert.equal(after.changes[0].beforeLabel, 'موافقة الإدارة على كل الطلبات');
  assert.equal(after.changes[0].afterLabel, 'تلقائي للطلبات العادية');
  assert.match(audit.reason, /موافقة الإدارة على الطلبات العادية/);

  // The viewer precondition still guards the platform-wide route.
  const activePlan = readActiveOrderPlan(f.db).plan;
  const wrongViewer = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/activate',
    headers: headers({
      'idempotency-key': 'plan-activate-viewer',
      'x-expected-viewer': 'someone-else',
      'x-expected-branch': f.branchId
    }),
    body: { plan: { ...activePlan }, expectedVersion: 2, confirm: true },
    query: {}
  });
  assert.equal(wrongViewer.status, 409);
  assert.equal(wrongViewer.body.error, 'CONTEXT_CHANGED');

  // The settings document mirrors the plan for older readers.
  assert.equal(readStoreSettings(f.db).orderApprovalPolicy, 'auto_standard');

  // A stale version is refused instead of silently overwriting.
  const stale = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/activate',
    headers: headers({ 'idempotency-key': 'plan-activate-stale' }),
    body: { plan: { ...DEFAULT_ORDER_PLAN }, expectedVersion: 1, confirm: true },
    query: {}
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'PLAN_CHANGED');

  // Nothing to approve, and an explicit confirmation is mandatory.
  const unchanged = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/activate',
    headers: headers({ 'idempotency-key': 'plan-activate-same' }),
    body: { plan: { ...activePlan }, expectedVersion: 2, confirm: true },
    query: {}
  });
  assert.equal(unchanged.status, 409);
  assert.equal(unchanged.body.error, 'PLAN_UNCHANGED');

  const unconfirmed = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/activate',
    headers: headers({ 'idempotency-key': 'plan-activate-noconfirm' }),
    body: { plan: { ...activePlan }, expectedVersion: 2, confirm: false },
    query: {}
  });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.error, 'PLAN_CONFIRM_REQUIRED');
});

test('only the platform owner may activate the plan while managers may read it', async t => {
  const f = setup(t);
  const handler = createAdminHttpHandlers(f.db, { allowedOrigins: [ORIGIN], clock: () => new Date(NOW) });

  const read = await handler({
    method: 'GET', path: '/api/v1/admin/orders-plan',
    headers: sessionHeaders(f.manager.session), query: {}
  });
  assert.equal(read.status, 200);
  assert.equal(read.body.canApprove, false);
  assert.equal(read.body.tracks.length, 5);

  const preview = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/preview',
    headers: sessionHeaders(f.manager.session),
    body: { plan: { ...DEFAULT_ORDER_PLAN, reservationTtlHours: 1 } }, query: {}
  });
  assert.equal(preview.status, 200);
  assert.match(preview.body.tracks[0].steps[1].constraint, /1 ساعة/);

  const denied = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/activate',
    headers: sessionHeaders(f.manager.session, { 'idempotency-key': 'plan-manager-activate' }),
    body: { plan: { ...DEFAULT_ORDER_PLAN, orderApprovalPolicy: 'auto_standard' }, expectedVersion: 1, confirm: true },
    query: {}
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'FORBIDDEN');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM order_plan_versions').get().n, 1);

  // A manager write through the settings document cannot move the policy either.
  const patch = await handler({
    method: 'PATCH', path: '/api/v1/settings',
    headers: sessionHeaders(f.manager.session),
    body: { orderApprovalPolicy: 'auto_standard' }, query: {}
  });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.settings.orderApprovalPolicy, 'manual_approval');
  assert.equal(readStoreSettings(f.db).orderApprovalPolicy, 'manual_approval');
});

test('rejects plan values outside the closed option lists', async t => {
  const f = setup(t);
  const handler = createAdminHttpHandlers(f.db, { allowedOrigins: [ORIGIN], clock: () => new Date(NOW) });
  const headers = sessionHeaders(f.owner.session, { 'idempotency-key': 'plan-invalid' });

  for (const plan of [
    { ...DEFAULT_ORDER_PLAN, partnerResponseWindowHours: 5 },
    { ...DEFAULT_ORDER_PLAN, exchangeWindowHours: 10 },
    { ...DEFAULT_ORDER_PLAN, reservationTtlHours: 48 },
    { ...DEFAULT_ORDER_PLAN, orderApprovalPolicy: 'always' }
  ]) {
    const res = await handler({
      method: 'POST', path: '/api/v1/admin/orders-plan/activate',
      headers, body: { plan, expectedVersion: 1, confirm: true }, query: {}
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'PLAN_INVALID');
  }

  const unknown = await handler({
    method: 'POST', path: '/api/v1/admin/orders-plan/preview',
    headers: sessionHeaders(f.owner.session),
    body: { plan: { ...DEFAULT_ORDER_PLAN, extraField: true } }, query: {}
  });
  assert.equal(unknown.status, 400);

  assert.throws(() => validateOrderPlan({ ...DEFAULT_ORDER_PLAN, partnerResponseWindowHours: '4' }), /PLAN_INVALID|يجب/);
  assert.throws(() => activateOrderPlan(f.db, {
    actorUserId: f.owner.userId, plan: DEFAULT_ORDER_PLAN, expectedVersion: 1, confirm: true
  }), /لا توجد تغييرات/);
});

test('open orders keep their plan version while new orders follow the new version', t => {
  const f = setup(t);
  const product = f.addProduct({ sku: 'PLAN-PIN', name: 'دواء مثبّت' });
  const beforeActivation = f.createPlainOrder(product, 'plan-open-1');
  assert.equal(beforeActivation.status, 'under_review');
  assert.equal(f.db.prepare('SELECT plan_version FROM orders WHERE id=?').get(beforeActivation.id).plan_version, 1);

  activate(f.db, {
    actorUserId: f.owner.userId,
    plan: { orderApprovalPolicy: 'auto_standard', reservationTtlHours: 4 }
  });

  // The open order keeps version 1 and still needs management approval.
  const pinned = getOrder(f.db, {
    branchId: f.branchId, orderId: beforeActivation.id, workspace: true, viewerUserId: f.owner.userId, now: NOW
  });
  assert.equal(pinned.planVersion, 1);
  assert.equal(pinned.approval_required, 1);

  // Accepting an old order applies the windows of the active plan from now on.
  const accepted = acceptOrder(f.db, {
    actorUserId: f.manager.userId, branchId: f.branchId, orderId: beforeActivation.id,
    idempotencyKey: 'plan-open-accept', now: NOW
  });
  assert.equal(Date.parse(accepted.reservation.expiresAt) - Date.parse(NOW), 4 * HOUR);

  // A new order is created under version 2 and auto-accepted.
  const afterActivation = f.createPlainOrder(product, 'plan-open-2');
  assert.equal(afterActivation.status, 'accepted');
  assert.equal(afterActivation.approvalRequired, false);
  assert.equal(f.db.prepare('SELECT plan_version FROM orders WHERE id=?').get(afterActivation.id).plan_version, 2);
});

test('plan windows and the routing switch drive partner routing and exchange records', t => {
  const f = setup(t);
  const product = f.addProduct({ sku: 'PLAN-ROUTE', name: 'دواء التوجيه' });
  const partner = f.makePartner('partner-a', 'صيدلية النور', '+967733000001');

  activate(f.db, { actorUserId: f.owner.userId, plan: { partnerRoutingEnabled: false } });
  const order = f.createPlainOrder(product, 'plan-route-1');
  assert.throws(() => routeCustomerOrderToPartner(f.db, {
    actorUserId: f.owner.userId, branchId: f.branchId, orderId: order.id,
    partnerProfileId: partner.id, idempotencyKey: 'plan-route-blocked', now: NOW
  }), /توجيه الطلبات إلى الصيادلة الشركاء متوقف/);

  activate(f.db, {
    actorUserId: f.owner.userId,
    plan: { partnerRoutingEnabled: true, partnerResponseWindowHours: 8, exchangeWindowHours: 12 }
  });
  const routed = routeCustomerOrderToPartner(f.db, {
    actorUserId: f.owner.userId, branchId: f.branchId, orderId: order.id,
    partnerProfileId: partner.id, idempotencyKey: 'plan-route-allowed', now: NOW
  });
  assert.equal(routed.sourceType, 'customer_order');
  assert.equal(Date.parse(routed.expiresAt) - Date.parse(NOW), 8 * HOUR);
  assert.equal(
    f.db.prepare('SELECT partner_routed_profile_id AS p FROM orders WHERE id=?').get(order.id).p,
    partner.id
  );

  const target = f.makePartner('partner-b', 'صيدلية الشفاء', '+967733000002');
  const sender = f.db.prepare("SELECT * FROM entity_profiles WHERE id='partner-a'").get();
  const exchange = createExchangeRequest(f.db, {
    actorUserId: sender.user_id, profile: sender, targetProfileId: target.id,
    lines: [{ productUnitId: product.baseProductUnitId, quantityNumerator: 3, unitPriceMinor: 700 }],
    currencyCode: 'YER', idempotencyKey: 'plan-exchange-1', now: NOW
  });
  assert.equal(exchange.sourceType, 'wholesale_exchange');
  const windowMs = Date.parse(exchange.expiresAt) - Date.now();
  assert.ok(Math.abs(windowMs - 12 * HOUR) < 60_000, `exchange window was ${windowMs}ms`);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM partner_inbound_requests').get().n, 2);
});

test('readOrderPlanState reports history and locks the approval capability to the owner', t => {
  const f = setup(t);
  activate(f.db, { actorUserId: f.owner.userId, plan: { reservationTtlHours: 12 } });
  const state = readOrderPlanState(f.db, { actorUserId: f.owner.userId });
  assert.equal(state.version, 2);
  assert.equal(state.canApprove, true);
  assert.equal(state.history.length, 2);
  assert.equal(state.history[0].approvedByName, 'Owner');
  assert.match(state.history[0].summary, /مدة حجز المخزون/);

  const managerState = readOrderPlanState(f.db, { actorUserId: f.manager.userId });
  assert.equal(managerState.canApprove, false);
  // The plan never grants capabilities or roles.
  assert.equal(f.db.prepare(`SELECT count(*) AS n FROM role_permissions rp
    JOIN permissions p ON p.id=rp.permission_id WHERE p.code='orders_plan.manage'`).get().n, 1);
});
