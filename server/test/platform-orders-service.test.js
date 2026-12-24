import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createCatalogProduct } from '../src/platform/catalog/service.js';
import { setBranchProductPrice } from '../src/platform/catalog/service.js';
import { addProductUnitVersion } from '../src/platform/catalog/service.js';
import { createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt,listInventoryBalances,releaseStockReservation } from '../src/platform/inventory/service.js';
import { createCustomer,createCustomerAddress,listCustomerAddresses,createOrder,reviewOrder,acceptOrder,cancelOrder,getOrder,revalidateOrder,expireOrderReservations,prepareFulfillment,readyFulfillment,completePickup,assignCourier,dispatchFulfillment,recordCourierOutcome } from '../src/platform/orders/service.js';
import { createSale,postSale,convertOrderToSale,cancelSale,getSale } from '../src/platform/sales/service.js';
import { createExchangeRate,approveExchangeRate } from '../src/platform/accounting/fx.js';
import { getJournal } from '../src/platform/accounting/journal.js';
import { createPaymentMethod,createCashbox,openCashShift,closeCashShift,createCustomerAccount,createCreditOverride,issueInvoiceForSale,postInvoicePayment,getInvoice,getCashShift,getCustomerAccount,getPayment } from '../src/platform/finance/service.js';

const now='2026-06-01T00:00:00.000Z';
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m5-'));
  const dbPath=join(dir,'orders.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  return {db,...boot};
}
function stock(db,userId,branchId,productId,unitId,{quantity=20,batch='M5-LOT-1'}={}) {
  const location=createStockLocation(db,{actorUserId:userId,branchId,code:'MAIN',name:'المخزن',locationType:'saleable',
    idempotencyKey:'m5-stock-location-001',now});
  const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:'M5-GR-001',sourceType:'opening',
    receivedAt:now,idempotencyKey:'m5-stock-receipt-001',now});
  addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId,productUnitId:unitId,
    quantityNumerator:quantity,batchNumber:batch,expiryDate:'2027-01-01',locationId:location.id,
    unitCostScaled:'1500000',idempotencyKey:'m5-stock-line-001',now});
  postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,idempotencyKey:'m5-stock-post-001',now});
  return location;
}
function product(db,userId,branchId,sku='M5-ORDER-001') {
  return createCatalogProduct(db,{actorUserId:userId,branchId,sku,name:'دواء طلبات',baseUnitId:'unit-tablet',
    trackingPolicy:'batch_expiry_required',now});
}
function issuePaidInvoice(db,userId,branchId,sale,key) {
  const method=createPaymentMethod(db,{actorUserId:userId,branchId,code:'BANK-'+key.slice(-10),name:'تحويل بنكي',
    methodType:'bank_transfer',idempotencyKey:key+'-method',now});
  return issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,
    payments:[{paymentMethodId:method.id,amountMinor:sale.totalMinor}],idempotencyKey:key+'-invoice',now});
}
function order(db,userId,branchId,p,{quantity=5,key='m5-order-create-001'}={}) {
  return createOrder(db,{actorUserId:userId,branchId,channel:'manual',deliveryMethod:'delivery',currencyCode:'YER',
    contactName:'عميل الاختبار',contactPhone:'777123456',deliveryAddress:'صنعاء - شارع تجريبي',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:quantity,quantityDenominator:1}],
    idempotencyKey:key,now});
}

test('order submission is non-posting; acceptance reserves FEFO stock without reducing on-hand; cancellation releases once',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId);
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  const created=order(db,userId,branchId,p);
  assert.equal(created.status,'under_review');
  assert.equal(created.approvalRequired,true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n,0);
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-review-order-01',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-accept-order-01',now});
  assert.equal(accepted.status,'accepted');
  assert.equal(accepted.reservation.allocations[0].quantityBase,'5');
  const balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances[0].on_hand_base,'20');
  assert.equal(balances[0].reserved_base,'5');
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM fulfillments WHERE order_id=?').get(created.id).n,1);
  assert.deepEqual(acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-accept-order-01',now}),accepted);
  const cancelled=cancelOrder(db,{actorUserId:userId,branchId,orderId:created.id,reason:'طلب العميل الإلغاء',
    idempotencyKey:'m5-cancel-order-01',now});
  assert.equal(cancelled.status,'cancelled');
  const after=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(after[0].on_hand_base,'20');
  assert.equal(after[0].reserved_base,'0');
  assert.deepEqual(cancelOrder(db,{actorUserId:userId,branchId,orderId:created.id,reason:'طلب العميل الإلغاء',
    idempotencyKey:'m5-cancel-order-01',now}),cancelled);
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'cancelled');
});

test('insufficient eligible stock leaves an order under review and creates no reservation',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-ORDER-NOSTOCK');
  const created=order(db,userId,branchId,p,{quantity:2,key:'m5-order-no-stock'});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-review-no-stock',now});
  assert.throws(()=>acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,
    idempotencyKey:'m5-accept-no-stock',now}),/Insufficient eligible stock/);
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'under_review');
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n,0);
});

