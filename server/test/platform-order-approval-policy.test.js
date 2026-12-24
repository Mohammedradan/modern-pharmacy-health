import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCatalogProduct, setBranchProductPrice } from '../src/platform/catalog/service.js';
import {
  createStockLocation,
  createGoodsReceipt,
  addGoodsReceiptLine,
  postGoodsReceipt,
} from '../src/platform/inventory/service.js';
import {
  DEFAULT_RESERVATION_TTL_MS,
  createOrder,
  acceptOrder,
  rejectOrder,
  getOrder,
  prepareFulfillment,
  readyFulfillment,
} from '../src/platform/orders/service.js';
import { orderQueue } from '../src/platform/orders/workspace.js';
import { listCustomerSelfOrders, getCustomerSelfOrder } from '../src/platform/customers/accounts.js';
import { reserveStockFefoWithinTransaction } from '../src/platform/inventory/service.js';
import { createOrdersHttpHandlers } from '../src/platform/orders/http-orders.js';
import { createStorefrontHttpHandlers } from '../src/platform/storefront/http-storefront.js';
import {
  ORDER_APPROVAL_POLICIES,
  readStoreSettings,
  readPublicStoreSettings,
  updateStoreSettings,
} from '../src/platform/services/settings.js';
import { activateOrderPlan, readActiveOrderPlan } from '../src/platform/orders/plan.js';
import {
  createPrescriptionRecord,
  startPrescriptionReview,
  decidePrescriptionReview,
} from '../src/platform/prescriptions/service.js';
import { createCustomer } from '../src/platform/orders/service.js';

const NOW = '2026-06-15T10:00:00.000Z';
const ORIGIN = 'https://pharmacy.example.test';

function sessionHeaders(session, extra = {}) {
  return {
    origin: ORIGIN,
    cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken,
    ...extra,
  };
}

/** Only an approved plan may change the policy; a settings write no longer can. */
function approveAutoStandardPlan(db, actorUserId, now = NOW) {
  const active = readActiveOrderPlan(db);
  return activateOrderPlan(db, {
    actorUserId,
    plan: { ...active.plan, orderApprovalPolicy: 'auto_standard' },
    expectedVersion: active.version,
    confirm: true,
    now,
  });
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mph-approval-policy-'));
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
  const pharmacist = makeStaff('staff-pharmacist', 'role-pharmacist', '+967700000002');
  const courier = makeStaff('staff-courier', 'role-courier', '+967700000003');
  const location = createStockLocation(db, {
    actorUserId: boot.userId,
    branchId: boot.branchId,
    code: 'MAIN',
    name: 'المخزن الرئيسي',
    locationType: 'saleable',
    idempotencyKey: 'ap-loc-001',
    now: NOW,
  });

  const addProduct = ({ sku, name, requiresPrescription = false, priceMinor = '500', quantity = 10 }) => {
    const product = createCatalogProduct(db, {
      actorUserId: boot.userId,
      branchId: boot.branchId,
      sku,
      name,
      baseUnitId: 'unit-tablet',
      trackingPolicy: 'batch_expiry_required',
      requiresPrescription,
      now: NOW,
    });
    setBranchProductPrice(db, {
      actorUserId: boot.userId,
      branchId: boot.branchId,
      productId: product.id,
      productUnitId: product.baseProductUnitId,
      currencyCode: 'YER',
      amountMinor: priceMinor,
      effectiveAt: NOW,
      idempotencyKey: `ap-price-${sku}`,
      now: NOW,
    });
    if (quantity > 0) {
      const receipt = createGoodsReceipt(db, {
        actorUserId: boot.userId,
        branchId: boot.branchId,
        receiptNumber: `GR-${sku}`,
        sourceType: 'opening',
        receivedAt: NOW,
        idempotencyKey: `ap-gr-${sku}`,
        now: NOW,
      });
      addGoodsReceiptLine(db, {
        actorUserId: boot.userId,
        branchId: boot.branchId,
        receiptId: receipt.id,
        productId: product.id,
        productUnitId: product.baseProductUnitId,
        quantityNumerator: quantity,
        batchNumber: `LOT-${sku}`,
        expiryDate: '2028-01-01',
        locationId: location.id,
        unitCostScaled: '1000000',
        idempotencyKey: `ap-grl-${sku}`,
        now: NOW,
      });
      postGoodsReceipt(db, {
        actorUserId: boot.userId,
        branchId: boot.branchId,
        receiptId: receipt.id,
        idempotencyKey: `ap-grp-${sku}`,
        now: NOW,
      });
    }
    return product;
  };

  const makeCustomerUser = (id, phone) => {
    const customer = createCustomer(db, {
      actorUserId: boot.userId,
      branchId: boot.branchId,
      displayName: 'عميل المتجر',
      phone,
      idempotencyKey: `ap-cust-${id}`,
      now: NOW,
    });
    db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(id, 'عميل المتجر', phone, NOW, NOW);
    db.prepare(`INSERT INTO customer_user_links(id,customer_id,user_id,linked_branch_id,linked_by,verification_method,verification_note,linked_at)
      VALUES(?,?,?,?,?,'in_person','تم التحقق من هوية العميل في الفرع',?)`)
      .run(`link-${id}`, customer.id, id, boot.branchId, boot.userId, NOW);
    db.prepare(`INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by)
      VALUES(?,?,?,?,?,?)`)
      .run(`role-${id}`, id, 'role-customer', null, NOW, boot.userId);
    return { userId: id, customerId: customer.id, session: createSession(db, { userId: id, now: NOW }) };
  };

  return {
    db,
    dir,
    dbPath,
    branchId: boot.branchId,
    owner,
    pharmacist,
    courier,
    addProduct,
    makeCustomerUser,
  };
}

