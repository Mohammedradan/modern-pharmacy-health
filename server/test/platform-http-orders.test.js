import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCatalogProduct } from '../src/platform/catalog/service.js';
import { setBranchProductPrice } from '../src/platform/catalog/service.js';
import { createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt,listInventoryBalances } from '../src/platform/inventory/service.js';
import { createOrdersHttpHandlers } from '../src/platform/orders/http-orders.js';
import { createSalesHttpHandlers } from '../src/platform/sales/http-sales.js';
import { convertOrderToSale } from '../src/platform/sales/service.js';
import { hasPermission } from '../src/platform/services/authorization.js';
import { createPaymentMethod,issueInvoiceForSale } from '../src/platform/finance/service.js';

const now='2026-06-01T00:00:00.000Z';
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m5-http-'));
  const dbPath=join(dir,'orders-http.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const session=createSession(db,{userId:boot.userId,now});
  const errors=[];
  const handler=createOrdersHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now),
    onError:error=>errors.push(error)});
  const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
    'x-csrf-token':session.csrfToken,'idempotency-key':'m5-http-key-0001'};
  return {db,...boot,handler,headers,errors};
}
function addStock(db,userId,branchId,p) {
  const location=createStockLocation(db,{actorUserId:userId,branchId,code:'MAIN',name:'المخزن',locationType:'saleable',
    idempotencyKey:'m5-http-location-01',now});
  const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:'M5-HTTP-GR',sourceType:'opening',
    receivedAt:now,idempotencyKey:'m5-http-receipt-01',now});
  addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId:p.id,productUnitId:p.baseProductUnitId,
    quantityNumerator:20,batchNumber:'M5-HTTP-LOT',expiryDate:'2027-01-01',locationId:location.id,
    unitCostScaled:'1000000',idempotencyKey:'m5-http-line-01',now});
  postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,idempotencyKey:'m5-http-post-01',now});
}
test('orders HTTP API enforces session and resource scope, then runs a non-posting order lifecycle',async t=>{
  const {db,userId,branchId,handler,headers,errors}=setup(t);
  const anonymous=await handler({method:'POST',path:'/api/v1/orders',headers:{origin:headers.origin},body:{}});
  assert.equal(anonymous.status,401);
  const badCsrf=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'x-csrf-token':'wrong'},body:{}});
  assert.equal(badCsrf.status,403);
  const missing=await handler({method:'GET',path:'/api/v1/orders/not-owned',headers:{cookie:headers.cookie}});
  assert.equal(missing.status,404);
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M5-HTTP-001',name:'دواء HTTP',
    baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  addStock(db,userId,branchId,p);
  const customer=await handler({method:'POST',path:'/api/v1/customers',headers:{...headers,'idempotency-key':'m5-http-customer-01'},
    body:{displayName:'عميل HTTP',phone:'777123456'}});
  assert.equal(customer.status,201,errors.map(e=>e.stack||e.message).join('\\n'));
  const address=await handler({method:'POST',path:'/api/v1/customers/'+customer.body.customer.id+'/addresses',
    headers:{...headers,'idempotency-key':'m5-http-address-01'},body:{label:'المنزل',contactName:'عميل HTTP',
      contactPhone:'777123456',addressText:'صنعاء - الحي'} });
  assert.equal(address.status,201);
  const addresses=await handler({method:'GET',path:'/api/v1/customers/'+customer.body.customer.id+'/addresses',headers:{cookie:headers.cookie}});
  assert.equal(addresses.status,200);
  assert.equal(addresses.body.addresses[0].addressText,'صنعاء - الحي');
  const created=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'m5-http-order-0001'},
    body:{channel:'manual',customerId:customer.body.customer.id,deliveryMethod:'delivery',currencyCode:'YER',
      contactName:'عميل HTTP',contactPhone:'777123456',deliveryAddress:'صنعاء',
      lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:4,quantityDenominator:1}]}});
  assert.equal(created.status,201,errors.map(e=>e.stack||e.message).join('\\n'));
  const orderId=created.body.order.id;
  const replay=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'m5-http-order-0001'},
    body:{channel:'manual',customerId:customer.body.customer.id,deliveryMethod:'delivery',currencyCode:'YER',
      contactName:'عميل HTTP',contactPhone:'777123456',deliveryAddress:'صنعاء',
      lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:4,quantityDenominator:1}]}});
  assert.equal(replay.body.order.id,orderId);
  const detail=await handler({method:'GET',path:'/api/v1/orders/'+orderId,headers:{cookie:headers.cookie}});
  assert.equal(detail.status,200);
  assert.equal(detail.body.order.lines[0].baseQuantity,'4');
  assert.equal(detail.body.order.hold,undefined);
  const stale=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/review',
    headers:{...headers,'idempotency-key':'stale-branch-review'},body:{expectedBranchId:'other'}});
  assert.equal(stale.status,409);
  assert.equal(stale.body.error,'BRANCH_CHANGED');
  const reviewed=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/review',
    headers:{...headers,'idempotency-key':'m5-http-review-01'},body:{}});
  assert.equal(reviewed.status,200);
  const accepted=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/accept',
    headers:{...headers,'idempotency-key':'m5-http-accept-01'},body:{}});
  assert.equal(accepted.status,200,errors.map(e=>e.stack||e.message).join('\\n'));
  assert.equal(accepted.body.result.status,'accepted');
  const workspace=await handler({method:'GET',path:'/api/v1/orders/'+orderId,headers,query:{workspace:'1'}});
  assert.equal(workspace.body.order.hold.status,'active');
  assert.equal(workspace.body.order.handoverReady,false);
  assert.ok(workspace.body.order.lines[0].unit);
  const balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances[0].on_hand_base,'20');
  assert.equal(balances[0].reserved_base,'4');
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,1);
});

