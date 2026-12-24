import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCatalogProduct,setBranchProductPrice } from '../src/platform/catalog/service.js';
import { createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt,listInventoryBalances } from '../src/platform/inventory/service.js';
import { saleAvailability } from '../src/platform/sales/availability.js';
import { createSalesHttpHandlers } from '../src/platform/sales/http-sales.js';
import { createOrder,reviewOrder,acceptOrder,prepareFulfillment,readyFulfillment } from '../src/platform/orders/service.js';

const now='2026-06-01T00:00:00.000Z';
test('sales HTTP API enforces session, CSRF and branch-scoped resources before POS posting',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m6-http-'));
  const dbPath=join(dir,'sales-http.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const session=createSession(db,{userId:boot.userId,now});
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('m6-no-sales-permission','No Sales Permission',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(boot.branchId,'m6-no-sales-permission',now,boot.userId);
  const restrictedSession=createSession(db,{userId:'m6-no-sales-permission',now});
  const errors=[];
  const handler=createSalesHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now),onError:e=>errors.push(e)});
  const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
    'x-csrf-token':session.csrfToken,'idempotency-key':'m6-http-create-01'};
  const anonymous=await handler({method:'POST',path:'/api/v1/sales',headers:{origin:headers.origin},body:{}});
  assert.equal(anonymous.status,401);
  const badCsrf=await handler({method:'POST',path:'/api/v1/sales',headers:{...headers,'x-csrf-token':'wrong'},body:{}});
  assert.equal(badCsrf.status,403);
  const restricted=await handler({method:'POST',path:'/api/v1/sales',headers:{
    origin:headers.origin,cookie:'__Host-pharmacy_session='+restrictedSession.token,
    'x-csrf-token':restrictedSession.csrfToken,'idempotency-key':'m6-http-restricted-01'},body:{currencyCode:'YER',lines:[]}});
  assert.equal(restricted.status,403);
  for (const path of ['/api/v1/sales', '/api/v1/sales/checkout-options', '/api/v1/sales/availability']) {
    assert.equal((await handler({method:'GET',path})).status,401);
    const denied=await handler({method:'GET',path,headers:{cookie:'__Host-pharmacy_session='+restrictedSession.token}});
    assert.equal(denied.status,403);
  }
  const changed=await handler({method:'POST',path:'/api/v1/sales',headers,body:{expectedBranchId:'other',lines:[]}});
  assert.equal(changed.status,409);
  assert.equal(changed.body.error,'BRANCH_CHANGED');
  const p=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'M6-HTTP-001',name:'دواء HTTP',
    baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  setBranchProductPrice(db,{actorUserId:boot.userId,branchId:boot.branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'125',effectiveAt:now,idempotencyKey:'m6-http-price-01',now});
  const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'MAIN',name:'المخزن',
    locationType:'saleable',idempotencyKey:'m6-http-location-01',now});
  const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'M6-HTTP-GR',
    sourceType:'opening',receivedAt:now,idempotencyKey:'m6-http-receipt-01',now});
  addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:p.id,
    productUnitId:p.baseProductUnitId,quantityNumerator:10,batchNumber:'M6-HTTP-LOT',expiryDate:'2027-01-01',
    locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'m6-http-line-01',now});
  postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:'m6-http-post-01',now});
  const draft=await handler({method:'POST',path:'/api/v1/sales',headers,body:{currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2,unitPriceMinor:1}]}});
  assert.equal(draft.status,201,errors.map(e=>e.stack||e.message).join('\\n'));
  assert.equal(draft.body.sale.totalMinor,'250');
  const read=await handler({method:'GET',path:'/api/v1/sales/'+draft.body.sale.id,headers:{cookie:headers.cookie}});
  assert.equal(read.status,200);
  assert.equal(read.body.sale.total_minor,'250');
  assert.ok(read.body.sale.lines[0].unit_name);
  assert.equal(read.body.sale.invoiceId,null);
  const list = query => handler({method:'GET',path:'/api/v1/sales',headers,query});
  const journal = await list({search:draft.body.sale.saleNumber.toLowerCase()});
  assert.equal(journal.status,200);
  assert.equal(journal.body.branchId,boot.branchId);
  assert.equal(journal.body.canCreate,true);
  assert.deepEqual(journal.body.sales.map(row => row.id),[draft.body.sale.id]);
  assert.equal(journal.body.sales[0].totalMinor,'250');
  assert.equal(journal.body.sales[0].status,'draft');
  assert.equal(journal.body.hasMore,false);
  assert.deepEqual((await list({offset:'20'})).body.sales,[]);
  assert.equal((await list({status:'invalid'})).status,400);
  assert.deepEqual((await list({status:'posted'})).body.sales,[]);
  assert.equal((await list({status:'draft'})).body.sales.length,1);
  for(const action of ['cancel','post']) {
    const stale=await handler({method:'POST',path:'/api/v1/sales/'+draft.body.sale.id+'/'+action,
      headers,body:{expectedBranchId:'other',reason:'قديم'}});
    assert.equal(stale.status,409);
    assert.equal(stale.body.error,'BRANCH_CHANGED');
  }
  assert.equal((await list({offset:'-1'})).status,400);
  assert.equal((await list({search:'1'.repeat(81)})).status,400);
  assert.equal(read.body.sale.currency_minor_scale,2);
  assert.equal(read.body.sale.lines[0].unit_price_minor,'125');
  const posted=await handler({method:'POST',path:'/api/v1/sales/'+draft.body.sale.id+'/post',
    headers:{...headers,'idempotency-key':'m6-http-post-sale-01'},body:{}});
  assert.equal(posted.status,200,errors.map(e=>e.stack||e.message).join('\\n'));
  assert.equal(posted.body.result.status,'posted');
  const postedRead=await handler({method:'GET',path:'/api/v1/sales/'+draft.body.sale.id,headers:{cookie:headers.cookie}});
  assert.equal(postedRead.body.sale.issue.lines[0].quantity_base,'2');
  assert.equal(listInventoryBalances(db,{branchId:boot.branchId,productId:p.id,now})[0].on_hand_base,'8');
  // A shortage is a stock conflict that names the item, not a malformed request.
  const excess=await handler({method:'POST',path:'/api/v1/sales',headers:{...headers,'idempotency-key':'m6-http-create-excess'},
    body:{currencyCode:'YER',lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:500}]}});
  assert.equal(excess.status,201);
  const short=await handler({method:'POST',path:'/api/v1/sales/'+excess.body.sale.id+'/post',
    headers:{...headers,'idempotency-key':'m6-http-post-excess'},body:{}});
  assert.equal(short.status,409);
  assert.equal(short.body.error,'INSUFFICIENT_STOCK');
  assert.match(short.body.message,/«دواء HTTP»: المتاح 8 .+ والمطلوب 500 /);
  assert.equal(short.body.shortage.productId,p.id);
  assert.equal(short.body.shortage.availableQuantity,'8');
  assert.equal(short.body.shortage.requestedQuantity,'500');
  assert.equal((await list({status:'draft'})).body.sales[0].id,excess.body.sale.id);
  assert.equal(listInventoryBalances(db,{branchId:boot.branchId,productId:p.id,now})[0].on_hand_base,'8');
  const crossBranch=await handler({method:'GET',path:'/api/v1/sales/not-in-this-branch',headers:{cookie:headers.cookie}});
  assert.equal(crossBranch.status,404);
});