test('0036 migrates legacy submitted orders to under_review, grants orders.approve only to management, and enforces partner wholesale triggers', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-0036-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const migrationsDir = join(process.cwd(), 'migrations');
  const priorDir = join(dir, 'prior');
  mkdirSync(priorDir, { recursive: true });
  for (const name of readdirSync(migrationsDir).sort()) {
    if (name === '0036_order_approval_policy.sql') continue;
    copyFileSync(join(migrationsDir, name), join(priorDir, name));
  }
  const dbPath = join(dir, 'upgrade.sqlite');
  migrateDatabase({ dbPath, migrationsDir: priorDir });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');

  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES('br-1','MAIN','Main',1,1,?,?)`).run(NOW, NOW);
  db.prepare(`INSERT INTO users(id,display_name,phone,created_at,updated_at)
    VALUES('u-1','Owner','+967700000010',?,?)`).run(NOW, NOW);
  db.prepare(`INSERT INTO users(id,display_name,phone,created_at,updated_at)
    VALUES('u-p','Partner','+967700000011',?,?)`).run(NOW, NOW);
  db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,business_name,contact_phone,status,reviewed_at,reviewed_by,created_at,updated_at)
    VALUES('ep-1','u-p','partner_pharmacist','صيدلية شريكة','+967700000011','approved',?,'u-1',?,?)`).run(NOW, NOW, NOW);

  db.prepare(`INSERT INTO orders(id,branch_id,order_number,channel,status,delivery_method,currency_code,
    contact_name,contact_phone,submitted_at,created_by,updated_by,created_at,updated_at)
    VALUES('ord-legacy','br-1','ORD-LEGACY','manual','submitted','pickup','YER','عميل','777000001',?,'u-1','u-1',?,?)`)
    .run(NOW, NOW, NOW);
  db.prepare(`INSERT INTO orders(id,branch_id,order_number,channel,status,delivery_method,currency_code,
    contact_name,contact_phone,partner_profile_id,submitted_at,created_by,updated_by,created_at,updated_at)
    VALUES('ord-partner','br-1','ORD-PARTNER','manual','submitted','pickup','YER','شريك','777000002','ep-1',?,'u-p','u-p',?,?)`)
    .run(NOW, NOW, NOW);
  db.close();

  const upgraded = migrateDatabase({ dbPath, migrationsDir });
  assert.deepEqual(upgraded.applied, ['0036_order_approval_policy.sql']);

  const db2 = new DatabaseSync(dbPath);
  db2.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db2.close());

  const legacy = db2.prepare('SELECT status,approval_required FROM orders WHERE id=?').get('ord-legacy');
  assert.equal(legacy.status, 'under_review');
  assert.equal(legacy.approval_required, 1);

  const partner = db2.prepare('SELECT status,approval_required FROM orders WHERE id=?').get('ord-partner');
  assert.equal(partner.status, 'under_review');
  assert.equal(partner.approval_required, 1);

  const migratedEvent = db2.prepare('SELECT from_status,to_status,event_type FROM order_events WHERE order_id=?').get('ord-legacy');
  assert.deepEqual({ ...migratedEvent }, { from_status: 'submitted', to_status: 'under_review', event_type: 'under_review' });

  const rolesWithApprove = db2.prepare(`
    SELECT r.code FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE p.code = 'orders.approve'
    ORDER BY r.code
  `).all().map(r => r.code);
  assert.deepEqual(rolesWithApprove, ['branch_manager', 'owner']);

  const rolesWithDispatch = db2.prepare(`
    SELECT r.code FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE p.code = 'fulfillment.dispatch'
    ORDER BY r.code
  `).all().map(r => r.code);
  assert.ok(rolesWithDispatch.includes('pharmacist'), 'pharmacist must have fulfillment.dispatch');

  // approval_required is immutable.
  assert.throws(() => {
    db2.prepare('UPDATE orders SET approval_required=0 WHERE id=?').run('ord-legacy');
  }, /immutable/i);

  // Wholesale partner orders cannot be inserted with approval_required = 0.
  assert.throws(() => {
    db2.prepare(`INSERT INTO orders(id,branch_id,order_number,channel,status,delivery_method,currency_code,
      contact_name,contact_phone,partner_profile_id,approval_required,submitted_at,created_by,updated_by,created_at,updated_at)
      VALUES('ord-bad','br-1','ORD-BAD','manual','under_review','pickup','YER','شريك','777000002','ep-1',0,?,'u-p','u-p',?,?)`)
      .run(NOW, NOW, NOW);
  }, /partner wholesale orders always require management approval/i);
});