test('accepting an order beyond eligible stock is a named stock conflict, not a malformed request',async t=>{
  const {db,userId,branchId,handler,headers}=setup(t);
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M5-SHORT-001',name:'دواء النقص',
    baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  addStock(db,userId,branchId,p);
  const send=(path,key,body={})=>handler({method:'POST',path:'/api/v1/'+path,headers:{...headers,'idempotency-key':key},body});
  const customer=await send('customers','m5-short-customer',{displayName:'عميل النقص',phone:'777123499'});
  const line=quantityNumerator=>({productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator,quantityDenominator:1});
  const created=await send('orders','m5-short-order-01',{channel:'manual',customerId:customer.body.customer.id,
    deliveryMethod:'pickup',currencyCode:'YER',contactName:'عميل النقص',contactPhone:'777123499',lines:[line(25)]});
  assert.equal(created.status,201);
  const orderId=created.body.order.id;
  assert.equal((await send('orders/'+orderId+'/review','m5-short-review-01')).status,200);
  const short=await send('orders/'+orderId+'/accept','m5-short-accept-01');
  assert.equal(short.status,409);
  assert.equal(short.body.error,'INSUFFICIENT_STOCK');
  assert.match(short.body.message,/«دواء النقص»: المتاح 20 .+ والمطلوب 25 /);
  assert.equal(short.body.shortage.productId,p.id);
  assert.equal(short.body.shortage.availableQuantity,'20');
  assert.equal(short.body.shortage.requestedQuantity,'25');
  // The failed acceptance leaves neither a reservation nor a status change behind.
  assert.equal(listInventoryBalances(db,{branchId,productId:p.id,now})[0].reserved_base,'0');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(orderId).status,'under_review');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_reservations WHERE status='active'").get().n,0);
  // Genuinely malformed input is still reported as such.
  const invalid=await send('orders/'+orderId+'/accept','short');
  assert.equal(invalid.status,400);
  assert.equal(invalid.body.error,'INVALID_ORDER_REQUEST');
});

