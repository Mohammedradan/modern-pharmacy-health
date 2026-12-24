import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { addBranchMember } from '../src/platform/identity/branch-memberships.js';
import { assignBranchRole } from '../src/platform/identity/roles.js';
import { createManagedCustomer, listCustomerSelfOrders, getCustomerSelfOrder } from '../src/platform/customers/accounts.js';
import { createCatalogProduct, setBranchProductPrice } from '../src/platform/catalog/service.js';
import {
  createStockLocation,
  createGoodsReceipt,
  addGoodsReceiptLine,
  postGoodsReceipt,
} from '../src/platform/inventory/service.js';
import { setStorefrontSettings, setStorefrontProductVisibility } from '../src/platform/storefront/service.js';
import {
  createOrder,
  createStorefrontOrder,
  getOrder,
  reviewOrder,
  acceptOrder,
  prepareFulfillment,
  readyFulfillment,
  assignCourier,
  dispatchFulfillment,
  recordCourierOutcome,
} from '../src/platform/orders/service.js';
import { orderQueue } from '../src/platform/orders/workspace.js';
import { createOrdersHttpHandlers } from '../src/platform/orders/http-orders.js';
import { convertOrderToSale } from '../src/platform/sales/service.js';
import { createPaymentMethod, issueInvoiceForSale } from '../src/platform/finance/service.js';
import { createPrescriptionRecord, startPrescriptionReview, decidePrescriptionReview } from '../src/platform/prescriptions/service.js';
import { updateStoreSettings } from '../src/platform/services/settings.js';
import { activateOrderPlan, readActiveOrderPlan } from '../src/platform/orders/plan.js';

const NOW = '2026-12-24T10:00:00.000Z';
const ORIGIN = 'https://pharmacy.example.test';

function setupBranch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-resp-'));
  const dbPath = join(dir, 'resp.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({
    dbPath,
    ownerName: 'مالك الصيدلية',
    ownerPhone: '+967770100001',
    branchName: 'الفرع الرئيسي',
    now: NOW,
  });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());

  const branchId = boot.branchId;
  const ownerId = boot.userId;

  function addStaff(name, phone, roleCode, targetBranchId = branchId) {
    const uid = randomUUID();
    db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(uid, name, phone, NOW, NOW);
    addBranchMember(db, { actorUserId: ownerId, branchId: targetBranchId, targetUserId: uid, requestId: randomUUID(), idempotencyKey: 'bm-' + uid.slice(0, 8), now: NOW });
    assignBranchRole(db, { actorUserId: ownerId, branchId: targetBranchId, targetUserId: uid, roleCode, requestId: randomUUID(), idempotencyKey: 'br-' + uid.slice(0, 8), now: NOW });
    return { userId: uid, name, roleCode };
  }

  const manager = addStaff('أحمد محمد', '+967770100002', 'branch_manager');
  const pharmacist = addStaff('خالد صالح', '+967770100003', 'pharmacist');
  const cashier = addStaff('عمر علي', '+967770100004', 'cashier');
  const courier = addStaff('سعيد حسن', '+967770100005', 'courier');

  const loc = createStockLocation(db, {
    actorUserId: ownerId, branchId, code: 'MAIN', name: 'المخزن', locationType: 'saleable',
    idempotencyKey: 'resp-loc-01', now: NOW,
  });
  function addProduct({ sku, name, requiresPrescription = false, qty = 30 }) {
    const p = createCatalogProduct(db, {
      actorUserId: ownerId, branchId, sku, name,
      baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required',
      requiresPrescription, now: NOW,
    });
    setBranchProductPrice(db, {
      actorUserId: ownerId, branchId, productId: p.id, productUnitId: p.baseProductUnitId,
      currencyCode: 'YER', amountMinor: '500', effectiveAt: NOW, idempotencyKey: 'price-' + sku, now: NOW,
    });
    const gr = createGoodsReceipt(db, {
      actorUserId: ownerId, branchId, receiptNumber: 'GR-' + sku, sourceType: 'opening',
      receivedAt: NOW, idempotencyKey: 'gr-' + sku, now: NOW,
    });
    addGoodsReceiptLine(db, {
      actorUserId: ownerId, branchId, receiptId: gr.id, productId: p.id, productUnitId: p.baseProductUnitId,
      quantityNumerator: qty, batchNumber: 'LOT-' + sku, expiryDate: '2027-06-01', locationId: loc.id,
      unitCostScaled: '2000000', idempotencyKey: 'grl-' + sku, now: NOW,
    });
    postGoodsReceipt(db, {
      actorUserId: ownerId, branchId, receiptId: gr.id, idempotencyKey: 'grp-' + sku, now: NOW,
    });
    return p;
  }

  function makeCustomer(name, phone) {
    return createManagedCustomer(db, {
      actorUserId: ownerId, branchId, displayName: name, phone,
      verificationNote: 'اختبار مسؤولية الطلب', idempotencyKey: 'cust-' + phone, now: NOW,
    });
  }

  function makeCustomerUser(name, phone) {
    const provisioned = createManagedCustomer(db, {
      actorUserId: ownerId, branchId, displayName: name, phone,
      verificationNote: 'عميل متجر تجريبي', requestId: randomUUID(), now: NOW,
    });
    return { userId: provisioned.userId, customerId: provisioned.customerId };
  }

  const bank = createPaymentMethod(db, {
    actorUserId: ownerId, branchId, code: 'BANK-RESP', name: 'تحويل بنكي', methodType: 'bank_transfer',
    idempotencyKey: 'pm-resp-01', now: NOW,
  });

  return { db, branchId, ownerId, manager, pharmacist, cashier, courier, addStaff, addProduct, makeCustomer, makeCustomerUser, bank };
}