test('sale availability lists only sellable batches in issue order and matches what posting deducts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-availability-http-'));
  const dbPath=join(dir,'availability.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const {userId:actorUserId,branchId}=boot,common={actorUserId,branchId,now};
  const session=createSession(db,{userId:actorUserId,now:'2026-06-02T08:00:00.000Z'});
  const handler=createSalesHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date('2026-06-02T08:00:00.000Z')});
  const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken};
  const p=createCatalogProduct(db,{...common,sku:'AVAIL-001',name:'دواء الدفعات',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required'});
  setBranchProductPrice(db,{...common,productId:p.id,productUnitId:p.baseProductUnitId,currencyCode:'YER',amountMinor:'100',
    effectiveAt:now,idempotencyKey:'avail-price-01'});
  const saleable=createStockLocation(db,{...common,code:'MAIN',name:'المخزن',locationType:'saleable',idempotencyKey:'avail-location-01'});
  const receipt=createGoodsReceipt(db,{...common,receiptNumber:'AVAIL-GR',sourceType:'opening',receivedAt:now,idempotencyKey:'avail-receipt-01'});
  for(const [batchNumber,expiryDate,quantityNumerator] of [['LATE','2027-06-01',10],['SOON','2026-06-20',4],['TODAY','2026-06-02',7]])
    addGoodsReceiptLine(db,{...common,receiptId:receipt.id,productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator,batchNumber,
      expiryDate,locationId:saleable.id,unitCostScaled:'1000000',idempotencyKey:'avail-line-'+batchNumber});
  postGoodsReceipt(db,{...common,receiptId:receipt.id,idempotencyKey:'avail-post-01'});
  const stock=query=>handler({method:'GET',path:'/api/v1/sales/availability',headers,query});
  const first=await stock({productIds:p.id+',unknown,'+p.id});
  assert.equal(first.status,200);
  assert.equal(first.body.branchId,branchId);
  assert.equal(first.body.today,'2026-06-02');
  assert.equal(first.body.expiryAlertDays,90);
  // The batch expiring today can no longer be sold, and the earliest expiry is issued first.
  assert.equal(first.body.products.length,1);
  assert.equal(first.body.products[0].availableBase,'14');
  assert.deepEqual(first.body.products[0].batches,[
    {batchNumber:'SOON',expiryDate:'2026-06-20',availableBase:'4'},{batchNumber:'LATE',expiryDate:'2027-06-01',availableBase:'10'}]);
  assert.equal((await stock({productIds:' , '})).status,400);
  assert.equal((await stock({})).status,400);
  const post=(path,key,body={})=>handler({method:'POST',path:'/api/v1/sales'+path,headers:{...headers,'idempotency-key':key},body});
  const draft=await post('','avail-sale-01',{currencyCode:'YER',lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:6}]});
  const id=draft.body.sale.id,read=query=>handler({method:'GET',path:'/api/v1/sales/'+id,headers,query});
  assert.equal((await read({})).body.sale.dispense,undefined);
  const {dispense}=(await read({workspace:'1'})).body.sale;
  assert.equal(dispense.today,'2026-06-02');
  assert.equal(dispense.items[0].requestedBase,'6');
  assert.deepEqual(dispense.items[0].batches,[
    {batchNumber:'SOON',expiryDate:'2026-06-20',quantityBase:'4'},{batchNumber:'LATE',expiryDate:'2027-06-01',quantityBase:'2'}]);
  assert.equal((await post('/'+id+'/post','avail-sale-post')).status,200);
  const issued=(await read({workspace:'1'})).body.sale;
  assert.equal(issued.dispense,undefined);
  const batch=db.prepare('SELECT batch_number AS batchNumber FROM batches WHERE id=?');
  assert.deepEqual(issued.issue.lines.map(line=>[batch.get(line.batch_id).batchNumber,line.quantity_base]).sort(),[['LATE','2'],['SOON','4']]);
  assert.deepEqual((await stock({productIds:p.id})).body.products[0].batches,[{batchNumber:'LATE',expiryDate:'2027-06-01',availableBase:'8'}]);
});

