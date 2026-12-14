import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateDatabase} from '../src/platform/data/migrations.js';
import {bootstrapPlatform} from '../src/platform/runtime/bootstrap.js';
import {createSession} from '../src/platform/auth/authentication.js';
import {createCatalogProduct} from '../src/platform/catalog/service.js';
import {createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt} from '../src/platform/inventory/service.js';
import {createPaymentMethod,createCashbox,openCashShift,getCashShift} from '../src/platform/finance/service.js';
import {createFinanceHttpHandlers} from '../src/platform/finance/http-finance.js';

const now='2026-06-01T00:00:00.000Z';
test('supplier payments support partial cash and bank settlements with immutable ledger and balanced journals',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-supplier-payment-')),dbPath=join(dir,'payments.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));migrateDatabase({dbPath});
 const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const session=createSession(db,{userId:boot.userId,now});
 const handler=createFinanceHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
 const product=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'PAY-001',name:'صنف دفع مورد',
  baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
 const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'PAY-MAIN',name:'مخزن الدفع',
  locationType:'saleable',idempotencyKey:'pay-location-01',now});
 const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'PAY-GR-001',
  sourceType:'supplier',receivedAt:now,idempotencyKey:'pay-receipt-01',now});
 addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:product.id,
  productUnitId:product.baseProductUnitId,quantityNumerator:10,batchNumber:'PAY-LOT-1',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'pay-line-01',now});
 postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:'pay-post-01',now});
 const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
  'x-csrf-token':session.csrfToken,'idempotency-key':'pay-supplier-01'};
 const supplierResponse=await handler({method:'POST',path:'/api/v1/suppliers',headers:{...headers,'idempotency-key':'pay-supplier-create-01'},
  body:{code:'PAY-SUP',name:'مورد الدفع'}});
 assert.equal(supplierResponse.status,201);
 const supplierId=supplierResponse.body.supplier.id;
 const invoiceResponse=await handler({method:'POST',path:'/api/v1/purchase-invoices',headers:{...headers,'idempotency-key':'pay-invoice-01'},
  body:{supplierId,goodsReceiptId:receipt.id,invoiceNumber:'PAY-INV-001',invoiceDate:'2026-06-01',currencyCode:'YER'}});
 assert.equal(invoiceResponse.status,201);
 const invoiceId=invoiceResponse.body.invoice.id;
 const receipt2=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'PAY-GR-002',
  sourceType:'supplier',receivedAt:now,idempotencyKey:'pay-receipt-02',now});
 addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt2.id,productId:product.id,
  productUnitId:product.baseProductUnitId,quantityNumerator:5,batchNumber:'PAY-LOT-2',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'pay-line-02',now});
 postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt2.id,idempotencyKey:'pay-post-02',now});
 const invoice2Response=await handler({method:'POST',path:'/api/v1/purchase-invoices',headers:{...headers,'idempotency-key':'pay-invoice-02'},
  body:{supplierId,goodsReceiptId:receipt2.id,invoiceNumber:'PAY-INV-002',invoiceDate:'2026-06-01',currencyCode:'YER'}});
 assert.equal(invoice2Response.status,201);const invoice2Id=invoice2Response.body.invoice.id;
 const cashMethod=createPaymentMethod(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'SUP-CASH',name:'نقدي للمورد',
  methodType:'cash',idempotencyKey:'pay-method-cash-01',now});
 const bankMethod=createPaymentMethod(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'SUP-BANK',name:'تحويل بنكي للمورد',
  methodType:'bank_transfer',requiresExternalReference:true,idempotencyKey:'pay-method-bank-01',now});
 const cashbox=createCashbox(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'SUP-CASH',name:'صندوق الموردين',
  currencyCode:'YER',idempotencyKey:'pay-box-01',now});
 const shift=openCashShift(db,{actorUserId:boot.userId,branchId:boot.branchId,cashboxId:cashbox.id,
  openingFloatMinor:'1000',idempotencyKey:'pay-shift-01',now});
 const partial=await handler({method:'POST',path:'/api/v1/supplier-payments',headers:{...headers,'idempotency-key':'pay-cash-01'},
  body:{paymentMethodId:cashMethod.id,amountMinor:'400',cashShiftId:shift.id,
   allocations:[{invoiceId,amountMinor:'400'}]}});
 assert.equal(partial.status,201);
 assert.equal(partial.body.payment.amountMinor,'400');
 const replay=await handler({method:'POST',path:'/api/v1/supplier-payments',headers:{...headers,'idempotency-key':'pay-cash-01'},
  body:{paymentMethodId:cashMethod.id,amountMinor:'400',cashShiftId:shift.id,
   allocations:[{invoiceId,amountMinor:'400'}]}});
 assert.equal(replay.status,201);assert.equal(replay.body.payment.id,partial.body.payment.id);
 const bank=await handler({method:'POST',path:'/api/v1/supplier-payments',headers:{...headers,'idempotency-key':'pay-bank-01'},
  body:{paymentMethodId:bankMethod.id,amountMinor:'600',externalReference:'BANK-REF-001',
   allocations:[{invoiceId,amountMinor:'400'},{invoiceId:invoice2Id,amountMinor:'200'}]}});
 assert.equal(bank.status,201);
 const overpay=await handler({method:'POST',path:'/api/v1/supplier-payments',headers:{...headers,'idempotency-key':'pay-over-01'},
  body:{paymentMethodId:bankMethod.id,amountMinor:'201',externalReference:'BANK-REF-002',
   allocations:[{invoiceId,amountMinor:'201'}]}});
 assert.equal(overpay.status,409);
 const invoices=await handler({method:'GET',path:'/api/v1/purchase-invoices',headers:{cookie:headers.cookie}});
 assert.equal(invoices.status,200);const invoiceOne=invoices.body.invoices.find(x=>x.id===invoiceId),invoiceTwo=invoices.body.invoices.find(x=>x.id===invoice2Id);
 assert.equal(invoiceOne.paid_minor,'800');assert.equal(invoiceOne.outstanding_minor,'200');
 assert.equal(invoiceTwo.paid_minor,'200');assert.equal(invoiceTwo.outstanding_minor,'300');
 const payments=await handler({method:'GET',path:'/api/v1/supplier-payments',headers:{cookie:headers.cookie}});
 assert.equal(payments.status,200);assert.equal(payments.body.payments.length,2);
 const ledger=db.prepare('SELECT entry_type,CAST(amount_minor AS TEXT) AS amount_minor FROM supplier_ledger_entries WHERE supplier_id=?').all(supplierId);
 const paymentLedger=db.prepare('SELECT entry_type,CAST(amount_minor AS TEXT) AS amount_minor FROM supplier_payment_ledger_entries WHERE supplier_id=?').all(supplierId);
 assert.deepEqual(ledger.map(x=>[x.entry_type,x.amount_minor]).sort(),[['invoice_credit','1000'],['invoice_credit','500']]);
 assert.deepEqual(paymentLedger.map(x=>[x.entry_type,x.amount_minor]).sort(),[['payment_debit','200'],['payment_debit','400'],['payment_debit','400']]);
 const movement=db.prepare('SELECT direction,CAST(amount_minor AS TEXT) AS amount_minor FROM cash_movements WHERE supplier_payment_id=?').get(partial.body.payment.id);
 assert.equal(movement.direction,'out');assert.equal(movement.amount_minor,'400');
 assert.equal(getCashShift(db,{branchId:boot.branchId,shiftId:shift.id}).reconciledCashMinor,'600');
 const journals=db.prepare("SELECT id FROM journal_entries WHERE branch_id=? AND source_type='supplier_payment' AND status='posted' ORDER BY created_at").all(boot.branchId);
 assert.equal(journals.length,2);
 for(const journal of journals){
  const lines=db.prepare('SELECT a.control_key,CAST(l.debit_base_minor AS TEXT) AS debit,CAST(l.credit_base_minor AS TEXT) AS credit FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.journal_entry_id=? ORDER BY l.line_no').all(journal.id);
  assert.equal(lines.reduce((s,x)=>s+BigInt(x.debit),0n),lines.reduce((s,x)=>s+BigInt(x.credit),0n));
  assert.equal(lines[0].control_key,'accounts_payable');
 }
 assert.throws(()=>db.prepare('UPDATE supplier_payment_ledger_entries SET amount_minor=1 WHERE supplier_id=?').run(supplierId));
});