test('courier can see and update only an assigned delivery after dispatch',async t=>{
  const {db,userId,branchId,handler,headers,errors}=setup(t);
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M5-COURIER-001',name:'دواء توصيل',
    baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'400',effectiveAt:now,idempotencyKey:'m7-http-courier-price',now});
  addStock(db,userId,branchId,p);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('m5-courier-user','Courier',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId,'m5-courier-user',now,userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('m5-courier-role','m5-courier-user','role-courier',branchId,now,userId);
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('m5-unassigned-courier','Other Courier',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId,'m5-unassigned-courier',now,userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('m5-unassigned-courier-role','m5-unassigned-courier','role-courier',branchId,now,userId);
  const courierRoster=await handler({method:'GET',path:'/api/v1/couriers',headers});
  assert.equal(courierRoster.status,200);
  assert.deepEqual(courierRoster.body.couriers.map(c=>c.id).sort(),['m5-courier-user','m5-unassigned-courier']);
  const unassignedSession=createSession(db,{userId:'m5-unassigned-courier',now});
  const unassignedHeaders={origin:headers.origin,cookie:'__Host-pharmacy_session='+unassignedSession.token,
    'x-csrf-token':unassignedSession.csrfToken,'idempotency-key':'m5-unassigned-key-01'};
  const forbiddenRoster=await handler({method:'GET',path:'/api/v1/couriers',headers:{cookie:unassignedHeaders.cookie}});
  assert.equal(forbiddenRoster.status,403);
  const courierSession=createSession(db,{userId:'m5-courier-user',now});
  const courierHeaders={origin:headers.origin,cookie:'__Host-pharmacy_session='+courierSession.token,
    'x-csrf-token':courierSession.csrfToken,'idempotency-key':'m5-courier-key-0001'};
  const created=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'m5-courier-order-01'},
    body:{channel:'manual',deliveryMethod:'delivery',currencyCode:'YER',contactName:'مستلم',contactPhone:'777123456',
      deliveryAddress:'صنعاء',lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}]}});
  const orderId=created.body.order.id;
  await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/review',headers:{...headers,'idempotency-key':'m5-courier-review-01'},body:{}});
  const accepted=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/accept',headers:{...headers,'idempotency-key':'m5-courier-accept-01'},body:{}});
  const fulfillmentId=accepted.body.result.fulfillmentId;
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/prepare',headers:{...headers,'idempotency-key':'m5-courier-prepare-01'},body:{}});
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/ready',headers:{...headers,'idempotency-key':'m5-courier-ready-01'},body:{}});
  const sale=convertOrderToSale(db,{actorUserId:userId,branchId,orderId,idempotencyKey:'m7-http-courier-sale',now});
  const bank=createPaymentMethod(db,{actorUserId:userId,branchId,code:'BANK-HTTP-COURIER',name:'تحويل بنكي',methodType:'bank_transfer',idempotencyKey:'m7-http-courier-method',now});
  issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,payments:[{paymentMethodId:bank.id,amountMinor:sale.totalMinor}],idempotencyKey:'m7-http-courier-invoice',now});
  const assigned=await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/assign-courier',
    headers:{...headers,'idempotency-key':'m5-courier-assign-01'},body:{courierUserId:'m5-courier-user'}});
  assert.equal(assigned.status,200,errors.map(e=>e.stack||e.message).join('\\n'));
  const detailWithCourier=await handler({method:'GET',path:'/api/v1/orders/'+orderId,headers:{cookie:headers.cookie}});
  assert.equal(detailWithCourier.body.order.fulfillment.courierUserId,'m5-courier-user');
  assert.equal(detailWithCourier.body.order.fulfillment.courierName,'Courier');
  const assignments=await handler({method:'GET',path:'/api/v1/courier/assignments',headers:{cookie:courierHeaders.cookie}});
  assert.equal(assignments.status,200,JSON.stringify({body:assignments.body,errors:errors.map(e=>e.stack||e.message)}));
  assert.equal(assignments.body.assignments.length,1);
  const tasks=h=>handler({method:'GET',path:'/api/v1/courier/assignments',headers:h,query:{workspace:'1'}});
  assert.deepEqual((await tasks(unassignedHeaders)).body.counts,{});
  const mine=(await tasks(courierHeaders)).body;
  assert.deepEqual(mine.counts,{ready:1});
  assert.equal(mine.rows[0].id,fulfillmentId);
  assert.equal(mine.rows[0].address,'صنعاء');
  assert.equal(mine.rows[0].lines,undefined);
  assert.equal((await handler({method:'GET',path:'/api/v1/orders',headers:courierHeaders,query:{workspace:'1'}})).status,403);
  const paid=await handler({method:'GET',path:'/api/v1/orders/'+orderId,headers,query:{workspace:'1'}});
  assert.equal(paid.body.order.handoverReady,true);
  assert.equal(paid.body.order.hold.status,'consumed');
  const dispatch=await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/dispatch',
    headers:{...headers,'idempotency-key':'m5-courier-dispatch-01'},body:{}});
  assert.equal(dispatch.status,200);
  const unassignedAttempt=await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/deliver',
    headers:{...unassignedHeaders,'idempotency-key':'m5-unassigned-deliver-01'},body:{}});
  assert.equal(unassignedAttempt.status,404);
  const delivered=await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/deliver',
    headers:{...courierHeaders,'idempotency-key':'m5-courier-deliver-01'},body:{}});
  assert.equal(delivered.status,200,errors.map(e=>e.stack||e.message).join('\\n'));
  const replayed=await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/deliver',
    headers:{...courierHeaders,'idempotency-key':'m5-courier-deliver-01'},body:{}});
  assert.equal(replayed.status,200);
  assert.deepEqual(replayed.body.result,delivered.body.result);
  assert.equal((await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/deliver',
    headers:{...courierHeaders,'idempotency-key':'m5-courier-deliver-02'},body:{}})).status,404);
  assert.equal((await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/fail',
    headers:{...courierHeaders,'idempotency-key':'m5-courier-deliver-01'},body:{reason:'لا يجيب'}})).status,404);
  assert.equal((await handler({method:'POST',path:'/api/v1/fulfillments/'+fulfillmentId+'/deliver',
    headers:{...unassignedHeaders,'idempotency-key':'m5-courier-deliver-01'},body:{}})).status,404);
  const order=await handler({method:'GET',path:'/api/v1/orders/'+orderId,headers:{cookie:headers.cookie}});
  assert.equal(order.body.order.status,'delivered');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE source_type='sale' AND source_id=?").get(sale.id).n,1);
  const completedAssignments=await handler({method:'GET',path:'/api/v1/courier/assignments',headers:{cookie:courierHeaders.cookie}});
  assert.equal(completedAssignments.body.assignments.length,0);
  assert.equal((await tasks(courierHeaders)).body.total,0);
});