test('customer phone normalization deduplicates contacts and addresses remain snapshots',t=>{
  const {db,userId,branchId}=setup(t);
  const customer=createCustomer(db,{actorUserId:userId,branchId,displayName:'عميل أول',phone:'0777123456',
    idempotencyKey:'m5-customer-create-01',now});
  assert.equal(customer.phoneNormalized,'+967777123456');
  const duplicate=createCustomer(db,{actorUserId:userId,branchId,displayName:'اسم مختلف',phone:'+967777123456',
    idempotencyKey:'m5-customer-create-02',now});
  assert.equal(duplicate.id,customer.id);
  assert.equal(duplicate.duplicate,true);
  const address=createCustomerAddress(db,{actorUserId:userId,branchId,customerId:customer.id,label:'المنزل',
    contactName:'عميل أول',contactPhone:'777123456',addressText:'صنعاء',isDefault:true,
    idempotencyKey:'m5-customer-address-01',now});
  assert.equal(address.isDefault,true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_addresses WHERE customer_id=?').get(customer.id).n,1);
  assert.equal(listCustomerAddresses(db,{branchId,customerId:customer.id})[0].addressText,'صنعاء');
  createCustomerAddress(db,{actorUserId:userId,branchId,customerId:customer.id,label:'العمل',contactName:'عميل أول',
    contactPhone:'777123456',addressText:'شارع آخر',isDefault:true,idempotencyKey:'m5-customer-address-02',now});
  const savedAddresses=listCustomerAddresses(db,{branchId,customerId:customer.id});
  assert.equal(savedAddresses[0].addressText,'شارع آخر');
  assert.equal(savedAddresses[0].isDefault,true);
  assert.equal(savedAddresses[1].isDefault,false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='customer.address.default_cleared'").get().n,1);
  assert.equal(listCustomerAddresses(db,{branchId:'unlinked-branch',customerId:customer.id}),null);
});

test('order creation idempotency replays the same order and rejects a changed body',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-ORDER-IDEMPOTENT');
  const first=order(db,userId,branchId,p,{quantity:3,key:'m5-order-idem-01'});
  const replay=order(db,userId,branchId,p,{quantity:3,key:'m5-order-idem-01'});
  assert.equal(replay.id,first.id);
  assert.throws(()=>order(db,userId,branchId,p,{quantity:4,key:'m5-order-idem-01'}),/idempotency key/);
});

test('expired reservation moves order to revalidation and a new acceptance creates a new fulfillment revision',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-ORDER-EXPIRY');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  const created=order(db,userId,branchId,p,{quantity:3,key:'m5-expiry-create'});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-expiry-review',now});
  const first=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-expiry-accept-1',
    reservationTtlMs:60_000,now});
  releaseStockReservation(db,{actorUserId:userId,branchId,reservationId:first.reservation.id,
    idempotencyKey:'m5-expiry-preexpired',now:'2026-06-01T00:01:00.000Z',
    assertSourceAccess:({sourceType,sourceId})=>sourceType==='order'&&sourceId===created.id});
  const expired=expireOrderReservations(db,{actorUserId:userId,branchId,now:'2026-06-01T00:01:00.000Z'});
  assert.equal(expired.length,1);
  assert.equal(expired[0].status,'needs_revalidation');
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'needs_revalidation');
  const afterExpiry=listInventoryBalances(db,{branchId,productId:p.id,now:'2026-06-01T00:01:00.000Z'});
  assert.equal(afterExpiry[0].on_hand_base,'20');
  assert.equal(afterExpiry[0].reserved_base,'0');
  revalidateOrder(db,{actorUserId:userId,branchId,orderId:created.id,reason:'تأكيد توافر الطلب',
    idempotencyKey:'m5-expiry-revalidate',now:'2026-06-01T00:01:00.000Z'});
  const second=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-expiry-accept-2',
    reservationTtlMs:60_000,now:'2026-06-01T00:01:00.000Z'});
  assert.notEqual(second.fulfillmentId,first.fulfillmentId);
  assert.equal(db.prepare('SELECT max(revision_no) AS n FROM fulfillments WHERE order_id=?').get(created.id).n,2);
  assert.equal(db.prepare('SELECT status FROM fulfillments WHERE id=?').get(first.fulfillmentId).status,'cancelled');
});

test('pickup collection requires a paid invoice and does not issue stock twice',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-PICKUP-001');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'300',effectiveAt:now,idempotencyKey:'m7-pickup-price',now});
  const created=createOrder(db,{actorUserId:userId,branchId,channel:'counter',deliveryMethod:'pickup',currencyCode:'YER',
    contactName:'عميل الاستلام',contactPhone:'777123456',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m5-pickup-order-01',now});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-pickup-review-01',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-pickup-accept-01',now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-pickup-prepare-01',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-pickup-ready-01',now});
  const sale=convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m7-pickup-sale-convert',now});
  issuePaidInvoice(db,userId,branchId,sale,'m7-pickup-paid');
  const collected=completePickup(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,
    idempotencyKey:'m5-pickup-collect-01',now});
  assert.equal(collected.status,'delivered');
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'delivered');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(sale.id).n,1);
});

test('failed delivery releases courier assignment and requires explicit revalidation before a new fulfillment revision',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-DELIVERY-RETRY');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'350',effectiveAt:now,idempotencyKey:'m7-retry-price',now});
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('m5-retry-courier','Courier',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId,'m5-retry-courier',now,userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('m5-retry-courier-role','m5-retry-courier','role-courier',branchId,now,userId);
  const created=order(db,userId,branchId,p,{quantity:2,key:'m5-retry-order'});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-retry-review',now});
  const first=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-retry-accept-1',now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:first.fulfillmentId,idempotencyKey:'m5-retry-prepare',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:first.fulfillmentId,idempotencyKey:'m5-retry-ready',now});
  const sale=convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m7-retry-sale-convert',now});
  issuePaidInvoice(db,userId,branchId,sale,'m7-retry-paid');
  assignCourier(db,{actorUserId:userId,branchId,fulfillmentId:first.fulfillmentId,courierUserId:'m5-retry-courier',
    idempotencyKey:'m5-retry-assign',now});
  dispatchFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:first.fulfillmentId,idempotencyKey:'m5-retry-dispatch',now});
  recordCourierOutcome(db,{actorUserId:'m5-retry-courier',branchId,fulfillmentId:first.fulfillmentId,
    outcome:'delivery_failed',reason:'تعذر الوصول',idempotencyKey:'m5-retry-failed',now});
  assert.equal(db.prepare('SELECT revoked_at IS NOT NULL AS revoked FROM courier_assignments WHERE fulfillment_id=?').get(first.fulfillmentId).revoked,1);
  const reviewed=revalidateOrder(db,{actorUserId:userId,branchId,orderId:created.id,reason:'إعادة مراجعة التوصيل',
    idempotencyKey:'m5-retry-revalidate',now});
  assert.equal(reviewed.status,'under_review');
  assert.equal(db.prepare('SELECT status FROM fulfillments WHERE id=?').get(first.fulfillmentId).status,'cancelled');
  const second=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-retry-accept-2',now});
  assert.notEqual(second.fulfillmentId,first.fulfillmentId);
  assert.equal(db.prepare('SELECT max(revision_no) AS n FROM fulfillments WHERE order_id=?').get(created.id).n,2);
});