test('full order lifecycle computes exact approver, acceptance note, and next responsible branch staff at every stage', t => {
  const f = setupBranch(t);
  const prod = f.addProduct({ sku: 'RESP-001', name: 'باراسيتامول 500' });
  const customer = f.makeCustomer('عميل تجريبي', '777200001');

  const created = createOrder(f.db, {
    actorUserId: f.cashier.userId,
    branchId: f.branchId,
    channel: 'manual',
    customerId: customer.id,
    deliveryMethod: 'delivery',
    currencyCode: 'YER',
    contactName: 'عميل تجريبي',
    contactPhone: '777200001',
    deliveryAddress: 'صنعاء',
    deliveryNotes: 'ملاحظة العميل الأصلية',
    lines: [{ productId: prod.id, productUnitId: prod.baseProductUnitId, quantityNumerator: 2, quantityDenominator: 1 }],
    idempotencyKey: 'resp-order-1',
    now: NOW,
  });
  assert.equal(created.status, 'under_review');

  // 1) Under review: awaiting management approval (branch_manager first, then owner); afterAccept previews pharmacist.
  const underReview = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.ok(underReview.responsibility);
  assert.equal(underReview.responsibility.accepted, false);
  assert.equal(underReview.responsibility.awaitingApproval, true);
  assert.equal(underReview.responsibility.next.stepCode, 'order_approval');
  assert.equal(underReview.responsibility.next.requiresApproval, true);
  assert.deepEqual(
    underReview.responsibility.next.people.map(p => p.displayName),
    ['أحمد محمد', 'مالك الصيدلية'],
  );
  assert.equal(underReview.responsibility.afterAccept.actionLabel, 'بدء تجهيز الطلب');
  assert.deepEqual(
    underReview.responsibility.afterAccept.people.map(p => `${p.displayName}:${p.roleLabel}`),
    ['خالد صالح:صيدلي', 'أحمد محمد:مدير الفرع'],
  );

  // Queue exposes the same responsibility & queueSummary for staff.
  const qBefore = orderQueue(f.db, { branchId: f.branchId, userId: f.manager.userId, courier: false, query: {} });
  assert.equal(qBefore.rows[0].responsibility.next.stepCode, 'order_approval');
  assert.match(qBefore.rows[0].responsibility.queueSummary, /بانتظار الموافقة/);

  // 2) Accept by branch_manager WITH an optional acceptance note.
  const accepted = acceptOrder(f.db, {
    actorUserId: f.manager.userId,
    branchId: f.branchId,
    orderId: created.id,
    note: 'الأولوية للتجهيز السريع',
    idempotencyKey: 'resp-accept-1',
    now: NOW,
  });
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.note, 'الأولوية للتجهيز السريع');

  // Idempotency: same key & same note replays; mismatched note conflicts.
  const replayed = acceptOrder(f.db, {
    actorUserId: f.manager.userId,
    branchId: f.branchId,
    orderId: created.id,
    note: 'الأولوية للتجهيز السريع',
    idempotencyKey: 'resp-accept-1',
    now: NOW,
  });
  assert.deepEqual(replayed, accepted);
  assert.throws(
    () => acceptOrder(f.db, {
      actorUserId: f.manager.userId,
      branchId: f.branchId,
      orderId: created.id,
      note: 'ملاحظة مختلفة',
      idempotencyKey: 'resp-accept-1',
      now: NOW,
    }),
    /different request/,
  );

  // Order delivery_notes remains strictly immutable customer note; responsibility shows approver, acceptance note, and pharmacist as next!
  const afterAccept = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(afterAccept.delivery_notes, 'ملاحظة العميل الأصلية');
  assert.equal(afterAccept.responsibility.accepted, true);
  assert.equal(afterAccept.responsibility.awaitingApproval, false);
  assert.equal(afterAccept.responsibility.decisionBy.displayName, 'أحمد محمد');
  assert.equal(afterAccept.responsibility.decisionBy.roleLabel, 'مدير الفرع');
  assert.equal(afterAccept.responsibility.decisionBy.note, 'الأولوية للتجهيز السريع');
  assert.equal(afterAccept.responsibility.next.stepCode, 'fulfillment_prepare');
  assert.equal(afterAccept.responsibility.next.actionLabel, 'بدء تجهيز الطلب');
  assert.deepEqual(
    afterAccept.responsibility.next.people.map(p => `${p.displayName}:${p.roleLabel}`),
    ['خالد صالح:صيدلي', 'أحمد محمد:مدير الفرع'],
  );
  assert.match(afterAccept.responsibility.noteSummary, /أحمد محمد \(مدير الفرع\)/);
  assert.match(afterAccept.responsibility.noteSummary, /خالد صالح \(صيدلي\)/);
  assert.equal(afterAccept.events.find(e => e.eventType === 'accepted').actorName, 'أحمد محمد');
  assert.equal(afterAccept.events.find(e => e.eventType === 'accepted').actorRoleLabel, 'مدير الفرع');

  // Queue immediately reflects who accepted and who is next.
  const qAfter = orderQueue(f.db, { branchId: f.branchId, userId: f.manager.userId, courier: false, query: {} });
  assert.match(qAfter.rows[0].responsibility.queueSummary, /تم القبول: أحمد محمد/);
  assert.match(qAfter.rows[0].responsibility.queueSummary, /خالد صالح/);

  // 3) Preparing -> next is confirm ready (pharmacist / branch manager)
  prepareFulfillment(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, fulfillmentId: accepted.fulfillmentId, idempotencyKey: 'resp-prep-1', now: NOW });
  const preparing = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.pharmacist.userId, now: NOW });
  assert.equal(preparing.responsibility.next.stepCode, 'fulfillment_ready');
  assert.deepEqual(preparing.responsibility.next.people.map(p => p.displayName), ['خالد صالح', 'أحمد محمد']);

  // 4) Ready (before POS conversion/invoice) -> next is POS convert-to-sale (cashier / branch manager)
  readyFulfillment(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, fulfillmentId: accepted.fulfillmentId, idempotencyKey: 'resp-ready-1', now: NOW });
  const readyUnsettled = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.cashier.userId, now: NOW });
  assert.equal(readyUnsettled.responsibility.next.stepCode, 'pos_convert_sale');
  assert.deepEqual(readyUnsettled.responsibility.next.people.map(p => `${p.displayName}:${p.roleLabel}`), ['عمر علي:كاشير', 'أحمد محمد:مدير الفرع']);

  // 5) Converted to sale & settled invoice -> next is assign courier (pharmacist/dispatch)
  const sale = convertOrderToSale(f.db, { actorUserId: f.cashier.userId, branchId: f.branchId, orderId: created.id, idempotencyKey: 'resp-sale-1', now: NOW });
  issueInvoiceForSale(f.db, {
    actorUserId: f.cashier.userId, branchId: f.branchId, saleId: sale.id,
    payments: [{ paymentMethodId: f.bank.id, amountMinor: sale.totalMinor }],
    idempotencyKey: 'resp-inv-1', now: NOW,
  });
  const readyForCourier = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(readyForCourier.responsibility.next.stepCode, 'assign_courier');

  // 6) Courier assigned -> next is dispatch then assigned courier
  assignCourier(f.db, {
    actorUserId: f.pharmacist.userId, branchId: f.branchId, fulfillmentId: accepted.fulfillmentId,
    courierUserId: f.courier.userId, idempotencyKey: 'resp-assign-1', now: NOW,
  });
  const assignedOrder = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(assignedOrder.responsibility.next.stepCode, 'dispatch_or_handover');
  assert.equal(assignedOrder.responsibility.next.followUp.people[0].displayName, 'سعيد حسن');

  // 7) Dispatched -> next is assigned courier delivery
  dispatchFulfillment(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, fulfillmentId: accepted.fulfillmentId, idempotencyKey: 'resp-disp-1', now: NOW });
  const dispatched = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(dispatched.responsibility.next.stepCode, 'courier_delivery');
  assert.deepEqual(dispatched.responsibility.next.people.map(p => `${p.displayName}:${p.roleLabel}`), ['سعيد حسن:مندوب توصيل']);

  // 8) Delivered -> completed by courier
  recordCourierOutcome(f.db, { actorUserId: f.courier.userId, branchId: f.branchId, fulfillmentId: accepted.fulfillmentId, outcome: 'delivered', idempotencyKey: 'resp-deliv-1', now: NOW });
  const delivered = getOrder(f.db, { branchId: f.branchId, orderId: created.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(delivered.responsibility.next.stepCode, 'completed');
  assert.equal(delivered.responsibility.completedBy.displayName, 'سعيد حسن');
});