test('orderApprovalPolicy is owned by the approved order plan and mirrored to store settings', t => {
  const f = setup(t);
  assert.deepEqual(ORDER_APPROVAL_POLICIES, ['manual_approval', 'auto_standard']);
  assert.equal(readStoreSettings(f.db).orderApprovalPolicy, 'manual_approval');
  assert.equal(readPublicStoreSettings(f.db).orderApprovalPolicy, 'manual_approval');

  assert.throws(() => {
    updateStoreSettings(f.db, {
      actorUserId: f.owner.userId,
      patch: { orderApprovalPolicy: 'invalid_mode' },
      now: NOW,
    });
  }, /orderApprovalPolicy/);

  // A settings write is accepted for compatibility but never moves the policy.
  const ignored = updateStoreSettings(f.db, {
    actorUserId: f.owner.userId,
    patch: { orderApprovalPolicy: 'auto_standard' },
    now: NOW,
  });
  assert.equal(ignored.orderApprovalPolicy, 'manual_approval');
  assert.equal(readStoreSettings(f.db).orderApprovalPolicy, 'manual_approval');

  approveAutoStandardPlan(f.db, f.owner.userId);
  assert.equal(readStoreSettings(f.db).orderApprovalPolicy, 'auto_standard');
  assert.equal(readPublicStoreSettings(f.db).orderApprovalPolicy, 'auto_standard');

  const reverted = updateStoreSettings(f.db, {
    actorUserId: f.owner.userId,
    patch: { orderApprovalPolicy: 'manual_approval', announcement: 'تحديث الإعلان' },
    now: NOW,
  });
  assert.equal(reverted.orderApprovalPolicy, 'auto_standard');
  assert.equal(reverted.announcement, 'تحديث الإعلان');
  assert.equal(readStoreSettings(f.db).orderApprovalPolicy, 'auto_standard');
});