test('order quote snapshots are server-resolved and ignore client-supplied price fields',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-ORDER-PRICE');
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'1750',effectiveAt:now,idempotencyKey:'m5-branch-price-01',now});
  const created=createOrder(db,{actorUserId:userId,branchId,channel:'manual',deliveryMethod:'pickup',currencyCode:'YER',
    contactName:'عميل السعر',contactPhone:'777123456',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2,unitPriceMinor:1}],
    idempotencyKey:'m5-price-order-01',now});
  const saved=getOrder(db,{branchId,orderId:created.id});
  assert.equal(saved.lines[0].quotedUnitPriceMinor,'1750');
  assert.equal(saved.lines[0].priceSource,'branch');
  assert.equal(saved.lines[0].baseQuantity,'2');
});

test('expired ready fulfillment is cancelled and courier access revoked without permitting pre-invoice handover',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-DISPATCH-EXPIRY');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('m5-expiry-courier','Courier',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId,'m5-expiry-courier',now,userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('m5-expiry-courier-role','m5-expiry-courier','role-courier',branchId,now,userId);
  const created=order(db,userId,branchId,p,{quantity:2,key:'m5-dispatch-expiry-order'});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-dispatch-expiry-review',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-dispatch-expiry-accept',
    reservationTtlMs:60_000,now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-dispatch-expiry-prepare',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-dispatch-expiry-ready',now});
  assignCourier(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,courierUserId:'m5-expiry-courier',
    idempotencyKey:'m5-dispatch-expiry-assign',now});
  assert.throws(()=>dispatchFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-dispatch-expiry-dispatch',now}),/invoiced and settled posted sale is required/);
  releaseStockReservation(db,{actorUserId:userId,branchId,reservationId:accepted.reservation.id,
    idempotencyKey:'m5-dispatch-expiry-preexpired',now:'2026-06-01T00:01:00.000Z',
    assertSourceAccess:({sourceType,sourceId})=>sourceType==='order'&&sourceId===created.id});
  const expired=expireOrderReservations(db,{actorUserId:userId,branchId,now:'2026-06-01T00:01:00.000Z'});
  assert.equal(expired[0].status,'needs_revalidation');
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'needs_revalidation');
  assert.equal(db.prepare('SELECT status FROM fulfillments WHERE id=?').get(accepted.fulfillmentId).status,'cancelled');
  assert.equal(db.prepare('SELECT revoked_at IS NOT NULL AS revoked FROM courier_assignments WHERE fulfillment_id=?')
    .get(accepted.fulfillmentId).revoked,1);
});

test('dispatch is blocked when the reservation expired before fulfillment leaves the branch',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-EXPIRED-BEFORE-DISPATCH');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  const created=order(db,userId,branchId,p,{quantity:2,key:'m5-expired-dispatch-order'});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-expired-dispatch-review',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m5-expired-dispatch-accept',
    reservationTtlMs:60_000,now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-expired-dispatch-prepare',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m5-expired-dispatch-ready',now});
  const expiredAt='2026-06-01T00:01:00.000Z';
  releaseStockReservation(db,{actorUserId:userId,branchId,reservationId:accepted.reservation.id,
    idempotencyKey:'m5-expired-dispatch-preexpire',now:expiredAt,
    assertSourceAccess:({sourceType,sourceId})=>sourceType==='order'&&sourceId===created.id});
  assert.throws(()=>dispatchFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,
    idempotencyKey:'m5-expired-dispatch-attempt',now:expiredAt}),/invoiced and settled posted sale is required/);
  const result=expireOrderReservations(db,{actorUserId:userId,branchId,now:expiredAt});
  assert.equal(result[0].status,'needs_revalidation');
});

test('order line preserves exact product-unit conversion snapshot',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M5-ORDER-CONVERSION');
  const carton=addProductUnitVersion(db,{actorUserId:userId,branchId,productId:p.id,unitId:'unit-carton',
    numerator:100,denominator:1,effectiveAt:now,now});
  const created=createOrder(db,{actorUserId:userId,branchId,channel:'manual',deliveryMethod:'pickup',currencyCode:'YER',
    contactName:'عميل التحويل',contactPhone:'777123456',
    lines:[{productId:p.id,productUnitId:carton.id,quantityNumerator:2,quantityDenominator:1}],
    idempotencyKey:'m5-conversion-order-01',now});
  const saved=getOrder(db,{branchId,orderId:created.id});
  assert.equal(saved.lines[0].baseQuantity,'200');
  assert.equal(saved.lines[0].conversionNumerator,'100');
  assert.equal(saved.lines[0].conversionDenominator,'1');
  assert.equal(saved.lines[0].enteredQuantityNumerator,'2');
});