test('Rx order tracks sequential pharmacist prescription approval then management order approval then fulfillment', t => {
  const f = setupBranch(t);
  const rxProd = f.addProduct({ sku: 'RESP-RX', name: 'أموكسيسيلين 500', requiresPrescription: true });
  setStorefrontSettings(f.db, { actorUserId: f.ownerId, branchId: f.branchId, isEnabled: true, defaultCurrencyCode: 'YER', allowPickup: true, allowDelivery: true, now: NOW });
  setStorefrontProductVisibility(f.db, { actorUserId: f.ownerId, branchId: f.branchId, productId: rxProd.id, isVisible: true, now: NOW });
  const cust = f.makeCustomerUser('مريض تجريبي', '+967770100099');

  const order = createStorefrontOrder(f.db, {
    actorUserId: cust.userId, branchId: f.branchId, deliveryMethod: 'pickup',
    lines: [{ productId: rxProd.id, productUnitId: rxProd.baseProductUnitId, quantityNumerator: 1, quantityDenominator: 1 }],
    idempotencyKey: 'resp-rx-order-1', now: NOW,
  });
  assert.equal(order.status, 'under_review');

  // Pending Rx: pharmacist first, then management approval
  const beforeRx = getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(beforeRx.responsibility.rxPending, true);
  assert.equal(beforeRx.responsibility.next.stepCode, 'prescription_review');
  // Prescription approval also needs the pharmacist role on the server, so the
  // branch manager (permission only) must never be advertised here.
  assert.deepEqual(beforeRx.responsibility.next.people.map(p => p.displayName), ['خالد صالح']);
  assert.equal(beforeRx.responsibility.next.roleLabel, 'صيدلي');
  assert.equal(beforeRx.responsibility.next.followUp.actionLabel, 'الموافقة على الطلب وقبوله');
  assert.deepEqual(beforeRx.responsibility.next.followUp.people.map(p => p.displayName), ['أحمد محمد', 'مالك الصيدلية']);

  // Upload and approve prescription by pharmacist
  const rxRec = createPrescriptionRecord(f.db, {
    userId: cust.userId, orderId: order.id, storageKey: 'rx/test-key',
    mimeType: 'image/png', sizeBytes: 100, contentHash: 'a'.repeat(64),
    idempotencyKey: 'rx-rec-001', now: NOW,
  });
  startPrescriptionReview(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, prescriptionId: rxRec.prescription.id, now: NOW });
  decidePrescriptionReview(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, prescriptionId: rxRec.prescription.id, decision: 'approved', note: 'الوصفة سارية', now: NOW });

  // After Rx approval: waiting for management approval
  const afterRx = getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(afterRx.responsibility.rxPending, false);
  assert.equal(afterRx.responsibility.prescriptionApprovedBy.displayName, 'خالد صالح');
  assert.equal(afterRx.responsibility.prescriptionApprovedBy.note, 'الوصفة سارية');
  assert.equal(afterRx.responsibility.next.stepCode, 'order_approval');
  assert.deepEqual(afterRx.responsibility.next.people.map(p => p.displayName), ['أحمد محمد', 'مالك الصيدلية']);

  // Manager accepts Rx order -> ready pickup test after settle
  const acc = acceptOrder(f.db, { actorUserId: f.manager.userId, branchId: f.branchId, orderId: order.id, idempotencyKey: 'resp-rx-acc-1', now: NOW });
  const acceptedRx = getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(acceptedRx.responsibility.prescriptionApprovedBy.displayName, 'خالد صالح');
  assert.equal(acceptedRx.responsibility.decisionBy.displayName, 'أحمد محمد');
  assert.equal(acceptedRx.responsibility.next.stepCode, 'fulfillment_prepare');

  // Move to ready + settle -> pickup collection responsible
  prepareFulfillment(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, fulfillmentId: acc.fulfillmentId, idempotencyKey: 'resp-rx-prep', now: NOW });
  readyFulfillment(f.db, { actorUserId: f.pharmacist.userId, branchId: f.branchId, fulfillmentId: acc.fulfillmentId, idempotencyKey: 'resp-rx-ready', now: NOW });
  const sale = convertOrderToSale(f.db, { actorUserId: f.cashier.userId, branchId: f.branchId, orderId: order.id, idempotencyKey: 'resp-rx-sale', now: NOW });
  issueInvoiceForSale(f.db, {
    actorUserId: f.cashier.userId, branchId: f.branchId, saleId: sale.id,
    payments: [{ paymentMethodId: f.bank.id, amountMinor: sale.totalMinor }],
    idempotencyKey: 'resp-rx-inv', now: NOW,
  });
  const pickupReady = getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.manager.userId, now: NOW });
  assert.equal(pickupReady.responsibility.next.stepCode, 'dispatch_or_handover');
  assert.match(pickupReady.responsibility.next.actionLabel, /استلام العميل/);

  // Customer self-order NEVER leaks internal staff names or responsibility!
  const selfList = listCustomerSelfOrders(f.db, { userId: cust.userId });
  const selfDetail = getCustomerSelfOrder(f.db, { userId: cust.userId, orderId: order.id });
  assert.equal(selfList[0].responsibility, undefined);
  assert.equal(selfDetail.responsibility, undefined);
  assert.equal(JSON.stringify(selfList).includes('خالد صالح'), false);
  assert.equal(JSON.stringify(selfDetail).includes('أحمد محمد'), false);
});

