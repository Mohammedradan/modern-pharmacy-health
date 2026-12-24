import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateDatabase} from '../src/platform/data/migrations.js';
import {bootstrapPlatform} from '../src/platform/runtime/bootstrap.js';
import {createSession} from '../src/platform/auth/authentication.js';
import {createCatalogProduct} from '../src/platform/catalog/service.js';
import {createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt} from '../src/platform/inventory/service.js';
import {createFinanceHttpHandlers} from '../src/platform/finance/http-finance.js';

const now='2026-06-01T00:00:00.000Z';
test('supplier invoices reconcile posted supplier receipts, GRNI and accounts payable',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-purchasing-')),dbPath=join(dir,'purchasing.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));migrateDatabase({dbPath});
 const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const session=createSession(db,{userId:boot.userId,now});
 const handler=createFinanceHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
 const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
  'x-csrf-token':session.csrfToken,'idempotency-key':'purchasing-test-001'};
 const product=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'PUR-001',name:'صنف مشتريات',
  baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
 const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'PUR-MAIN',name:'مخزن الشراء',
  locationType:'saleable',idempotencyKey:'purchasing-location-01',now});
 const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'PUR-GR-001',
  sourceType:'supplier',receivedAt:now,idempotencyKey:'purchasing-receipt-01',now});
 addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:product.id,
  productUnitId:product.baseProductUnitId,quantityNumerator:10,batchNumber:'PUR-LOT-1',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'purchasing-line-01',now});
 postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:'purchasing-post-01',now});
 const created=await handler({method:'POST',path:'/api/v1/suppliers',headers:{...headers,'idempotency-key':'purchasing-supplier-01'},
  body:{code:'SUP-001',name:'المورد التجريبي',phone:'+967700000002'}});
 assert.equal(created.status,201);const supplierId=created.body.supplier.id;
 const listed=await handler({method:'GET',path:'/api/v1/suppliers',headers:{cookie:headers.cookie}});
 assert.equal(listed.status,200);assert.equal(listed.body.suppliers.length,1);
 const receipts=await handler({method:'GET',path:'/api/v1/purchase-receipts',headers:{cookie:headers.cookie}});
 assert.equal(receipts.status,200);assert.equal(receipts.body.receipts.length,1);
 assert.equal(receipts.body.receipts[0].totalMinor,undefined);
 const workspace=path=>handler({method:'GET',path:'/api/v1/'+path,headers,query:{workspace:'1'}});
 const preview=await workspace('purchase-receipts');
 assert.equal(preview.body.branchId,boot.branchId);
 assert.equal(preview.body.receipts[0].totalMinor,'1000');
 for(const name of ['purchase-invoices','supplier-payments','supplier-returns']) {
  const mismatch=await handler({method:'POST',path:'/api/v1/'+name,headers,body:{expectedBranchId:'other'}});
  assert.equal(mismatch.status,409);
  assert.equal(mismatch.body.error,'BRANCH_CHANGED');
  assert.equal((await workspace(name)).body.branchId,boot.branchId);
 }
 assert.deepEqual((await workspace('payment-methods')).body.shifts,[]);
 const posted=await handler({method:'POST',path:'/api/v1/purchase-invoices',
  headers:{...headers,'idempotency-key':'purchasing-invoice-01'},
  body:{supplierId,goodsReceiptId:receipt.id,invoiceNumber:'SUP-INV-001',invoiceDate:'2026-06-01',currencyCode:'YER'}});
 assert.equal(posted.status,201);assert.equal(posted.body.invoice.totalMinor,'1000');
 assert.equal(posted.body.invoice.status,'posted');
 assert.deepEqual((await workspace('purchase-receipts')).body.receipts,[]);
 const bySupplier=async id=>handler({method:'GET',path:'/api/v1/purchase-invoices',headers,query:{supplierId:id}});
 const filtered=await bySupplier(supplierId);
 assert.equal(filtered.body.branchId,boot.branchId);
 assert.equal(filtered.body.invoices[0].outstanding_minor,'1000');
 assert.equal(filtered.body.invoices[0].currency_minor_scale,2);
 assert.deepEqual((await bySupplier('absent')).body.invoices,[]);
 assert.equal((await bySupplier('')).status,400);
 const detail=await handler({method:'GET',path:'/api/v1/purchase-invoices/'+posted.body.invoice.id,headers:{cookie:headers.cookie}});
 assert.equal(detail.status,200);assert.equal(detail.body.invoice.supplier_name,'المورد التجريبي');
 assert.equal(detail.body.invoice.total_minor,'1000');
 assert.equal(detail.body.invoice.lines.length,1);
 const [firstLine]=detail.body.invoice.lines;
 assert.deepEqual({...firstLine,id:undefined},{
  id:undefined,product_name:'صنف مشتريات',sku:'PUR-001',location_code:'PUR-MAIN',
  quantity_base:'10',rejected_base:'0',unit_cost_scaled:'1000000',
  batch_number:'PUR-LOT-1',expiry_date:'2027-01-01'
 });
 const journal=db.prepare("SELECT id,status FROM journal_entries WHERE branch_id=? AND source_type='supplier_invoice' AND source_id=? AND posting_kind='supplier_invoice'")
  .get(boot.branchId,posted.body.invoice.id);
 assert.equal(journal.status,'posted');
 const lines=db.prepare('SELECT a.control_key,CAST(jl.debit_base_minor AS TEXT) AS debit,CAST(jl.credit_base_minor AS TEXT) AS credit FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id WHERE jl.journal_entry_id=? ORDER BY jl.line_no').all(journal.id);
 assert.deepEqual(lines.map(x=>[x.control_key,x.debit,x.credit]),[['grni','1000','0'],['accounts_payable','0','1000']]);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM supplier_ledger_entries WHERE supplier_invoice_id=?').get(posted.body.invoice.id).n,1);
 const duplicate=await handler({method:'POST',path:'/api/v1/purchase-invoices',
  headers:{...headers,'idempotency-key':'purchasing-invoice-02'},
  body:{supplierId,goodsReceiptId:receipt.id,invoiceNumber:'SUP-INV-002',invoiceDate:'2026-06-01',currencyCode:'YER'}});
 assert.equal(duplicate.status,409);
 const receipt2=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'PUR-GR-002',
  sourceType:'supplier',receivedAt:now,idempotencyKey:'purchasing-receipt-02',now});
 addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt2.id,productId:product.id,
  productUnitId:product.baseProductUnitId,quantityNumerator:5,batchNumber:'PUR-LOT-2',expiryDate:'2027-01-01',
  locationId:location.id,unitCostScaled:'1000000',idempotencyKey:'purchasing-line-02',now});
 postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt2.id,idempotencyKey:'purchasing-post-02',now});
 const wrongCurrency=await handler({method:'POST',path:'/api/v1/purchase-invoices',
  headers:{...headers,'idempotency-key':'purchasing-invoice-03'},
  body:{supplierId,goodsReceiptId:receipt2.id,invoiceNumber:'SUP-INV-003',invoiceDate:'2026-06-01',currencyCode:'USD'}});
 assert.equal(wrongCurrency.status,400);
});