test('direct POS sale posts one immutable FEFO issue and replays idempotently',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-POS-001');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'250',effectiveAt:now,idempotencyKey:'m6-pos-price-001',now});
  const draft=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:5}],
    idempotencyKey:'m6-pos-create-001',now});
  assert.equal(draft.status,'draft');
  assert.equal(draft.totalMinor,'1250');
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'20');
  const posted=postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m6-pos-post-001',now});
  assert.equal(posted.status,'posted');
  assert.equal(posted.totalMinor,'1250');
  assert.equal(db.prepare("SELECT movement_type FROM stock_movements WHERE source_type='sale' AND source_id=?").get(draft.id).movement_type,'issue');
  assert.equal(db.prepare('SELECT count(*) AS n FROM sale_issues WHERE sale_id=?').get(draft.id).n,1);
  assert.equal(db.prepare('SELECT sum(quantity_base) AS n FROM sale_issue_lines WHERE sale_issue_id=?').get(posted.issueId).n,5);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'15');
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].reserved_base,'0');
  assert.deepEqual(postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m6-pos-post-001',now}),posted);
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(draft.id).n,1);
  assert.equal(getSale(db,{branchId,saleId:draft.id}).status,'posted');
  assert.throws(()=>db.prepare("UPDATE sales SET total_minor=1 WHERE id=?").run(draft.id),/posted sales are immutable/);
});

test('order conversion consumes the exact reservation and pickup does not issue stock twice',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-ORDER-CONVERT');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'300',effectiveAt:now,idempotencyKey:'m6-order-price-001',now});
  const created=createOrder(db,{actorUserId:userId,branchId,channel:'manual',deliveryMethod:'pickup',currencyCode:'YER',
    contactName:'عميل التحويل',contactPhone:'777123456',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:4}],
    idempotencyKey:'m6-order-create-001',now});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-order-review-001',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-order-accept-001',now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-order-prepare-001',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-order-ready-001',now});
  const converted=convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-order-convert-001',now});
  assert.equal(converted.status,'posted');
  assert.equal(converted.totalMinor,'1200');
  const pendingSale=getOrder(db,{branchId,orderId:created.id,workspace:true,now});
  assert.equal(pendingSale.sale.saleNumber,converted.saleNumber);
  assert.equal(pendingSale.sale.invoiceId,null);
  assert.equal(pendingSale.handoverReady,false);
  assert.equal(getSale(db,{branchId,saleId:converted.id}).source_order_number,created.orderNumber);
  assert.throws(()=>completePickup(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m7-order-collect-before-invoice',now}),/invoiced and settled/);
  const bankMethod=createPaymentMethod(db,{actorUserId:userId,branchId,code:'bank',name:'تحويل بنكي',methodType:'bank_transfer',idempotencyKey:'m7-order-bank-method',now});
  issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:converted.id,payments:[{paymentMethodId:bankMethod.id,amountMinor:converted.totalMinor}],
    idempotencyKey:'m7-order-invoice',now});
  const settledSaleLink=getOrder(db,{branchId,orderId:created.id,workspace:true,now}).sale;
  assert.equal(settledSaleLink.saleNumber,converted.saleNumber);
  assert.notEqual(settledSaleLink.invoiceId,null);
  assert.equal(settledSaleLink.settlementStatus,'paid');
  assert.equal(db.prepare('SELECT status FROM stock_reservations WHERE id=?').get(accepted.reservation.id).status,'consumed');
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'16');
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].reserved_base,'0');
  const collected=completePickup(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-order-collect-001',now});
  assert.equal(collected.status,'delivered');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(converted.id).n,1);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'16');
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'delivered');
  assert.equal(db.prepare("SELECT count(*) AS n FROM order_events WHERE order_id=? AND event_type='sale_converted'").get(created.id).n,1);
  assert.deepEqual(convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-order-convert-001',now}),converted);
});

test('order conversion carries checkout tax and delivery fee into the sale and invoice totals',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M7-ORDER-CHARGES');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'200',effectiveAt:now,idempotencyKey:'m7-charges-price-001',now});
  const created=createOrder(db,{actorUserId:userId,branchId,channel:'manual',deliveryMethod:'delivery',currencyCode:'YER',
    contactName:'عميل الرسوم',contactPhone:'777123456',deliveryAddress:'صنعاء',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:3}],
    idempotencyKey:'m7-charges-order-001',now});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m7-charges-review-001',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m7-charges-accept-001',now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m7-charges-prepare-001',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m7-charges-ready-001',now});
  // Storefront checkout charges approved by the customer (manual orders store 0).
  db.prepare('UPDATE orders SET tax_minor=60,delivery_fee_minor=50 WHERE id=?').run(created.id);
  const converted=convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m7-charges-convert-001',now});
  assert.equal(converted.status,'posted');
  assert.equal(converted.totalMinor,'710');
  const sale=getSale(db,{branchId,saleId:converted.id});
  assert.equal(sale.subtotal_minor,'600');
  assert.equal(sale.tax_minor,'60');
  assert.equal(sale.delivery_fee_minor,'50');
  assert.equal(sale.total_minor,'710');
  assert.equal(sale.lines[0].tax_minor,'60');
  assert.equal(sale.lines[0].line_total_minor,'660');
  const invoice=issuePaidInvoice(db,userId,branchId,converted,'m7-charges');
  assert.equal(invoice.totalMinor,'710');
  const doc=getInvoice(db,{branchId,invoiceId:invoice.id});
  assert.equal(doc.subtotal_minor,'600');
  assert.equal(doc.tax_minor,'60');
  assert.equal(doc.delivery_fee_minor,'50');
  assert.equal(doc.total_minor,'710');
  assert.equal(doc.settlement_status,'paid');
  const feeJournal=db.prepare(`SELECT jl.credit_base_minor AS credit,a.control_key AS control
    FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id AND a.branch_id=jl.branch_id
    JOIN journal_entries je ON je.id=jl.journal_entry_id AND je.branch_id=jl.branch_id
    WHERE je.source_type='invoice' AND je.source_id=? AND a.control_key IN ('sales_revenue','tax_payable','delivery_revenue')
    ORDER BY a.control_key`).all(invoice.id);
  assert.deepEqual(feeJournal.map(row=>({control:row.control,credit:String(row.credit)})),[
    {control:'delivery_revenue',credit:'50'},
    {control:'sales_revenue',credit:'600'},
    {control:'tax_payable',credit:'60'},
  ]);
});