test('orders containing prescription-required products cannot be accepted before pharmacist approval',async t=>{
 const {db,userId,branchId,handler,headers}=setup(t);
 const product=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'RX-ORDER-001',name:'دواء بوصفة',
  baseUnitId:'unit-tablet',requiresPrescription:true,idempotencyKey:'rx-order-product-001',now});
 addStock(db,userId,branchId,product);
 const customer=await handler({method:'POST',path:'/api/v1/customers',headers:{...headers,'idempotency-key':'rx-order-customer-01'},
  body:{displayName:'عميل دواء بوصفة',phone:'777123461'}});
 assert.equal(customer.status,201);
 const created=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'rx-order-create-01'},
  body:{channel:'manual',customerId:customer.body.customer.id,deliveryMethod:'pickup',currencyCode:'YER',
   contactName:'عميل دواء بوصفة',contactPhone:'777123461',
   lines:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:1,quantityDenominator:1}]}});
 assert.equal(created.status,201);
 const orderId=created.body.order.id;
 db.prepare('UPDATE products SET requires_prescription=0 WHERE id=?').run(product.id);
 const detail=await handler({method:'GET',path:'/api/v1/orders/'+orderId,headers:{cookie:headers.cookie}});
 assert.equal(detail.body.order.lines[0].requiresPrescription,true);
 assert.equal(db.prepare('SELECT requires_prescription FROM order_lines WHERE order_id=?').get(orderId).requires_prescription,1);
 const reviewed=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/review',
  headers:{...headers,'idempotency-key':'rx-order-review-01'},body:{}});
 assert.equal(reviewed.status,200);
 const blocked=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/accept',
  headers:{...headers,'idempotency-key':'rx-order-accept-01'},body:{}});
 assert.equal(blocked.status,409);
 assert.match(blocked.body.message,/pharmacist-approved prescription/i);
 const pharmacistId='rx-order-pharmacist';
 db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(pharmacistId,'Pharmacist',now,now);
 db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(branchId,pharmacistId,now,userId);
 db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
  .run('rx-order-pharmacist-role',pharmacistId,'role-pharmacist',branchId,now,userId);
 db.prepare(`INSERT INTO prescriptions(id,branch_id,customer_id,order_id,storage_key,mime_type,size_bytes,status,
  submitted_by,submitted_at,reviewed_by,reviewed_at)
  VALUES('00000000-0000-4000-8000-000000000001',?,?,?,?,?,100,'approved',?,?,?,?)`)
  .run(branchId,customer.body.customer.id,orderId,'00000000-0000-4000-8000-000000000002','image/png',userId,now,pharmacistId,now);
 const accepted=await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/accept',
  headers:{...headers,'idempotency-key':'rx-order-accept-01'},body:{}});
 assert.equal(accepted.status,200);
 assert.equal(accepted.body.result.status,'accepted');
});