test('manual_approval requires orders.approve; internal pharmacist cannot accept or reject', t => {
  const f = setup(t);
  const std = f.addProduct({ sku: 'MAN-001', name: 'دواء عادي', quantity: 10 });
  const order = createOrder(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    channel: 'manual',
    deliveryMethod: 'pickup',
    currencyCode: 'YER',
    contactName: 'عميل يدوي',
    contactPhone: '777111222',
    lines: [{ productId: std.id, productUnitId: std.baseProductUnitId, quantityNumerator: 2 }],
    idempotencyKey: 'ap-man-order-1',
    now: NOW,
  });
  assert.equal(order.status, 'under_review');
  assert.equal(order.approvalRequired, true);
  assert.equal(getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.pharmacist.userId }).canDecide, false);
  assert.equal(getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.owner.userId }).canDecide, true);

  assert.throws(() => acceptOrder(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    orderId: order.id,
    idempotencyKey: 'ap-man-pharm-accept',
    now: NOW,
  }), e => e.code === 'FORBIDDEN');

  assert.throws(() => rejectOrder(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    orderId: order.id,
    reason: 'لا يمكنني الرفض بدون صلاحية الإدارة',
    idempotencyKey: 'ap-man-pharm-reject',
    now: NOW,
  }), e => e.code === 'FORBIDDEN');

  const accepted = acceptOrder(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    orderId: order.id,
    idempotencyKey: 'ap-man-owner-accept',
    now: NOW,
  });
  assert.equal(accepted.status, 'accepted');
  const res = f.db.prepare("SELECT expires_at,status FROM stock_reservations WHERE source_type='order' AND source_id=?").get(order.id);
  assert.equal(res.status, 'active');
  assert.equal(Date.parse(res.expires_at) - Date.parse(NOW), DEFAULT_RESERVATION_TTL_MS);
  assert.equal(DEFAULT_RESERVATION_TTL_MS, 24 * 60 * 60 * 1000);
});