test('POS post failure rolls back sale status, issue and inventory projection',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-POS-ROLLBACK');
  stock(db,userId,branchId,p.id,p.baseProductUnitId,{quantity:3});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'100',effectiveAt:now,idempotencyKey:'m6-rollback-price-001',now});
  const draft=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:5}],
    idempotencyKey:'m6-rollback-create-001',now});
  assert.throws(()=>postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m6-rollback-post-001',now}),/Insufficient eligible stock/);
  assert.equal(getSale(db,{branchId,saleId:draft.id}).status,'draft');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(draft.id).n,0);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'3');
});

test('direct POS FEFO allocation handles repeated product lines without double-allocating a batch',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-FEFO-MULTILINE');
  const location=stock(db,userId,branchId,p.id,p.baseProductUnitId,{quantity:5,batch:'M6-LATE-LOT'});
  const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:'M6-EARLY-GR',sourceType:'opening',
    receivedAt:now,idempotencyKey:'m6-fefo-receipt-02',now});
  addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId:p.id,productUnitId:p.baseProductUnitId,
    quantityNumerator:5,batchNumber:'M6-EARLY-LOT',expiryDate:'2026-12-01',locationId:location.id,
    unitCostScaled:'1700000',idempotencyKey:'m6-fefo-line-02',now});
  postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,idempotencyKey:'m6-fefo-post-02',now});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'100',effectiveAt:now,idempotencyKey:'m6-fefo-price-02',now});
  const draft=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:3},
      {productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:4}],
    idempotencyKey:'m6-fefo-sale-create',now});
  const posted=postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m6-fefo-sale-post',now});
  const early=db.prepare("SELECT id FROM batches WHERE branch_id=? AND product_id=? AND batch_number='M6-EARLY-LOT'").get(branchId,p.id).id;
  const late=db.prepare("SELECT id FROM batches WHERE branch_id=? AND product_id=? AND batch_number='M6-LATE-LOT'").get(branchId,p.id).id;
  assert.equal(db.prepare('SELECT sum(quantity_base) AS n FROM sale_issue_lines WHERE sale_issue_id=? AND batch_id=?').get(posted.issueId,early).n,5);
  assert.equal(db.prepare('SELECT sum(quantity_base) AS n FROM sale_issue_lines WHERE sale_issue_id=? AND batch_id=?').get(posted.issueId,late).n,2);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now}).reduce((sum,row)=>sum+Number(row.on_hand_base),0),3);
});

test('POS draft refuses posting after its effective price snapshot has expired',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-STALE-PRICE');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'100',effectiveAt:now,idempotencyKey:'m6-stale-price-01',now});
  const draft=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m6-stale-sale-create',now});
  const later='2026-06-01T00:01:00.000Z';
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'125',effectiveAt:later,idempotencyKey:'m6-stale-price-02',now:later});
  assert.throws(()=>postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m6-stale-sale-post',now:later}),
    /quoted price is no longer effective/);
  assert.equal(getSale(db,{branchId,saleId:draft.id}).status,'draft');
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now:later})[0].on_hand_base,'20');
});

test('two POS drafts competing for the final units cannot oversell stock',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-COMPETE');
  stock(db,userId,branchId,p.id,p.baseProductUnitId,{quantity:5});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'100',effectiveAt:now,idempotencyKey:'m6-compete-price',now});
  const first=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:4}],
    idempotencyKey:'m6-compete-sale-1',now});
  const second=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:4}],
    idempotencyKey:'m6-compete-sale-2',now});
  postSale(db,{actorUserId:userId,branchId,saleId:first.id,idempotencyKey:'m6-compete-post-1',now});
  assert.throws(()=>postSale(db,{actorUserId:userId,branchId,saleId:second.id,idempotencyKey:'m6-compete-post-2',now}),
    /Insufficient eligible stock/);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'1');
  assert.equal(getSale(db,{branchId,saleId:second.id}).status,'draft');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale'").get().n,1);
});

test('expired order reservation cannot convert to a sale and is later reconciled to revalidation',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-EXPIRED-CONVERSION');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'200',effectiveAt:now,idempotencyKey:'m6-expire-price',now});
  const created=createOrder(db,{actorUserId:userId,branchId,channel:'manual',deliveryMethod:'pickup',currencyCode:'YER',
    contactName:'عميل الحجز',contactPhone:'777123456',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m6-expire-order',now});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-expire-review',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-expire-accept',
    reservationTtlMs:60_000,now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-expire-prepare',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-expire-ready',now});
  const later='2026-06-01T00:02:00.000Z';
  assert.throws(()=>convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-expire-convert',now:later}),
    /active unexpired reservation/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales WHERE source_order_id=?').get(created.id).n,0);
  const expired=expireOrderReservations(db,{actorUserId:userId,branchId,now:later});
  assert.equal(expired[0].status,'needs_revalidation');
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now:later})[0].reserved_base,'0');
});