test('orders workspace paginates after filtering and counts the whole authorized queue',async t=>{
  const {db,userId,branchId,handler,headers}=setup(t);
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'QUEUE',name:'منتج اختبار',
    baseUnitId:'unit-tablet',idempotencyKey:'queue-product',now});
  for(let i=0;i<13;i++) {
    const created=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'queue-create-'+i},
      body:{channel:'manual',deliveryMethod:'pickup',currencyCode:'YER',contactName:'عميل '+i,contactPhone:'777123456',
        lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:1}]}});
    assert.equal(created.status,201);
  }
  const read=query=>handler({method:'GET',path:'/api/v1/orders',headers,query:{workspace:'1',...query}});
  const first=(await read({method:'pickup'})).body;
  assert.equal(first.branchId,branchId);
  assert.equal(first.review,true);
  assert.equal(first.dispatch,true);
  assert.equal(first.rows.length,12);
  const second=(await read({page:'2'})).body;
  assert.equal(second.rows.length,1);
  assert.ok(!first.rows.some(r=>r.id===second.rows[0].id));
  assert.equal((await read({search:'عميل 12'})).body.total,1);
  assert.equal((await read({search:'%'})).body.total,0);
  assert.deepEqual((await read({status:'ready'})).body.counts,{under_review:13});
  assert.equal((await read({page:'0'})).status,400);
});

