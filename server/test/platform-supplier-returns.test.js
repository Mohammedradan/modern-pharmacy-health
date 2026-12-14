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
import {createPaymentMethod} from '../src/platform/finance/service.js';
import {createFinanceHttpHandlers} from '../src/platform/finance/http-finance.js';

const now='2026-06-01T00:00:00.000Z';
test('supplier return posts exact stock outflow, WAC valuation, credit note and immutable supplier ledger',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-supplier-return-')),dbPath=join(dir,'returns.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));migrateDatabase({dbPath});
 const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const session=createSession(db,{userId:boot.userId,now});
 let capturedError=null;const handler=createFinanceHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now),onError:error=>{capturedError=error;}});
 const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
  'x-csrf-token':session.csrfToken,'idempotency-key':'supplier-return-test-01'};
 const product=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'RET-001',name:'صنف مردود',
  baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
 const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'RET-MAIN',name:'مخزن المرتجعات',
  locationType:'saleable',idempotencyKey:'return-location-01',now});
 const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'RET-GR-001',
  sourceType:'supplier',receivedAt:now,idempotencyKey:'return-receipt-01',now});
 const receiptLine=addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:product.id,
  productUnitId:product.baseProductUnitId,quantityNumerator:5,batchNumber:'RET-LOT-1',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'return-line-01',now});
 const receiptLine2=addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:product.id,
  productUnitId:product.baseProductUnitId,quantityNumerator:5,batchNumber:'RET-LOT-2',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'return-line-02',now});
 postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:'return-post-01',now});
 const supplier=await handler({method:'POST',path:'/api/v1/suppliers',headers:{...headers,'idempotency-key':'return-supplier-01'},
  body:{code:'RET-SUP',name:'مورد المردودات'}});
 assert.equal(supplier.status,201);const supplierId=supplier.body.supplier.id;
 const invoice=await handler({method:'POST',path:'/api/v1/purchase-invoices',headers:{...headers,'idempotency-key':'return-invoice-01'},
  body:{supplierId,goodsReceiptId:receipt.id,invoiceNumber:'RET-INV-001',invoiceDate:'2026-06-01',currencyCode:'YER'}});
 assert.equal(invoice.status,201);const invoiceId=invoice.body.invoice.id;
 const available=await handler({method:'GET',path:'/api/v1/purchase-invoices/'+invoiceId+'/returnable-lines',headers:{cookie:headers.cookie}});
 assert.equal(available.status,200);assert.equal(available.body.lines.length,2);
 const payload={invoiceId,returnNumber:'RET-CN-001',returnDate:'2026-06-01',reason:'عبوة تالفة عند الفحص',
  lines:[{receiptLineId:receiptLine.id,locationId:location.id,quantityBase:'2'},
   {receiptLineId:receiptLine2.id,locationId:location.id,quantityBase:'2'}]};
 const result=await handler({method:'POST',path:'/api/v1/supplier-returns',headers:{...headers,'idempotency-key':'return-post-01'},body:payload});
 assert.equal(result.status,201,capturedError?.stack||JSON.stringify(result.body));assert.equal(result.body.supplierReturn.totalMinor,'400');
 const replay=await handler({method:'POST',path:'/api/v1/supplier-returns',headers:{...headers,'idempotency-key':'return-post-01'},body:payload});
 assert.equal(replay.status,201);assert.equal(replay.body.supplierReturn.id,result.body.supplierReturn.id);
 const balance=db.prepare('SELECT CAST(SUM(on_hand_base) AS TEXT) AS quantity FROM inventory_balances WHERE branch_id=? AND location_id=? AND product_id=?')
  .get(boot.branchId,location.id,product.id);
 assert.equal(balance.quantity,'6');
 const valuation=db.prepare('SELECT CAST(quantity_base AS TEXT) AS quantity,CAST(inventory_value_scaled AS TEXT) AS value FROM inventory_cost_balances WHERE branch_id=? AND product_id=?')
  .get(boot.branchId,product.id);
 assert.equal(valuation.quantity,'6');assert.equal(valuation.value,'6000000');
 const invoiceList=await handler({method:'GET',path:'/api/v1/purchase-invoices',headers:{cookie:headers.cookie}});
 const invoiceRow=invoiceList.body.invoices.find(x=>x.id===invoiceId);
 assert.equal(invoiceRow.returned_minor,'400');assert.equal(invoiceRow.outstanding_minor,'600');
 const movement=db.prepare("SELECT movement_type,status FROM stock_movements WHERE source_type='supplier_return' AND source_id=?").get(result.body.supplierReturn.id);
 assert.equal(movement.movement_type,'return_out');assert.equal(movement.status,'posted');
 const returnLines=db.prepare('SELECT COUNT(*) AS n FROM supplier_return_lines WHERE supplier_return_id=?').get(result.body.supplierReturn.id);
 assert.equal(returnLines.n,2);
 const ledger=db.prepare('SELECT entry_type,CAST(amount_minor AS TEXT) AS amount_minor FROM supplier_return_ledger_entries WHERE supplier_id=?').get(supplierId);
 assert.equal(ledger.entry_type,'return_debit');assert.equal(ledger.amount_minor,'400');
 const journal=db.prepare("SELECT id FROM journal_entries WHERE source_type='supplier_return' AND source_id=? AND posting_kind='credit_note'").get(result.body.supplierReturn.id);
 const journalLines=db.prepare('SELECT a.control_key,CAST(l.debit_base_minor AS TEXT) AS debit,CAST(l.credit_base_minor AS TEXT) AS credit FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.journal_entry_id=? ORDER BY l.line_no').all(journal.id);
 assert.deepEqual(journalLines.map(x=>[x.control_key,x.debit,x.credit]),[['accounts_payable','400','0'],['inventory','0','400']]);
 const bank=createPaymentMethod(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'RET-BANK',name:'تحويل مورد',
  methodType:'bank_transfer',requiresExternalReference:true,idempotencyKey:'return-bank-method-01',now});
 const excessivePayment=await handler({method:'POST',path:'/api/v1/supplier-payments',headers:{...headers,'idempotency-key':'return-overpay-01'},
  body:{paymentMethodId:bank.id,amountMinor:'601',externalReference:'RET-BANK-001',allocations:[{invoiceId,amountMinor:'601'}]}});
 assert.equal(excessivePayment.status,409);
 const excessiveReturn=await handler({method:'POST',path:'/api/v1/supplier-returns',headers:{...headers,'idempotency-key':'return-too-much-01'},
  body:{invoiceId,returnNumber:'RET-CN-002',returnDate:'2026-06-01',reason:'كمية زائدة',
   lines:[{receiptLineId:receiptLine.id,locationId:location.id,quantityBase:'4'}]}});
 assert.equal(excessiveReturn.status,409);
 assert.throws(()=>db.prepare("UPDATE supplier_returns SET reason='changed' WHERE id=?").run(result.body.supplierReturn.id));
 assert.throws(()=>db.prepare("UPDATE supplier_return_ledger_entries SET amount_minor=1 WHERE supplier_id=?").run(supplierId));
});
