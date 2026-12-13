import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { createSession } from '../src/platform/authentication.js';
import { createCatalogProduct,setBranchProductPrice } from '../src/platform/catalog/service.js';
import { createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt } from '../src/platform/inventory/service.js';
import { createSalesHttpHandlers } from '../src/platform/sales/http-sales.js';
import { createSale,postSale } from '../src/platform/sales/service.js';
import { createFinanceHttpHandlers } from '../src/platform/finance/http-finance.js';

const now='2026-06-01T00:00:00.000Z';
test('finance HTTP API issues invoices, records cash and restricts shift visibility',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m7-http-'));
 const dbPath=join(dir,'finance-http.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 migrateDatabase({dbPath});
 const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const ownerSession=createSession(db,{userId:boot.userId,now});
 const handler=createFinanceHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
 const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+ownerSession.token,
  'x-csrf-token':ownerSession.csrfToken,'idempotency-key':'m7-http-method-01'};
 const p=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'M7-HTTP-001',name:'دواء مالي',
  baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
 setBranchProductPrice(db,{actorUserId:boot.userId,branchId:boot.branchId,productId:p.id,productUnitId:p.baseProductUnitId,
  currencyCode:'YER',amountMinor:'200',effectiveAt:now,idempotencyKey:'m7-http-price-01',now});
 const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'M7-MAIN',name:'المخزن',
  locationType:'saleable',idempotencyKey:'m7-http-location-01',now});
 const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'M7-HTTP-GR',
  sourceType:'opening',receivedAt:now,idempotencyKey:'m7-http-receipt-01',now});
 addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:p.id,
  productUnitId:p.baseProductUnitId,quantityNumerator:10,batchNumber:'M7-HTTP-LOT',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'m7-http-line-01',now});
 postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:'m7-http-receipt-post',now});
 const sale=createSale(db,{actorUserId:boot.userId,branchId:boot.branchId,currencyCode:'YER',
  lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
  idempotencyKey:'m7-http-sale-create',now});
 postSale(db,{actorUserId:boot.userId,branchId:boot.branchId,saleId:sale.id,idempotencyKey:'m7-http-sale-post',now});
 const method=await handler({method:'POST',path:'/api/v1/payment-methods',headers,body:{code:'cash',name:'نقداً',methodType:'cash'}});
 assert.equal(method.status,201);
 const box=await handler({method:'POST',path:'/api/v1/cashboxes',headers:{...headers,'idempotency-key':'m7-http-cashbox'},body:{
  code:'MAIN',name:'الصندوق الرئيسي',currencyCode:'YER'}});
 assert.equal(box.status,201);
 const shift=await handler({method:'POST',path:'/api/v1/cash-shifts/open',headers:{...headers,'idempotency-key':'m7-http-shift-open'},body:{
  cashboxId:box.body.cashbox.id,openingFloatMinor:'500'}});
 assert.equal(shift.status,201);
 db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
  .run('m7-other-cashier','Other Cashier',now,now);
 db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
  .run(boot.branchId,'m7-other-cashier',now,boot.userId);
 db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
  .run('m7-other-cashier-role','m7-other-cashier','role-cashier',boot.branchId,now,boot.userId);
 const cashierSession=createSession(db,{userId:'m7-other-cashier',now});
 const cashierRead=await handler({method:'GET',path:'/api/v1/cash-shifts/'+shift.body.shift.id,
  headers:{cookie:'__Host-pharmacy_session='+cashierSession.token}});
 assert.equal(cashierRead.status,403);
 const salesApi=createSalesHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
 const options = session => salesApi({method:'GET',path:'/api/v1/sales/checkout-options',
   headers:{cookie:'__Host-pharmacy_session='+session.token}});
 const ownOptions=await options(ownerSession);
 assert.equal(ownOptions.status,200);
 assert.deepEqual(ownOptions.body.shifts.map(row=>row.id),[shift.body.shift.id]);
 const otherOptions=await options(cashierSession);
 assert.equal(otherOptions.status,200);
 assert.deepEqual(otherOptions.body.shifts,[]);
 assert.deepEqual(otherOptions.body.methods.map(row=>row.id),[method.body.paymentMethod.id]);
 const invoice=await handler({method:'POST',path:'/api/v1/sales/'+sale.id+'/invoice',
  headers:{...headers,'idempotency-key':'m7-http-invoice'},body:{payments:[{
   paymentMethodId:method.body.paymentMethod.id,amountMinor:sale.totalMinor,cashShiftId:shift.body.shift.id
  }]}});
 assert.equal(invoice.status,201);
 assert.equal(invoice.body.invoice.settlementStatus,'paid');
 const saleRead=await salesApi({method:'GET',path:'/api/v1/sales/'+sale.id,headers});
 assert.equal(saleRead.body.sale.invoiceId,invoice.body.invoice.id);
 const journal=await salesApi({method:'GET',path:'/api/v1/sales',headers,query:{search:invoice.body.invoice.invoiceNumber}});
 assert.equal(journal.body.sales[0].id,sale.id);
 assert.equal(journal.body.sales[0].invoiceNumber,invoice.body.invoice.invoiceNumber);
 const invoiceRead=await handler({method:'GET',path:'/api/v1/invoices/'+invoice.body.invoice.id,headers:{cookie:headers.cookie}});
 assert.equal(invoiceRead.status,200);
 assert.equal(invoiceRead.body.invoice.total_minor,'400');
 assert.equal(invoiceRead.body.invoice.payments[0].status,'posted');
 const paymentRead=await handler({method:'GET',path:'/api/v1/payments/'+invoiceRead.body.invoice.payments[0].id,headers:{cookie:headers.cookie}});
 assert.equal(paymentRead.status,200);
 assert.equal(paymentRead.body.payment.cashMovement.movement_type,'payment_receipt');
 const shiftRead=await handler({method:'GET',path:'/api/v1/cash-shifts/'+shift.body.shift.id,headers:{cookie:headers.cookie}});
 assert.equal(shiftRead.status,200);
 assert.equal(shiftRead.body.shift.reconciledCashMinor,'900');
 const closed=await handler({method:'POST',path:'/api/v1/cash-shifts/'+shift.body.shift.id+'/close',
  headers:{...headers,'idempotency-key':'m7-http-shift-close'},body:{countedCashMinor:'900'}});
 assert.equal(closed.status,200);
 assert.deepEqual((await options(ownerSession)).body.shifts,[]);
});