test('courier failure replay returns 200 for same key and reason, 409 on mismatch, and 404 for reassigned courier',async t=>{
  const {db,userId,branchId,handler,headers,errors}=setup(t);
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M5-FAIL-1',name:'دواء تعذر',baseUnitId:'unit-tablet',now});
  addStock(db,userId,branchId,p);
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,currencyCode:'YER',amountMinor:500n,effectiveAt:now,idempotencyKey:'m5-fail-price',now});
  for(const cid of ['m5-c1','m5-c2']) {
    db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(cid,cid,now,now);
    db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(branchId,cid,now,userId);
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)').run(cid+'-role',cid,'role-courier',branchId,now,userId);
  }
  const c1s=createSession(db,{userId:'m5-c1',now}), c2s=createSession(db,{userId:'m5-c2',now});
  const c1={origin:headers.origin,cookie:'__Host-pharmacy_session='+c1s.token,'x-csrf-token':c1s.csrfToken};
  const c2={origin:headers.origin,cookie:'__Host-pharmacy_session='+c2s.token,'x-csrf-token':c2s.csrfToken};
  const orderId=(await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'m5-fail-order'},
    body:{channel:'manual',deliveryMethod:'delivery',currencyCode:'YER',contactName:'مستلم',contactPhone:'777123456',
      deliveryAddress:'صنعاء',lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:1}]}})).body.order.id;
  await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/review',headers:{...headers,'idempotency-key':'m5-fail-review'},body:{}});
  const fid=(await handler({method:'POST',path:'/api/v1/orders/'+orderId+'/accept',headers:{...headers,'idempotency-key':'m5-fail-accept'},body:{}})).body.result.fulfillmentId;
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/prepare',headers:{...headers,'idempotency-key':'m5-fail-prep'},body:{}});
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/ready',headers:{...headers,'idempotency-key':'m5-fail-ready'},body:{}});
  const sale=convertOrderToSale(db,{actorUserId:userId,branchId,orderId,idempotencyKey:'m5-fail-sale',now});
  const bank=createPaymentMethod(db,{actorUserId:userId,branchId,code:'BANK-FAIL',name:'تحويل',methodType:'bank_transfer',idempotencyKey:'m5-fail-pm',now});
  issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,payments:[{paymentMethodId:bank.id,amountMinor:sale.totalMinor}],idempotencyKey:'m5-fail-inv',now});
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/assign-courier',headers:{...headers,'idempotency-key':'m5-fail-a1'},body:{courierUserId:'m5-c1'}});
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/assign-courier',headers:{...headers,'idempotency-key':'m5-fail-a2'},body:{courierUserId:'m5-c2'}});
  await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/dispatch',headers:{...headers,'idempotency-key':'m5-fail-disp'},body:{}});
  const failed=await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/fail',headers:{...c2,'idempotency-key':'m5-fail-outcome-1'},body:{reason:'العميل لا يرد'}});
  assert.equal(failed.status,200,errors.map(e=>e.message).join('\n'));
  const replay=await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/fail',headers:{...c2,'idempotency-key':'m5-fail-outcome-1'},body:{reason:'العميل لا يرد'}});
  assert.equal(replay.status,200);
  assert.deepEqual(replay.body.result,failed.body.result);
  const mismatch=await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/fail',headers:{...c2,'idempotency-key':'m5-fail-outcome-1'},body:{reason:'عنوان مختلف'}});
  assert.equal(mismatch.status,409);
  assert.equal(mismatch.body.error,'IDEMPOTENCY_CONFLICT');
  const reassigned=await handler({method:'POST',path:'/api/v1/fulfillments/'+fid+'/fail',headers:{...c1,'idempotency-key':'m5-fail-outcome-1'},body:{reason:'العميل لا يرد'}});
  assert.equal(reassigned.status,404);
});