test('purchasing screen uses authenticated platform commands and documents the strict GRNI match',()=>{
 const html=readFileSync(new URL('../public/purchasing.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/purchasing.js',import.meta.url),'utf8');
 const docs=readFileSync(new URL('../../docs/planning/phase-2/m9/screen-api-contract.md',import.meta.url),'utf8');
 assert.match(html,/id="supplier-form"/);assert.match(html,/id="invoice-form"/);
 assert.match(js,/startWorkspace/);assert.match(js,/\/purchase-invoices/);assert.match(js,/\/purchase-receipts/);assert.match(js,/\/supplier-payments/);assert.match(js,/\/supplier-returns/);assert.match(html,/id="supplier-payment-form"/);assert.match(html,/id="supplier-return-form"/);
 assert.match(js,/function commandKey\(form\)/);assert.match(js,/form\.addEventListener\('input',reset\);form\.addEventListener\('change',reset\)/);
 const paymentForm=js.slice(js.indexOf("$('#supplier-payment-form').addEventListener"),js.indexOf('async function loadReturnableLines()'));
 assert.match(paymentForm,/idempotencyKey:commandKey\(form\)/);assert.match(paymentForm,/resetCommandKey\(form\);form\.reset\(\)/);assert.doesNotMatch(paymentForm,/idempotencyKey:makeKey\(\)/);
 assert.match(paymentForm,/تم ترحيل دفعة المورد بنجاح، لكن تعذر تحديث السجل/);
 const returnForm=js.slice(js.indexOf("$('#supplier-return-form').addEventListener"),js.indexOf('function buttonEl('));
 assert.match(returnForm,/idempotencyKey:commandKey\(form\)/);assert.match(returnForm,/resetCommandKey\(form\);form\.reset\(\)/);assert.doesNotMatch(returnForm,/idempotencyKey:makeKey\(\)/);
 const toggleFn=js.slice(js.indexOf('async function toggleSupplier('),js.indexOf("$('#refresh').addEventListener"));
 assert.match(toggleFn,/idempotencyKey:supplierStatusKey\(supplier\.id,isActive\)/);assert.match(toggleFn,/supplierStatusKeys\.delete\(supplier\.id\)/);assert.doesNotMatch(toggleFn,/idempotencyKey:makeKey\(\)/);
 assert.match(toggleFn,/setAttribute\('aria-busy','true'\)/);assert.match(toggleFn,/لكن تعذر تحديث السجل/);
 assert.doesNotMatch(js,/localStorage|sessionStorage|sqlite|accounts_payable|journal_entries/);
 assert.match(docs,/## 22\. Supplier master and supplier invoices/);assert.match(docs,/## 24\. Supplier returns and credit notes/);
});
