// Additional data for an isolated, freshly created comprehensive demo database.
// Commands execute under seed-demo.mjs's encompassing transaction/savepoints.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createBranch } from './src/platform/admin/branches-admin.js';
import { appendAuditEvent } from './src/platform/services/audit.js';
import { createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt, adjustStock } from './src/platform/inventory/service.js';
import { setBranchProductPrice } from './src/platform/catalog/service.js';
import { setStorefrontSettings, setStorefrontProductVisibility } from './src/platform/storefront/service.js';
import { createStorefrontOrder, reviewOrder, acceptOrder, prepareFulfillment, readyFulfillment,
  assignCourier, dispatchFulfillment, recordCourierOutcome } from './src/platform/orders/service.js';
import { createSale, postSale, convertOrderToSale } from './src/platform/sales/service.js';
import { createPaymentMethod, createCashbox, openCashShift, issueInvoiceForSale } from './src/platform/finance/service.js';
import { createTreatmentRequest, startTreatmentReview, sendTreatmentMessage } from './src/platform/treatment-requests/service.js';
import { createTreatmentMediaStore } from './src/platform/treatment-requests/media.js';
import { createCustomerSupportTicket, addStaffSupportMessage, addCustomerSupportMessage, updateSupportTicketStatus } from './src/platform/support/service.js';
import { registerEntity, decideEntityProfile } from './src/platform/entities/service.js';
import { createOffer, adminDecideOffer, setOfferPaused } from './src/platform/entities/offers.js';

const cmd = input => ({ ...input, requestId: randomUUID(), idempotencyKey: randomUUID() });
const time = (now, minutes) => new Date(Date.parse(now) + minutes * 60000).toISOString();

function postCashSale(db, { context, now, customerId, products, methodId, shiftId }) {
  const sale = createSale(db, { ...cmd({ ...context, now }), customerId,
    lines: [products[0], products[10]].map(item => ({ ...item, quantityNumerator: 1, quantityDenominator: 1 })) });
  postSale(db, { ...cmd({ ...context, now }), saleId: sale.id });
  issueInvoiceForSale(db, { ...cmd({ ...context, now }), saleId: sale.id,
    payments: [{ paymentMethodId: methodId, amountMinor: sale.totalMinor, cashShiftId: shiftId }] });
}

export function addTodayCashSale(db, { context, now, products, customer, cashier }) {
  const method = db.prepare("SELECT id FROM payment_methods WHERE branch_id=? AND code='demo-cash'").get(context.branchId);
  const shift = db.prepare("SELECT id FROM cash_shifts WHERE branch_id=? AND cashier_user_id=? AND status='open'")
    .get(context.branchId, cashier.userId);
  postCashSale(db, { context: { ...context, actorUserId: cashier.userId }, now, products,
    customerId: customer.customerId, methodId: method.id, shiftId: shift.id });
}