test('enforces branch isolation, excludes deactivated staff, protects couriers, and supports auto_standard', async t => {
  const f = setupBranch(t);
  const prod = f.addProduct({ sku: 'ISO-001', name: 'فيتامين سي' });
  const customer = f.makeCustomer('عميل فرع 1', '777200111');

  // Create a second branch with its own pharmacist and manager — must NEVER leak into branch 1.
  const branchB = randomUUID();
  f.db.prepare("INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,'BR-2','فرع 2',0,1,?,?)").run(branchB, NOW, NOW);
  f.db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(branchB, f.ownerId, NOW, f.ownerId);
  const otherPharmacist = f.addStaff('صيدلي فرع 2', '+967770100222', 'pharmacist', branchB);
  const otherManager = f.addStaff('مدير فرع 2', '+967770100223', 'branch_manager', branchB);

  const order = createOrder(f.db, {
    actorUserId: f.ownerId, branchId: f.branchId, channel: 'manual', customerId: customer.id,
    deliveryMethod: 'pickup', currencyCode: 'YER', contactName: 'عميل فرع 1', contactPhone: '777200111',
    lines: [{ productId: prod.id, productUnitId: prod.baseProductUnitId, quantityNumerator: 1, quantityDenominator: 1 }],
    idempotencyKey: 'iso-order-1', now: NOW,
  });
  const detail = getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.ownerId, now: NOW });
  const names = detail.responsibility.next.people.map(p => p.displayName);
  assert.equal(names.includes(otherPharmacist.name), false);
  assert.equal(names.includes(otherManager.name), false);

  // Deactivate branch 1 pharmacist -> next responsible falls back cleanly to remaining active branch staff (manager/owner).
  f.db.prepare('UPDATE branch_users SET is_active=0 WHERE branch_id=? AND user_id=?').run(f.branchId, f.pharmacist.userId);
  acceptOrder(f.db, { actorUserId: f.ownerId, branchId: f.branchId, orderId: order.id, idempotencyKey: 'iso-acc-1', now: NOW });
  const afterDeact = getOrder(f.db, { branchId: f.branchId, orderId: order.id, workspace: true, viewerUserId: f.ownerId, now: NOW });
  assert.equal(afterDeact.responsibility.next.people.some(p => p.displayName === 'خالد صالح'), false);
  assert.equal(afterDeact.responsibility.next.people.some(p => p.displayName === 'أحمد محمد'), true);

  // Courier queue NEVER leaks responsibility or internal staff info.
  const courierQueue = orderQueue(f.db, { branchId: f.branchId, userId: f.courier.userId, courier: true, query: {} });
  assert.equal(courierQueue.rows.every(r => !('responsibility' in r)), true);

  // Courier cannot call GET /api/v1/orders/:id (403 FORBIDDEN).
  const ordersHandler = createOrdersHttpHandlers(f.db, { allowedOrigins: [ORIGIN], clock: () => new Date(NOW) });
  const courierSession = createSession(f.db, { userId: f.courier.userId, now: NOW });
  const forbidden = await checkForbidden(ordersHandler, order.id, courierSession);
  assert.equal(forbidden, 403);

  // auto_standard auto-accepted order records autoAccepted=true and next responsible staff.
  const activePlan = readActiveOrderPlan(f.db);
  activateOrderPlan(f.db, {
    actorUserId: f.ownerId,
    plan: { ...activePlan.plan, orderApprovalPolicy: 'auto_standard' },
    expectedVersion: activePlan.version, confirm: true, now: NOW,
  });
  const autoOrder = createOrder(f.db, {
    actorUserId: f.ownerId, branchId: f.branchId, channel: 'manual', customerId: customer.id,
    deliveryMethod: 'pickup', currencyCode: 'YER', contactName: 'عميل آلي', contactPhone: '777200111',
    lines: [{ productId: prod.id, productUnitId: prod.baseProductUnitId, quantityNumerator: 1, quantityDenominator: 1 }],
    idempotencyKey: 'iso-auto-1', now: NOW,
  });
  assert.equal(autoOrder.status, 'accepted');
  const autoDetail = getOrder(f.db, { branchId: f.branchId, orderId: autoOrder.id, workspace: true, viewerUserId: f.ownerId, now: NOW });
  assert.equal(autoDetail.responsibility.decisionBy.autoAccepted, true);
  assert.equal(autoDetail.responsibility.next.stepCode, 'fulfillment_prepare');
  assert.match(autoDetail.responsibility.noteSummary, /تلقائيًا/);
});