test('POS preserves exact carton-style unit snapshots and leaves the expected base-unit remainder',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-UNIT-SNAPSHOT');
  const strip=addProductUnitVersion(db,{actorUserId:userId,branchId,productId:p.id,unitId:'unit-strip',
    numerator:10,denominator:1,canPurchase:true,canSell:true,effectiveAt:now,idempotencyKey:'m6-unit-strip-version',now});
  stock(db,userId,branchId,p.id,p.baseProductUnitId,{quantity:1000,batch:'M6-UNIT-LOT'});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:strip.id,
    currencyCode:'YER',amountMinor:'1000',effectiveAt:now,idempotencyKey:'m6-unit-strip-price',now});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'120',effectiveAt:now,idempotencyKey:'m6-unit-tablet-price',now});
  const draft=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:strip.id,quantityNumerator:2},
      {productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:1}],
    idempotencyKey:'m6-unit-sale-create',now});
  assert.equal(draft.lines[0].baseQuantity,'20');
  assert.equal(draft.lines[1].baseQuantity,'1');
  assert.equal(draft.totalMinor,'2120');
  const posted=postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m6-unit-sale-post',now});
  assert.equal(posted.status,'posted');
  assert.equal(db.prepare('SELECT sum(quantity_base) AS n FROM sale_issue_lines WHERE sale_issue_id=?').get(posted.issueId).n,21);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'979');
  const saved=getSale(db,{branchId,saleId:draft.id});
  assert.equal(saved.lines[0].entered_quantity_numerator,'2');
  assert.equal(saved.lines[0].conversion_numerator,'10');
  assert.equal(saved.lines[0].base_quantity,'20');
});

test('delivery fulfillment can dispatch and complete after reservation has been converted to a posted sale',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-DELIVERY-CONVERT');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'450',effectiveAt:now,idempotencyKey:'m6-delivery-price',now});
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run('m6-sale-courier','Courier',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId,'m6-sale-courier',now,userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('m6-sale-courier-role','m6-sale-courier','role-courier',branchId,now,userId);
  const created=order(db,userId,branchId,p,{quantity:3,key:'m6-delivery-order-create'});
  reviewOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-delivery-order-review',now});
  const accepted=acceptOrder(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-delivery-order-accept',now});
  prepareFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-delivery-order-prepare',now});
  readyFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-delivery-order-ready',now});
  const sale=convertOrderToSale(db,{actorUserId:userId,branchId,orderId:created.id,idempotencyKey:'m6-delivery-order-convert',now});
  const bankMethod=createPaymentMethod(db,{actorUserId:userId,branchId,code:'bank',name:'تحويل بنكي',methodType:'bank_transfer',idempotencyKey:'m7-delivery-bank-method',now});
  issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,payments:[{paymentMethodId:bankMethod.id,amountMinor:sale.totalMinor}],
    idempotencyKey:'m7-delivery-invoice',now});
  assignCourier(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,courierUserId:'m6-sale-courier',
    idempotencyKey:'m6-delivery-order-assign',now});
  const dispatched=dispatchFulfillment(db,{actorUserId:userId,branchId,fulfillmentId:accepted.fulfillmentId,
    idempotencyKey:'m6-delivery-order-dispatch',now});
  assert.equal(dispatched.status,'dispatched');
  const delivered=recordCourierOutcome(db,{actorUserId:'m6-sale-courier',branchId,fulfillmentId:accepted.fulfillmentId,
    outcome:'delivered',idempotencyKey:'m6-delivery-order-delivered',now});
  assert.equal(delivered.status,'delivered');
  assert.equal(getOrder(db,{branchId,orderId:created.id}).status,'delivered');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(sale.id).n,1);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'17');
});

test('draft sale cancellation is audited and never changes inventory',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M6-CANCEL-DRAFT');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'150',effectiveAt:now,idempotencyKey:'m6-cancel-price',now});
  const draft=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m6-cancel-create',now});
  const cancelled=cancelSale(db,{actorUserId:userId,branchId,saleId:draft.id,reason:'ألغى العميل الطلب',
    idempotencyKey:'m6-cancel-command',now});
  assert.equal(cancelled.status,'cancelled');
  assert.equal(getSale(db,{branchId,saleId:draft.id}).status,'cancelled');
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='sales.sale.cancelled' AND entity_id=?").get(draft.id).n,1);
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].on_hand_base,'20');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(draft.id).n,0);
});