test('auto_standard accepts regular orders atomically with 24h TTL and lets pharmacist decide Rx orders without orders.approve', t => {
  const f = setup(t);
  approveAutoStandardPlan(f.db, f.owner.userId);
  const std = f.addProduct({ sku: 'AUTO-STD', name: 'فيتامين سي', quantity: 5 });
  const rx = f.addProduct({ sku: 'AUTO-RX', name: 'مضاد حيوي', requiresPrescription: true, quantity: 5 });

  // Regular order is accepted immediately with active 24h FEFO reservation + fulfillment.
  const regular = createOrder(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    channel: 'manual',
    deliveryMethod: 'pickup',
    currencyCode: 'YER',
    contactName: 'عميل تلقائي',
    contactPhone: '777333444',
    lines: [{ productId: std.id, productUnitId: std.baseProductUnitId, quantityNumerator: 2 }],
    idempotencyKey: 'ap-auto-std-1',
    now: NOW,
  });
  assert.equal(regular.status, 'accepted');
  assert.equal(regular.approvalRequired, false);
  const stdRes = f.db.prepare("SELECT expires_at,status FROM stock_reservations WHERE source_type='order' AND source_id=?").get(regular.id);
  assert.equal(stdRes.status, 'active');
  assert.equal(Date.parse(stdRes.expires_at) - Date.parse(NOW), 24 * 60 * 60 * 1000);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM fulfillments WHERE order_id=?').get(regular.id).n, 1);

  // Rx order waits as under_review with approvalRequired=false so pharmacist decides without orders.approve.
  const customer = f.makeCustomerUser('cust-rx-1', '+967770123456');
  const rxOrder = createOrder(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    customerId: customer.customerId,
    channel: 'manual',
    deliveryMethod: 'pickup',
    currencyCode: 'YER',
    contactName: 'عميل وصفة',
    contactPhone: '777555666',
    lines: [{ productId: rx.id, productUnitId: rx.baseProductUnitId, quantityNumerator: 1 }],
    idempotencyKey: 'ap-auto-rx-1',
    now: NOW,
  });
  assert.equal(rxOrder.status, 'under_review');
  assert.equal(rxOrder.approvalRequired, false);
  assert.equal(getOrder(f.db, { branchId: f.branchId, orderId: rxOrder.id, workspace: true, viewerUserId: f.pharmacist.userId }).canDecide, true);

  const prescription = createPrescriptionRecord(f.db, {
    userId: customer.userId,
    orderId: rxOrder.id,
    storageKey: 'rx-auto-1',
    mimeType: 'image/png',
    sizeBytes: 120,
    contentHash: 'a'.repeat(64),
    idempotencyKey: 'ap-rx-upload-1',
    now: NOW,
  });
  const rxId = prescription.id ?? prescription.prescriptionId ?? prescription.prescription?.id;
  startPrescriptionReview(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    prescriptionId: rxId,
    now: NOW,
  });
  decidePrescriptionReview(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    prescriptionId: rxId,
    decision: 'approved',
    note: 'الوصفة سليمة ومطابقة',
    now: NOW,
  });

  // Internal pharmacist has neither orders.approve nor orders.reservation.manage, yet accepts atomically.
  const acceptedRx = acceptOrder(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    orderId: rxOrder.id,
    idempotencyKey: 'ap-auto-rx-accept',
    now: NOW,
  });
  assert.equal(acceptedRx.status, 'accepted');
  const rxRes = f.db.prepare("SELECT expires_at,status FROM stock_reservations WHERE source_type='order' AND source_id=?").get(rxOrder.id);
  assert.equal(rxRes.status, 'active');
  assert.equal(Date.parse(rxRes.expires_at) - Date.parse(NOW), 24 * 60 * 60 * 1000);

  // Internal pharmacist can also reject an auto_standard Rx order without orders.approve.
  const rxOrder2 = createOrder(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    customerId: customer.customerId,
    channel: 'manual',
    deliveryMethod: 'pickup',
    currencyCode: 'YER',
    contactName: 'عميل وصفة 2',
    contactPhone: '777555667',
    lines: [{ productId: rx.id, productUnitId: rx.baseProductUnitId, quantityNumerator: 1 }],
    idempotencyKey: 'ap-auto-rx-2',
    now: NOW,
  });
  const rejectedRx = rejectOrder(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    orderId: rxOrder2.id,
    reason: 'الوصفة غير واضحة أو منتهية الصلاحية',
    idempotencyKey: 'ap-auto-rx-reject',
    now: NOW,
  });
  assert.equal(rejectedRx.status, 'rejected');

  // Pharmacist can prepare & ready fulfillment after accepting the Rx order via fulfillment.dispatch.
  const prepared = prepareFulfillment(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    fulfillmentId: acceptedRx.fulfillmentId,
    idempotencyKey: 'ap-auto-rx-prepare',
    now: NOW,
  });
  assert.equal(prepared.status, 'preparing');
  const readied = readyFulfillment(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    fulfillmentId: acceptedRx.fulfillmentId,
    idempotencyKey: 'ap-auto-rx-ready',
    now: NOW,
  });
  assert.equal(readied.status, 'ready');

  // Customer self-orders expose rejectionReason for rejected orders and null otherwise.
  const selfList = listCustomerSelfOrders(f.db, { userId: customer.userId });
  const rejectedListRow = selfList.find(r => r.id === rxOrder2.id);
  const acceptedListRow = selfList.find(r => r.id === rxOrder.id);
  assert.equal(rejectedListRow.rejectionReason, 'الوصفة غير واضحة أو منتهية الصلاحية');
  assert.equal(acceptedListRow.rejectionReason, null);
  assert.equal(
    getCustomerSelfOrder(f.db, { userId: customer.userId, orderId: rxOrder2.id }).rejectionReason,
    'الوصفة غير واضحة أو منتهية الصلاحية',
  );
  assert.equal(
    getCustomerSelfOrder(f.db, { userId: customer.userId, orderId: rxOrder.id }).rejectionReason,
    null,
  );

  // Partner wholesale order ALWAYS stays approval_required=1 and under_review even in auto_standard mode.
  f.db.prepare(`INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES('u-partner','شريك','+967700000099',?,?)`).run(NOW, NOW);
  f.db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,business_name,contact_phone,status,reviewed_at,reviewed_by,created_at,updated_at)
    VALUES('ep-auto','u-partner','partner_pharmacist','صيدلية الجملة','+967700000099','approved',?,?,?,?)`).run(NOW, f.owner.userId, NOW, NOW);
  const partnerCust = createCustomer(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    displayName: 'صيدلية الجملة',
    phone: '+967700000099',
    idempotencyKey: 'ap-partner-cust-1',
    now: NOW,
  });
  const wholesale = createOrder(f.db, {
    actorUserId: 'u-partner',
    branchId: f.branchId,
    customerId: partnerCust.id,
    channel: 'manual',
    deliveryMethod: 'pickup',
    currencyCode: 'YER',
    contactName: 'صيدلية الجملة',
    contactPhone: '777000099',
    partnerProfileId: 'ep-auto',
    frozenLinePrices: new Map([[`${std.id}:${std.baseProductUnitId}`, { amountMinor: '400', source: 'branch' }]]),
    lines: [{ productId: std.id, productUnitId: std.baseProductUnitId, quantityNumerator: 1 }],
    idempotencyKey: 'ap-auto-partner-1',
    now: NOW,
  });
  assert.equal(wholesale.status, 'under_review');
  assert.equal(wholesale.approvalRequired, true);
});

test('auto_standard rolls back completely and returns 409 INSUFFICIENT_STOCK with item name and available quantity', async t => {
  const f = setup(t);
  approveAutoStandardPlan(f.db, f.owner.userId);
  const limited = f.addProduct({ sku: 'LOW-001', name: 'مسكن محدود الكمية', quantity: 2 });
  const customer = f.makeCustomerUser('cust-low', '+967770888999');

  const ordersHandler = createOrdersHttpHandlers(f.db, {
    allowedOrigins: [ORIGIN],
    clock: () => new Date(NOW),
  });
  const storefrontHandler = createStorefrontHttpHandlers(f.db, {
    allowedOrigins: [ORIGIN],
    clock: () => new Date(NOW),
  });
  await storefrontHandler({
    method: 'PATCH',
    path: `/api/v1/branches/${f.branchId}/storefront`,
    headers: sessionHeaders(f.owner.session),
    body: { isEnabled: true, defaultCurrencyCode: 'YER', allowPickup: true, allowDelivery: true },
  });
  await storefrontHandler({
    method: 'PATCH',
    path: `/api/v1/branches/${f.branchId}/storefront/products/${limited.id}`,
    headers: sessionHeaders(f.owner.session),
    body: { isVisible: true },
  });

  const beforeOrders = f.db.prepare('SELECT count(*) AS n FROM orders').get().n;
  const res = await storefrontHandler({
    method: 'POST',
    path: '/api/v1/storefront/orders',
    headers: sessionHeaders(customer.session, { 'idempotency-key': 'ap-oos-storefront-1' }),
    body: {
      branchId: f.branchId,
      deliveryMethod: 'pickup',
      lines: [{ productId: limited.id, productUnitId: limited.baseProductUnitId, quantityNumerator: 5 }],
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'INSUFFICIENT_STOCK');
  assert.equal(res.body.shortage.productName, 'مسكن محدود الكمية');
  assert.equal(res.body.shortage.availableQuantity, '2');
  assert.equal(res.body.shortage.requestedQuantity, '5');
  assert.match(res.body.message, /مسكن محدود الكمية/);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM orders').get().n, beforeOrders);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM order_lines').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM fulfillments').get().n, 0);

  // Staff HTTP endpoint also rolls back and reports 409 INSUFFICIENT_STOCK.
  const staffRes = await ordersHandler({
    method: 'POST',
    path: '/api/v1/orders',
    headers: sessionHeaders(f.owner.session, { 'idempotency-key': 'ap-oos-staff-1' }),
    body: {
      channel: 'manual',
      deliveryMethod: 'pickup',
      currencyCode: 'YER',
      contactName: 'عميل نقص',
      contactPhone: '777000111',
      lines: [{ productId: limited.id, productUnitId: limited.baseProductUnitId, quantityNumerator: 5 }],
    },
  });
  assert.equal(staffRes.status, 409);
  assert.equal(staffRes.body.error, 'INSUFFICIENT_STOCK');
  assert.equal(staffRes.body.shortage.productName, 'مسكن محدود الكمية');
  assert.equal(staffRes.body.shortage.availableQuantity, '2');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM orders').get().n, beforeOrders);
});

test('http-orders gates accept/reject on orders.review or orders.approve before existence check (403 not 404)', async t => {
  const f = setup(t);
  const handler = createOrdersHttpHandlers(f.db, {
    allowedOrigins: [ORIGIN],
    clock: () => new Date(NOW),
  });
  // Role with orders.read only (neither orders.review nor orders.approve).
  f.db.prepare(`INSERT INTO roles(id,code,name) VALUES('role-reader','order_reader','Order reader')`).run();
  f.db.prepare(`INSERT INTO role_permissions(role_id,permission_id)
    SELECT 'role-reader', id FROM permissions WHERE code='orders.read'`).run();
  f.db.prepare('DELETE FROM user_roles WHERE user_id=?').run(f.courier.userId);
  f.db.prepare(`INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by)
    VALUES('reader-role',?,'role-reader',?,?,?)`).run(f.courier.userId, f.branchId, NOW, f.owner.userId);

  const acceptRes = await handler({
    method: 'POST',
    path: '/api/v1/orders/nonexistent-order-id/accept',
    headers: sessionHeaders(f.courier.session, { 'idempotency-key': 'ap-gate-accept' }),
    body: {},
  });
  assert.equal(acceptRes.status, 403);
  assert.equal(acceptRes.body.error, 'FORBIDDEN');

  const rejectRes = await handler({
    method: 'POST',
    path: '/api/v1/orders/nonexistent-order-id/reject',
    headers: sessionHeaders(f.courier.session, { 'idempotency-key': 'ap-gate-reject' }),
    body: { reason: 'محاولة رفض غير مصرح بها' },
  });
  assert.equal(rejectRes.status, 403);
  assert.equal(rejectRes.body.error, 'FORBIDDEN');
});

test('workspace returns waitingSince only for awaiting staff orders, and rejectOrder defensively releases stray active reservations', t => {
  const f = setup(t);
  approveAutoStandardPlan(f.db, f.owner.userId);
  const rx = f.addProduct({ sku: 'DEF-RX', name: 'دواء وصفة محجوز', requiresPrescription: true, quantity: 5 });
  const rxOrder = createOrder(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    channel: 'manual',
    deliveryMethod: 'pickup',
    currencyCode: 'YER',
    contactName: 'عميل انتظار',
    contactPhone: '777999000',
    lines: [{ productId: rx.id, productUnitId: rx.baseProductUnitId, quantityNumerator: 2 }],
    idempotencyKey: 'ap-def-order-1',
    now: NOW,
  });

  const beforeQueue = orderQueue(f.db, { branchId: f.branchId, userId: f.pharmacist.userId, courier: false, query: {} });
  const waitingRow = beforeQueue.rows.find(r => r.id === rxOrder.id);
  assert.equal(waitingRow.waitingSince, NOW);
  const courierQueue = orderQueue(f.db, { branchId: f.branchId, userId: f.courier.userId, courier: true, query: {} });
  assert.equal(courierQueue.rows.every(r => !('waitingSince' in r)), true);

  // Simulate a stray active reservation tied to the under_review order.
  f.db.exec('BEGIN IMMEDIATE');
  const stray = reserveStockFefoWithinTransaction(f.db, {
    actorUserId: f.owner.userId,
    branchId: f.branchId,
    sourceType: 'order',
    sourceId: rxOrder.id,
    lines: [{ productId: rx.id, quantityBase: '2' }],
    expiresAt: '2026-06-16T10:00:00.000Z',
    skipPermissionCheck: true,
    now: NOW,
  });
  f.db.exec('COMMIT');

  // Pharmacist lacks orders.reservation.manage, yet rejectOrder releases the stray hold atomically.
  const rejected = rejectOrder(f.db, {
    actorUserId: f.pharmacist.userId,
    branchId: f.branchId,
    orderId: rxOrder.id,
    reason: 'تم إلغاء الطلب مع تحرير الحجز دفاعياً',
    idempotencyKey: 'ap-def-reject-1',
    now: NOW,
  });
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.releasedReservationId, stray.id);
  assert.equal(f.db.prepare('SELECT status FROM stock_reservations WHERE id=?').get(stray.id).status, 'released');

  const afterQueue = orderQueue(f.db, { branchId: f.branchId, userId: f.pharmacist.userId, courier: false, query: {} });
  assert.equal(afterQueue.rows.find(r => r.id === rxOrder.id).waitingSince, null);
});