async function checkForbidden(handler, orderId, session) {
  const res = await handler({
    method: 'GET',
    path: '/api/v1/orders/' + orderId,
    headers: { origin: ORIGIN, cookie: '__Host-pharmacy_session=' + session.token },
    query: { workspace: '1' },
  });
  return res.status;
}

test('HTTP accept workspace endpoint returns updated responsibility and records optional acceptance note', async t => {
  const f = setupBranch(t);
  const prod = f.addProduct({ sku: 'HTTP-RESP-1', name: 'شراب سعال' });
  const customer = f.makeCustomer('عميل HTTP', '777200333');
  const order = createOrder(f.db, {
    actorUserId: f.ownerId, branchId: f.branchId, channel: 'manual', customerId: customer.id,
    deliveryMethod: 'pickup', currencyCode: 'YER', contactName: 'عميل HTTP', contactPhone: '777200333',
    lines: [{ productId: prod.id, productUnitId: prod.baseProductUnitId, quantityNumerator: 1, quantityDenominator: 1 }],
    idempotencyKey: 'http-resp-create-1', now: NOW,
  });

  const handler = createOrdersHttpHandlers(f.db, { allowedOrigins: [ORIGIN], clock: () => new Date(NOW) });
  const mgrSession = createSession(f.db, { userId: f.manager.userId, now: NOW });
  const headers = {
    origin: ORIGIN,
    cookie: '__Host-pharmacy_session=' + mgrSession.token,
    'x-csrf-token': mgrSession.csrfToken,
    'idempotency-key': 'http-resp-accept-1',
  };

  const res = await handler({
    method: 'POST',
    path: '/api/v1/orders/' + order.id + '/accept',
    headers,
    body: { note: 'يرجى مراجعة الصيدلي قبل التسليم' },
    query: { workspace: '1' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.result.status, 'accepted');
  assert.equal(res.body.result.responsibility.decisionBy.displayName, 'أحمد محمد');
  assert.equal(res.body.result.responsibility.decisionBy.note, 'يرجى مراجعة الصيدلي قبل التسليم');
  assert.equal(res.body.result.responsibility.next.actionLabel, 'بدء تجهيز الطلب');
  assert.equal(res.body.result.responsibility.next.people[0].displayName, 'خالد صالح');

  // Non-workspace detail still keeps hold undefined while exposing responsibility for /operations.html
  const plainDetail = await handler({
    method: 'GET',
    path: '/api/v1/orders/' + order.id,
    headers: { origin: ORIGIN, cookie: headers.cookie },
  });
  assert.equal(plainDetail.status, 200);
  assert.equal(plainDetail.body.order.hold, undefined);
  assert.equal(plainDetail.body.order.responsibility.decisionBy.displayName, 'أحمد محمد');
});