test('cash invoice payment reconciles through cashier shift ledger',t=>{
  const {db,userId,branchId}=setup(t);
  const p=product(db,userId,branchId,'M7-CASH-INVOICE');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'250',effectiveAt:now,idempotencyKey:'m7-cash-price',now});
  const sale=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m7-cash-sale-create',now});
  postSale(db,{actorUserId:userId,branchId,saleId:sale.id,idempotencyKey:'m7-cash-sale-post',now});
  const method=createPaymentMethod(db,{actorUserId:userId,branchId,code:'cash',name:'نقداً',methodType:'cash',
    idempotencyKey:'m7-cash-method',now});
  const box=createCashbox(db,{actorUserId:userId,branchId,code:'MAIN-CASH',name:'الصندوق الرئيسي',currencyCode:'YER',
    idempotencyKey:'m7-cashbox',now});
  const shift=openCashShift(db,{actorUserId:userId,branchId,cashboxId:box.id,openingFloatMinor:'1000',
    idempotencyKey:'m7-cash-shift-open',now});
  const issued=issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,
    payments:[{paymentMethodId:method.id,amountMinor:sale.totalMinor,cashShiftId:shift.id}],
    idempotencyKey:'m7-cash-invoice',now});
  assert.equal(issued.settlementStatus,'paid');
  assert.equal(issued.totalMinor,'500');
  const invoice=getInvoice(db,{branchId,invoiceId:issued.id});
  assert.equal(invoice.status,'issued');
  assert.equal(invoice.currency_minor_scale,2);
  assert.equal(invoice.payments.length,1);
  assert.equal(invoice.payments[0].status,'posted');
  const cash=getCashShift(db,{branchId,shiftId:shift.id});
  assert.equal(cash.reconciledCashMinor,'1500');
  const closed=closeCashShift(db,{actorUserId:userId,branchId,shiftId:shift.id,countedCashMinor:'1500',
    idempotencyKey:'m7-cash-shift-close',now});
  assert.equal(closed.status,'closed');
  assert.equal(closed.expectedCashMinor,'1500');
  assert.equal(closed.varianceMinor,'0');
  assert.equal(getCashShift(db,{branchId,shiftId:shift.id}).status,'closed');
  assert.throws(()=>db.prepare(`INSERT INTO cash_movements(id,branch_id,cashbox_id,cash_shift_id,movement_type,direction,amount_minor,source_type,source_id,actor_user_id,occurred_at)
    VALUES(?,?,?,?,'variance_in','in',?,'cash_shift',?,?,?)`).run('m7-after-close-movement',branchId,box.id,shift.id,1,shift.id,userId,now),/open shift/);
  const varianceShift=openCashShift(db,{actorUserId:userId,branchId,cashboxId:box.id,openingFloatMinor:'0',
    idempotencyKey:'m7-cash-variance-open',now});
  assert.throws(()=>closeCashShift(db,{actorUserId:userId,branchId,shiftId:varianceShift.id,countedCashMinor:'10',
    idempotencyKey:'m7-cash-variance-no-reason',now}),/reason is required/);
  const varianceClose=closeCashShift(db,{actorUserId:userId,branchId,shiftId:varianceShift.id,countedCashMinor:'10',
    reason:'فرق جرد موثق',idempotencyKey:'m7-cash-variance-close',now});
  assert.equal(varianceClose.varianceMinor,'10');
  assert.equal(getCashShift(db,{branchId,shiftId:varianceShift.id}).reconciledCashMinor,'10');
});

test('customer receivable ledger enforces credit limit and consumes one-use manager override',t=>{
  const {db,userId,branchId}=setup(t);
  const customer=createCustomer(db,{actorUserId:userId,branchId,displayName:'عميل آجل',phone:'777222333',idempotencyKey:'m7-credit-customer',now});
  const account=createCustomerAccount(db,{actorUserId:userId,branchId,customerId:customer.id,currencyCode:'YER',
    creditLimitMinor:'500',idempotencyKey:'m7-credit-account',now});
  const bankMethod=createPaymentMethod(db,{actorUserId:userId,branchId,code:'bank',name:'تحويل بنكي',methodType:'bank_transfer',
    idempotencyKey:'m7-credit-bank-method',now});
  const p=product(db,userId,branchId,'M7-CREDIT-001');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'200',effectiveAt:now,idempotencyKey:'m7-credit-price',now});
  const first=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',customerId:customer.id,
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m7-credit-sale-1',now});
  postSale(db,{actorUserId:userId,branchId,saleId:first.id,idempotencyKey:'m7-credit-post-1',now});
  const firstInvoice=issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:first.id,
    payments:[{paymentMethodId:bankMethod.id,amountMinor:'100'}],idempotencyKey:'m7-credit-invoice-1',now});
  assert.equal(firstInvoice.settlementStatus,'credit');
  assert.equal(firstInvoice.paidMinor,'100');
  assert.equal(firstInvoice.creditMinor,'300');
  assert.equal(getCustomerAccount(db,{branchId,accountId:account.id}).balanceMinor,'300');
  const second=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',customerId:customer.id,
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m7-credit-sale-2',now});
  postSale(db,{actorUserId:userId,branchId,saleId:second.id,idempotencyKey:'m7-credit-post-2',now});
  assert.throws(()=>issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:second.id,idempotencyKey:'m7-credit-invoice-denied',now}),
    /credit limit would be exceeded/);
  const override=createCreditOverride(db,{actorUserId:userId,branchId,saleId:second.id,accountId:account.id,
    approvedAmountMinor:'400',reason:'موافقة مدير الفرع',idempotencyKey:'m7-credit-override',now});
  const secondInvoice=issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:second.id,creditOverrideId:override.id,
    idempotencyKey:'m7-credit-invoice-approved',now});
  assert.equal(secondInvoice.creditMinor,'400');
  const saved=getCustomerAccount(db,{branchId,accountId:account.id});
  assert.equal(saved.balanceMinor,'700');
  assert.equal(saved.ledgerBalanceMinor,'700');
  assert.equal(saved.reconciles,true);
  assert.equal(db.prepare('SELECT used_at IS NOT NULL AS used FROM credit_limit_overrides WHERE id=?').get(override.id).used,1);
});

test('cash shift variance is explicit, manager-approved and reconciles to counted cash',t=>{
  const {db,userId,branchId}=setup(t);
  const box=createCashbox(db,{actorUserId:userId,branchId,code:'VARIANCE-BOX',name:'صندوق فرق',currencyCode:'YER',
    idempotencyKey:'m7-variance-box',now});
  const shift=openCashShift(db,{actorUserId:userId,branchId,cashboxId:box.id,openingFloatMinor:'1000',
    idempotencyKey:'m7-variance-open',now});
  const closed=closeCashShift(db,{actorUserId:userId,branchId,shiftId:shift.id,countedCashMinor:'900',
    reason:'فرق جرد موثق',idempotencyKey:'m7-variance-close',now});
  assert.equal(closed.expectedCashMinor,'1000');
  assert.equal(closed.countedCashMinor,'900');
  assert.equal(closed.varianceMinor,'-100');
  const saved=getCashShift(db,{branchId,shiftId:shift.id});
  assert.equal(saved.reconciledCashMinor,'900');
  assert.equal(saved.movements.filter(m=>m.movement_type==='variance_out').length,1);
  const varianceJournal=db.prepare("SELECT id FROM journal_entries WHERE branch_id=? AND source_type='cash_shift' AND source_id=? AND posting_kind='variance' AND status='posted'")
    .get(branchId,shift.id);
  assert.ok(varianceJournal);
  const journalTotals=db.prepare('SELECT SUM(debit_base_minor) AS debit,SUM(credit_base_minor) AS credit FROM journal_lines WHERE journal_entry_id=?')
    .get(varianceJournal.id);
  assert.equal(journalTotals.debit,journalTotals.credit);
  assert.ok(journalTotals.debit>0);
  assert.throws(()=>db.prepare('UPDATE cash_shifts SET counted_cash_minor=901 WHERE id=?').run(shift.id),/closed cash shifts are immutable/);
});