export async function addComprehensiveScenarios(db, { context, now, products, customer, extraCustomers,
  pharmacist, cashier, courier, demoPassword, storageDir, cleanup }) {
  const allCustomers = [customer, ...extraCustomers];
  const { actorUserId, branchId, now: start } = context;
  // The system owner may operate a branch only after explicit branch membership.
  const branch = createBranch(db, { actorUserId, code: 'SABAIN', name: 'فرع السبعين', now: start });
  const second = { ...context, branchId: branch.id };
  // Controlled bootstrap of a new branch; no member yet exists to grant access.
  db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
    .run(branch.id, actorUserId, start, actorUserId);
  appendAuditEvent(db, { actorUserId, branchId: branch.id, action: 'demo.branch_owner.assigned',
    entityType: 'branch_user', entityId: `${branch.id}:${actorUserId}`, requestId: randomUUID(), occurredAt: start });
  const location = createStockLocation(db, { ...cmd(second), code: 'SECOND', name: 'مخزن الفرع' });
  setStorefrontSettings(db, { ...second, isEnabled: true });
  const receipt = createGoodsReceipt(db, { ...cmd(second), receiptNumber: 'DEMO-SECOND-GR',
    sourceType: 'opening', receivedAt: start });
  for (const [index, price] of [[0, 650], [3, 2400], [10, 550]]) {
    const product = products[index];
    setBranchProductPrice(db, { ...cmd(second), ...product, currencyCode: 'YER', amountMinor: price * 100, effectiveAt: start });
    setStorefrontProductVisibility(db, { ...second, productId: product.productId, isVisible: true });
    addGoodsReceiptLine(db, { ...cmd(second), ...product, receiptId: receipt.id, quantityNumerator: 25,
      batchNumber: `DEMO-B2-${index}`, expiryDate: time(now, 200 * 1440).slice(0, 10), locationId: location.id,
      unitCostScaled: String(price * 700000) });
  }
  postGoodsReceipt(db, { ...cmd(second), receiptId: receipt.id });

  // An unposted receipt is a real pending document and does not change stock.
  const pending = createGoodsReceipt(db, { ...cmd(context), receiptNumber: 'DEMO-PENDING-GR',
    sourceType: 'supplier', sourceReference: 'DEMO-S1', receivedAt: start });
  const mainLocation = db.prepare('SELECT id FROM stock_locations WHERE branch_id=? AND code=?').get(branchId, 'DEMO-01');
  addGoodsReceiptLine(db, { ...cmd(context), ...products[0], receiptId: pending.id, quantityNumerator: 6,
    batchNumber: 'DEMO-PENDING-LOT', expiryDate: time(now, 120 * 1440).slice(0, 10),
    locationId: mainLocation.id, unitCostScaled: String(650 * 700000) });

  // A second batch of the same product makes FEFO ordering observable.
  const extraReceipt = createGoodsReceipt(db, { ...cmd(context), receiptNumber: 'DEMO-FEFO-GR',
    sourceType: 'opening', receivedAt: start });
  addGoodsReceiptLine(db, { ...cmd(context), ...products[0], receiptId: extraReceipt.id, quantityNumerator: 12,
    batchNumber: 'DEMO-FEFO-NEAR', expiryDate: time(now, 55 * 1440).slice(0, 10),
    locationId: mainLocation.id, unitCostScaled: String(650 * 700000) });
  postGoodsReceipt(db, { ...cmd(context), receiptId: extraReceipt.id });

  // Zero stock results from a posted, auditable adjustment, never a balance edit.
  const zero = db.prepare('SELECT batch_id,location_id,on_hand_base FROM inventory_balances WHERE branch_id=? AND product_id=?').get(branchId, products[4].productId);
  adjustStock(db, { ...cmd({ ...context, now }), batchId: zero.batch_id, locationId: zero.location_id,
    productId: products[4].productId, direction: 'loss', quantityBase: zero.on_hand_base, reason: 'تسوية تدريبية موثقة' });

  // Cash POS events across historical days, each posted via normal finance APIs.
  const cash = createPaymentMethod(db, { ...cmd(context), code: 'DEMO-CASH', name: 'نقد تجريبي', methodType: 'cash' });
  const box = createCashbox(db, { ...cmd(context), code: 'DEMO-BOX', name: 'صندوق تجريبي', currencyCode: 'YER' });
  const cashContext = { ...context, actorUserId: cashier.userId };
  const shift = openCashShift(db, { ...cmd(cashContext), cashboxId: box.id, openingFloatMinor: 0 });
  for (const day of [6, 2, 1]) {
    postCashSale(db, { context: cashContext, now: time(now, -day * 1440),
      customerId: allCustomers[day % allCustomers.length].customerId, products, methodId: cash.id, shiftId: shift.id });
  }

  // Additional orders intentionally exercise real state transitions and reservations.
  for (const [i, status] of ['submitted', 'under_review', 'preparing', 'ready', 'delivery_failed', 'submitted', 'ready'].entries()) {
    const buyer = allCustomers[i % allCustomers.length];
    const at = time(now, -110 + i * 4);
    const order = createStorefrontOrder(db, { ...cmd({ branchId, actorUserId: buyer.userId, now: at }),
      deliveryMethod: status === 'ready' ? 'pickup' : 'delivery',
      deliveryAddress: status === 'ready' ? null : 'عنوان تدريب افتراضي', lines: [products[10]] });
    if (status === 'submitted') continue;
    const step = delta => cmd({ ...context, orderId: order.id, now: time(at, delta) });
    reviewOrder(db, step(1));
    if (status === 'under_review') continue;
    const { fulfillmentId } = acceptOrder(db, { ...step(2), reservationTtlMs: 86400000 });
    prepareFulfillment(db, { ...step(3), fulfillmentId });
    if (status === 'preparing') continue;
    readyFulfillment(db, { ...step(4), fulfillmentId });
    if (status === 'ready') continue;
    const sale = convertOrderToSale(db, step(5));
    const bank = db.prepare("SELECT id FROM payment_methods WHERE branch_id=? AND code='demo-bank'").get(branchId);
    issueInvoiceForSale(db, { ...step(5), saleId: sale.id, payments: [{ paymentMethodId: bank.id, amountMinor: sale.totalMinor }] });
    assignCourier(db, { ...step(5), fulfillmentId, courierUserId: courier.userId });
    dispatchFulfillment(db, { ...step(6), fulfillmentId });
    recordCourierOutcome(db, { ...step(7), actorUserId: courier.userId, fulfillmentId,
      outcome: 'delivery_failed', reason: 'تعذر التسليم في سيناريو تدريبي' });
  }

  const media = createTreatmentMediaStore({ storageDir, publicDir: fileURLToPath(new URL('./public', import.meta.url)) });
  const attachment = await media.save({ mimeType: 'image/png', bytes: readFileSync(fileURLToPath(new URL('./fixtures/demo-prescription.png', import.meta.url))) });
  cleanup.push(() => media.remove(attachment.storageKey));
  for (let i = 0; i < 4; i++) {
    const buyer = allCustomers[i % allCustomers.length];
    const request = createTreatmentRequest(db, { userId: buyer.userId, idempotencyKey: randomUUID(), now,
      ...(i === 0 ? { requestType: 'prescription_image', attachment, patientNote: 'مرفق اصطناعي للتدريب فقط' }
        : { requestType: 'medicine_name', medicineName: `صنف تجريبي ${i}`, patientNote: 'طلب اختبار غير علاجي' }) }).request;
    if (i < 3) startTreatmentReview(db, { actorUserId: pharmacist.userId, branchId, requestId: request.id, now });
    sendTreatmentMessage(db, { requestId: request.id, actorUserId: buyer.userId, viewer: 'patient', body: 'رسالة عميل تجريبية.', now });
    sendTreatmentMessage(db, { requestId: request.id, actorUserId: pharmacist.userId, viewer: 'staff', body: 'رد تجريبي للمراجعة دون توصية علاجية.', now });
  }
  for (let i = 0; i < 3; i++) {
    const buyer = allCustomers[i];
    const { ticket } = createCustomerSupportTicket(db, { userId: buyer.userId, category: ['account', 'other', 'complaint'][i],
      subject: `تذكرة تجريبية ${i + 1}`, message: 'رسالة دعم اصطناعية للاختبار.', idempotencyKey: randomUUID(), now });
    addStaffSupportMessage(db, { actorUserId, branchId, ticketId: ticket.id, body: 'رد الدعم التجريبي.', now });
    if (i === 0) addCustomerSupportMessage(db, { userId: buyer.userId, ticketId: ticket.id, body: 'شكراً، متابعة تجريبية.', now });
    if (i === 2) updateSupportTicketStatus(db, { actorUserId, branchId, ticketId: ticket.id, status: 'closed', now });
  }
  const entities = [];
  for (const [i, name] of ['شركة الرعد للأدوية - تجريبي', 'شركة توريد تجريبية'].entries()) {
    const phone = `+96777090000${8 + i}`;
    const entity = await registerEntity(db, { categoryCode: 'company', ownerName: `مسؤول شركة تجريبي ${i + 1}`,
      phone, password: demoPassword, fields: { businessName: name, licenseNumber: `DEMO-${i + 1}` }, now });
    decideEntityProfile(db, { actorUserId, profileId: entity.profileId, decision: 'approve', note: 'اعتماد جهة تدريبية فقط', now });
    entities.push({ ...entity, phone, label: `حساب شركة ${i + 1}` });
  }
  for (let i = 0; i < 5; i++) {
    const entity = entities[i % 2];
    const offer = createOffer(db, { profileId: entity.profileId, title: `عرض تدريبي ${i + 1}`,
      description: 'عرض اصطناعي مخصص للاختبار', discountPercent: 10 + i,
      startsAt: time(now, -1440), endsAt: time(now, 30 * 1440), now });
    if (i < 3) adminDecideOffer(db, { actorUserId, offerId: offer.offerId, action: 'approve', note: 'اعتماد عرض تدريبي', now });
    if (i === 2) setOfferPaused(db, { profileId: entity.profileId, offerId: offer.offerId, action: 'pause', now });
  }
  return entities;
}