test('queue, detail and conversion reads lazily expire stale holds for readers without the reservation permission',async t=>{
  const {db,userId,branchId,handler,headers,errors}=setup(t);
  const later='2026-06-02T01:00:00.000Z';
  const lateHeaders=(token,csrf)=>({origin:headers.origin,cookie:'__Host-pharmacy_session='+token,'x-csrf-token':csrf});
  const product=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'LAZY-EXPIRE-1',name:'دواء بحجز قديم',
    baseUnitId:'unit-tablet',trackingPolicy:'not_tracked',now});
  addStock(db,userId,branchId,product);
  const customer=await handler({method:'POST',path:'/api/v1/customers',headers:{...headers,'idempotency-key':'lazy-customer-01'},
    body:{displayName:'عميل الحجز',phone:'777123471'}});
  assert.equal(customer.status,201,errors.map(e=>e.stack||e.message).join('\n'));
  const makeOrder=async(suffix)=>{
    const created=await handler({method:'POST',path:'/api/v1/orders',headers:{...headers,'idempotency-key':'lazy-order-'+suffix},
      body:{channel:'manual',customerId:customer.body.customer.id,deliveryMethod:'pickup',currencyCode:'YER',
        contactName:'عميل الحجز',contactPhone:'777123471',
        lines:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:1,quantityDenominator:1}]}});
    assert.equal(created.status,201,errors.map(e=>e.stack||e.message).join('\n'));
    const id=created.body.order.id;
    const reviewed=await handler({method:'POST',path:'/api/v1/orders/'+id+'/review',
      headers:{...headers,'idempotency-key':'lazy-review-'+suffix},body:{}});
    assert.equal(reviewed.status,200,errors.map(e=>e.stack||e.message).join('\n'));
    const accepted=await handler({method:'POST',path:'/api/v1/orders/'+id+'/accept',
      headers:{...headers,'idempotency-key':'lazy-accept-'+suffix},body:{}});
    assert.equal(accepted.status,200,errors.map(e=>e.stack||e.message).join('\n'));
    return id;
  };
  // A pharmacist reads queues with plain orders.read but holds no
  // orders.reservation.manage — the lazy path must not need it.
  const pharmacistId='lazy-expiry-pharmacist';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run(pharmacistId,'صيدلي القراءة',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId,pharmacistId,now,userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
    .run('lazy-expiry-pharmacist-role',pharmacistId,'role-pharmacist',branchId,now,userId);
  assert.equal(hasPermission(db,{userId:pharmacistId,branchId,permissionCode:'orders.read'}),true);
  assert.equal(hasPermission(db,{userId:pharmacistId,branchId,permissionCode:'orders.reservation.manage'}),false);
  const pharmacistSession=createSession(db,{userId:pharmacistId,now:later});
  const ownerLateSession=createSession(db,{userId,now:later});
  const lateHandler=createOrdersHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],
    clock:()=>new Date(later),onError:error=>errors.push(error)});
  const lateSales=createSalesHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],
    clock:()=>new Date(later),onError:error=>errors.push(error)});
  const expiryAudits=()=>db.prepare("SELECT count(*) n FROM audit_logs WHERE action='order.reservation_expired'").get().n;

  // 1) Queue read by the plain reader sweeps the stale hold.
  const orderA=await makeOrder('a');
  const queue=await lateHandler({method:'GET',path:'/api/v1/orders',
    headers:lateHeaders(pharmacistSession.token,pharmacistSession.csrfToken),query:{workspace:'1'}});
  assert.equal(queue.status,200,errors.map(e=>e.stack||e.message).join('\n'));
  assert.equal(queue.body.rows.find(r=>r.id===orderA).status,'needs_revalidation');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(orderA).status,'needs_revalidation');
  assert.equal(db.prepare("SELECT status FROM stock_reservations WHERE source_type='order' AND source_id=?")
    .get(orderA).status,'expired');
  assert.equal(db.prepare(`SELECT count(*) n FROM order_events WHERE order_id=?
    AND event_type='needs_revalidation' AND reason='reservation_expired'`).get(orderA).n,1);
  assert.equal(expiryAudits(),1);

  // 2) Order detail read sweeps as well.
  const orderB=await makeOrder('b');
  const detail=await lateHandler({method:'GET',path:'/api/v1/orders/'+orderB,
    headers:lateHeaders(ownerLateSession.token,ownerLateSession.csrfToken),query:{workspace:'1'}});
  assert.equal(detail.status,200,errors.map(e=>e.stack||e.message).join('\n'));
  assert.equal(detail.body.order.status,'needs_revalidation');
  assert.equal(expiryAudits(),2);

  // 3) Conversion sweeps first, then refuses the no-longer-ready order.
  const orderC=await makeOrder('c');
  const converted=await lateSales({method:'POST',path:'/api/v1/orders/'+orderC+'/convert-to-sale',
    headers:{...lateHeaders(ownerLateSession.token,ownerLateSession.csrfToken),'idempotency-key':'lazy-convert-01'},body:{}});
  assert.equal(converted.status,409,JSON.stringify(converted.body));
  assert.equal(converted.body.error,'SALE_CONFLICT');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(orderC).status,'needs_revalidation');
  assert.equal(expiryAudits(),3);
});