test('order conversion HTTP endpoint consumes reservation before fulfillment',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m6-convert-http-'));
  const dbPath=join(dir,'convert-http.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const session=createSession(db,{userId:boot.userId,now});
  const handler=createSalesHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
  const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
    'x-csrf-token':session.csrfToken,'idempotency-key':'m6-http-convert-01'};
  const p=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'M6-CONVERT-HTTP',
    name:'دواء التحويل',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  setBranchProductPrice(db,{actorUserId:boot.userId,branchId:boot.branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'80',effectiveAt:now,idempotencyKey:'m6-http-convert-price',now});
  const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'MAIN',name:'المخزن',
    locationType:'saleable',idempotencyKey:'m6-http-convert-location',now});
  const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'M6-CONVERT-GR',
    sourceType:'opening',receivedAt:now,idempotencyKey:'m6-http-convert-receipt',now});
  addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:p.id,
    productUnitId:p.baseProductUnitId,quantityNumerator:10,batchNumber:'M6-CONVERT-LOT',expiryDate:'2027-01-01',
    locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'m6-http-convert-line',now});
  postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:'m6-http-convert-post',now});
  const order=createOrder(db,{actorUserId:boot.userId,branchId:boot.branchId,channel:'manual',deliveryMethod:'pickup',
    currencyCode:'YER',contactName:'عميل HTTP',contactPhone:'777123456',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m6-http-convert-order',now});
  reviewOrder(db,{actorUserId:boot.userId,branchId:boot.branchId,orderId:order.id,idempotencyKey:'m6-http-convert-review',now});
  const accepted=acceptOrder(db,{actorUserId:boot.userId,branchId:boot.branchId,orderId:order.id,idempotencyKey:'m6-http-convert-accept',now});
  prepareFulfillment(db,{actorUserId:boot.userId,branchId:boot.branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-http-convert-prepare',now});
  readyFulfillment(db,{actorUserId:boot.userId,branchId:boot.branchId,fulfillmentId:accepted.fulfillmentId,idempotencyKey:'m6-http-convert-ready',now});
  // Stock held for an order stays reserved for the unified 24h TTL.
  const offered=at=>saleAvailability(db,boot.branchId,[p.id],at)[0].availableBase;
  assert.equal(offered(now),'8');
  assert.equal(offered('2026-06-01T12:00:00.000Z'),'8');
  assert.equal(offered('2026-06-02T00:00:00.000Z'),'10');
  const result=await handler({method:'POST',path:'/api/v1/orders/'+order.id+'/convert-to-sale',
    headers:{...headers,'idempotency-key':'m6-http-convert-post'},body:{}});
  assert.equal(result.status,200);
  assert.equal(result.body.result.status,'posted');
  assert.equal(db.prepare('SELECT status FROM stock_reservations WHERE id=?').get(accepted.reservation.id).status,'consumed');
  assert.equal(listInventoryBalances(db,{branchId:boot.branchId,productId:p.id,now})[0].on_hand_base,'8');
});