test('M8 maker-checker FX and cross-currency invoice collection post balanced journals and realized FX',t=>{
  const {db,userId,branchId}=setup(t);
  const approver='m8-fx-approver';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(approver,'FX Approver',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(branchId,approver,now,userId);
  const ownerRole=db.prepare("SELECT id FROM roles WHERE code='owner'").get().id;
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('m8-fx-approver-role',approver,ownerRole,branchId,now,userId);
  db.prepare("INSERT INTO currencies(code,name,minor_unit_scale,is_base,is_active) VALUES('USD','US Dollar',2,0,1)").run();
  db.prepare("INSERT INTO currencies(code,name,minor_unit_scale,is_base,is_active) VALUES('SAR','Saudi Riyal',2,0,1)").run();
  const usdRate=createExchangeRate(db,{actorUserId:userId,branchId,fromCurrency:'USD',toCurrency:'YER',
    rateScaled:'2500',rateScale:0,effectiveAt:now,source:'Approved test quote',idempotencyKey:'m8-fx-usd-create',now});
  const sarRate=createExchangeRate(db,{actorUserId:userId,branchId,fromCurrency:'SAR',toCurrency:'YER',
    rateScaled:'600',rateScale:0,effectiveAt:now,source:'Approved test quote',idempotencyKey:'m8-fx-sar-create',now});
  assert.throws(()=>approveExchangeRate(db,{actorUserId:userId,branchId,rateId:usdRate.id,idempotencyKey:'m8-fx-self-approve',now}),/cannot approve their own rate/);
  assert.equal(approveExchangeRate(db,{actorUserId:approver,branchId,rateId:usdRate.id,idempotencyKey:'m8-fx-usd-approve',now}).approvalStatus,'approved');
  assert.equal(approveExchangeRate(db,{actorUserId:approver,branchId,rateId:sarRate.id,idempotencyKey:'m8-fx-sar-approve',now}).approvalStatus,'approved');
  const customer=createCustomer(db,{actorUserId:userId,branchId,displayName:'عميل متعدد العملات',phone:'777456789',
    idempotencyKey:'m8-fx-customer',now});
  createCustomerAccount(db,{actorUserId:userId,branchId,customerId:customer.id,currencyCode:'USD',
    creditLimitMinor:'5000',idempotencyKey:'m8-fx-account',now});
  const p=product(db,userId,branchId,'M8-FX-001');
  stock(db,userId,branchId,p.id,p.baseProductUnitId);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'USD',amountMinor:'1000',effectiveAt:now,idempotencyKey:'m8-fx-price',now});
  const draft=createSale(db,{actorUserId:userId,branchId,customerId:customer.id,currencyCode:'USD',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:1}],
    idempotencyKey:'m8-fx-sale-create',now});
  const sale=postSale(db,{actorUserId:userId,branchId,saleId:draft.id,idempotencyKey:'m8-fx-sale-post',now});
  const invoice=issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,payments:[],
    idempotencyKey:'m8-fx-invoice-issue',now});
  assert.equal(invoice.totalBaseMinor,'2500000');
  const bank=createPaymentMethod(db,{actorUserId:userId,branchId,code:'M8-FX-BANK',name:'تحويل بنكي',
    methodType:'bank_transfer',idempotencyKey:'m8-fx-method',now});
  const payment=postInvoicePayment(db,{actorUserId:userId,branchId,invoiceId:invoice.id,paymentMethodId:bank.id,
    tenderCurrency:'SAR',amountMinor:'4167',allocatedInvoiceMinor:'1000',
    idempotencyKey:'m8-fx-collect',now});
  assert.equal(payment.outstandingMinor,'0');
  assert.equal(payment.realizedFxBaseMinor,'200');
  assert.equal(getInvoice(db,{branchId,invoiceId:invoice.id}).settlement_status,'paid');
  assert.equal(getCustomerAccount(db,{branchId,accountId:db.prepare('SELECT id FROM customer_accounts WHERE customer_id=? AND branch_id=?').get(customer.id,branchId).id}).balanceMinor,'0');
  const savedPayment=getPayment(db,{branchId,paymentId:payment.id});
  assert.equal(savedPayment.amount_base_minor,'2500200');
  assert.equal(savedPayment.allocations[0].realized_fx_base_minor,'200');
  const journals=db.prepare("SELECT id FROM journal_entries WHERE branch_id=? AND source_type IN ('invoice','payment') AND status='posted' ORDER BY created_at").all(branchId);
  assert.equal(journals.length,2);
  for(const journal of journals) {
    const totals=db.prepare('SELECT SUM(debit_base_minor) AS debit,SUM(credit_base_minor) AS credit FROM journal_lines WHERE journal_entry_id=?').get(journal.id);
    assert.equal(totals.debit,totals.credit);
    assert.ok(getJournal(db,{branchId,journalId:journal.id}));
  }
});
