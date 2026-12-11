import {createHash,randomUUID} from 'node:crypto';
import {appendAuditEvent} from '../audit.js';
import {assertPermission} from '../authorization.js';
import {postJournalInTransaction} from '../accounting/journal.js';

const MAX=9_223_372_036_854_775_807n;
export class PurchasingConflictError extends Error {constructor(message='Purchase document conflicts with current state.'){super(message);this.code='PURCHASING_CONFLICT';}}
export class PurchasingIdempotencyError extends Error {constructor(){super('Idempotency key conflicts with a different request.');this.code='IDEMPOTENCY_CONFLICT';}}
function iso(value,name='timestamp'){if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)throw new TypeError(name+' must be normalized UTC ISO-8601.');return value;}
function date(value,name,optional=false){if((value===null||value===undefined||value==='')&&optional)return null;if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||new Date(value+'T00:00:00.000Z').toISOString().slice(0,10)!==value)throw new TypeError(name+' must be a valid YYYY-MM-DD date.');return value;}
function text(value,name,max=160){if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw new TypeError(name+' is required and must not exceed '+max+' characters.');return value.trim();}
function minor(value,name){if(!(typeof value==='string'&&/^\\d+$/.test(value))&&!(typeof value==='number'&&Number.isSafeInteger(value)))throw new TypeError(name+' must be an integer amount in minor units.');const n=BigInt(value);if(n<0n||n>MAX)throw new RangeError(name+' must be a non-negative SQLite integer.');return n;}
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
function command(db,{actorUserId,branchId,operation,key,request,now},work){
 const idem=text(key,'Idempotency-Key',128);if(idem.length<8)throw new TypeError('Idempotency-Key must contain at least 8 characters.');
 const scope=actorUserId+':'+branchId,hash=createHash('sha256').update(JSON.stringify(canonical(request??{}))).digest('hex');
 db.exec('BEGIN IMMEDIATE');try{
  const old=db.prepare('SELECT request_hash,status,response_json,expires_at FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').get(scope,operation,idem);
  if(old&&old.expires_at>now){if(old.request_hash!==hash||old.status!=='succeeded'||!old.response_json)throw new PurchasingIdempotencyError();const out=JSON.parse(old.response_json);db.exec('COMMIT');return out;}
  if(old)db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,idem);
  db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,created_at,expires_at) VALUES(?,?,?,?,?,?,'processing',?,?)")
   .run(randomUUID(),actorUserId,scope,operation,idem,hash,now,new Date(Date.parse(now)+30*86400000).toISOString());
  const out=work();db.prepare("UPDATE idempotency_keys SET status='succeeded',resource_type='purchasing_document',resource_id=?,response_json=? WHERE client_scope=? AND operation=? AND idempotency_key=?")
   .run(out.id??null,JSON.stringify(out),scope,operation,idem);db.exec('COMMIT');return out;
 }catch(e){db.exec('ROLLBACK');throw e;}
}
function audit(db,{actorUserId,branchId,action,type,id,after,now}){appendAuditEvent(db,{actorUserId,branchId,action,entityType:type,entityId:id,after,requestId:randomUUID(),occurredAt:now});}
function minorFromScaled(value,minorScale){const n=BigInt(value),d=10n**BigInt(6-Number(minorScale));return (2n*n+d)/(2n*d);}
export function createSupplier(db,{actorUserId,branchId,code,name,phone=null,email=null,taxNumber=null,address=null,idempotencyKey,now=new Date().toISOString()}){
 const at=iso(now),supplierCode=text(code,'supplier code',40).toUpperCase(),supplierName=text(name,'supplier name',160);
 const optional=(v,n,m)=>v===null||v===undefined||v===''?null:text(v,n,m);
 const contact={phone:optional(phone,'phone',40),email:optional(email,'email',160),taxNumber:optional(taxNumber,'taxNumber',80),address:optional(address,'address',300)};
 return command(db,{actorUserId,branchId,operation:'purchasing.supplier.create',key:idempotencyKey,request:{code:supplierCode,name:supplierName,...contact},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'purchasing.supplier.manage',branchId});
  const id=randomUUID();db.prepare('INSERT INTO suppliers(id,branch_id,supplier_code,name,phone,email,tax_number,address,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
   .run(id,branchId,supplierCode,supplierName,contact.phone,contact.email,contact.taxNumber,contact.address,actorUserId,at,at);
  audit(db,{actorUserId,branchId,action:'purchasing.supplier.created',type:'supplier',id,after:{code:supplierCode,name:supplierName},now:at});
  return {id,branchId,code:supplierCode,name:supplierName,...contact,isActive:true};
 });
}
export function listSuppliers(db,{branchId,includeInactive=false}={}){
 return db.prepare('SELECT id,supplier_code AS code,name,phone,email,tax_number AS taxNumber,address,is_active AS isActive,created_at AS createdAt FROM suppliers WHERE branch_id=? AND (?=1 OR is_active=1) ORDER BY supplier_code,id')
  .all(branchId,includeInactive?1:0).map(x=>({...x,isActive:x.isActive===1}));
}
export function postSupplierInvoice(db,{actorUserId,branchId,supplierId,goodsReceiptId,invoiceNumber,invoiceDate,dueDate=null,currencyCode,idempotencyKey,now=new Date().toISOString()}){
 const at=iso(now),number=text(invoiceNumber,'invoiceNumber',80),issued=date(invoiceDate,'invoiceDate'),due=date(dueDate,'dueDate',true);
 if(due&&due<issued)throw new TypeError('Due date cannot precede invoice date.');
 return command(db,{actorUserId,branchId,operation:'purchasing.supplier_invoice.post',key:idempotencyKey,
  request:{supplierId,goodsReceiptId,invoiceNumber:number,invoiceDate:issued,dueDate:due,currencyCode},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'purchasing.invoice.post',branchId});
  const supplier=db.prepare('SELECT id,is_active FROM suppliers WHERE id=? AND branch_id=?').get(supplierId,branchId);
  if(!supplier||supplier.is_active!==1)throw new PurchasingConflictError('Supplier is not active in this branch.');
  const receipt=db.prepare("SELECT id,source_type,status,received_at FROM goods_receipts WHERE id=? AND branch_id=?").get(goodsReceiptId,branchId);
  if(!receipt||receipt.status!=='posted'||receipt.source_type!=='supplier')throw new PurchasingConflictError('A posted supplier goods receipt is required.');
  if(issued<receipt.received_at.slice(0,10)||issued>at.slice(0,10))throw new TypeError('Invoice date must be on or after receipt date and not in the future.');
  if(db.prepare('SELECT 1 FROM supplier_invoices WHERE branch_id=? AND goods_receipt_id=?').get(branchId,goodsReceiptId))
   throw new PurchasingConflictError('This goods receipt already has a supplier invoice.');
  const base=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!base||currencyCode!==base.code)throw new TypeError('Supplier invoices currently must be entered in the active base currency '+(base?.code||'')+'.');
  const lines=db.prepare(`SELECT l.base_quantity,l.rejected_quantity_base,l.unit_cost_scaled,sl.location_type
   FROM goods_receipt_lines l JOIN stock_locations sl ON sl.id=l.location_id AND sl.branch_id=l.branch_id
   WHERE l.receipt_id=? AND l.branch_id=?`).all(goodsReceiptId,branchId);
  let valueScaled=0n;
  for(const line of lines){const accepted=BigInt(line.base_quantity)-BigInt(line.rejected_quantity_base);if(accepted>0n&&line.location_type==='saleable')valueScaled+=accepted*BigInt(line.unit_cost_scaled);}
  const expected=minorFromScaled(valueScaled,base.minor_unit_scale);
  if(expected<=0n||expected>MAX)throw new PurchasingConflictError('Receipt has no positive saleable inventory value to invoice.');
  const invoiceId=randomUUID();
  db.prepare("INSERT INTO supplier_invoices(id,branch_id,supplier_id,goods_receipt_id,invoice_number,invoice_date,due_date,currency_code,currency_minor_scale,total_minor,base_currency,total_base_minor,status,posted_by,posted_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'posted',?,?,?)")
   .run(invoiceId,branchId,supplierId,goodsReceiptId,number,issued,due,base.code,base.minor_unit_scale,expected,base.code,expected,actorUserId,at,at);
  db.prepare("INSERT INTO supplier_ledger_entries(id,branch_id,supplier_id,supplier_invoice_id,entry_type,amount_minor,currency_code,actor_user_id,created_at) VALUES(?,?,?,?,'invoice_credit',?,?,?,?)")
   .run(randomUUID(),branchId,supplierId,invoiceId,expected,base.code,actorUserId,at);
  const journal=postJournalInTransaction(db,{actorUserId,branchId,sourceType:'supplier_invoice',sourceId:invoiceId,postingKind:'supplier_invoice',
   postingDate:issued,description:'Supplier invoice '+number,now:at,lines:[
    {controlKey:'grni',transactionCurrency:base.code,transactionAmountMinor:String(expected),debitBaseMinor:String(expected),creditBaseMinor:'0'},
    {controlKey:'accounts_payable',transactionCurrency:base.code,transactionAmountMinor:String(expected),debitBaseMinor:'0',creditBaseMinor:String(expected)}
   ]});
  audit(db,{actorUserId,branchId,action:'purchasing.supplier_invoice.posted',type:'supplier_invoice',id:invoiceId,
   after:{supplierId,goodsReceiptId,invoiceNumber:number,totalMinor:String(expected),currencyCode:base.code,journalId:journal.id},now:at});
  return {id:invoiceId,branchId,supplierId,goodsReceiptId,invoiceNumber:number,invoiceDate:issued,dueDate:due,
   currencyCode:base.code,totalMinor:String(expected),totalBaseMinor:String(expected),status:'posted',journalId:journal.id,postedAt:at};
 });
}
export function getSupplierInvoice(db,{branchId,invoiceId}={}){
 const row=db.prepare(`SELECT i.id,i.branch_id,i.supplier_id,s.supplier_code,s.name AS supplier_name,i.goods_receipt_id,
  i.invoice_number,i.invoice_date,i.due_date,i.currency_code,i.currency_minor_scale,CAST(i.total_minor AS TEXT) AS total_minor,
  i.base_currency,CAST(i.total_base_minor AS TEXT) AS total_base_minor,i.status,i.posted_by,i.posted_at
  FROM supplier_invoices i JOIN suppliers s ON s.id=i.supplier_id AND s.branch_id=i.branch_id
  WHERE i.id=? AND i.branch_id=?`).get(invoiceId,branchId);
 return row??null;
}
export function listSupplierInvoices(db,{branchId}={}){
 return db.prepare(`SELECT i.id,i.supplier_id,s.name AS supplier_name,i.goods_receipt_id,i.invoice_number,i.invoice_date,i.due_date,
  i.currency_code,CAST(i.total_minor AS TEXT) AS total_minor,
  CAST(COALESCE((SELECT SUM(a.amount_minor) FROM supplier_payment_allocations a WHERE a.branch_id=i.branch_id AND a.supplier_invoice_id=i.id),0) AS TEXT) AS paid_minor,
  CAST(i.total_minor-COALESCE((SELECT SUM(a.amount_minor) FROM supplier_payment_allocations a WHERE a.branch_id=i.branch_id AND a.supplier_invoice_id=i.id),0) AS TEXT) AS outstanding_minor,
  i.status,i.posted_at
  FROM supplier_invoices i JOIN suppliers s ON s.id=i.supplier_id AND s.branch_id=i.branch_id
  WHERE i.branch_id=? ORDER BY i.invoice_date DESC,i.created_at DESC`).all(branchId);
}
export function postSupplierPayment(db,{actorUserId,branchId,paymentMethodId,amountMinor,allocations,cashShiftId=null,externalReference=null,idempotencyKey,now=new Date().toISOString()}){
 const at=iso(now),amount=minor(amountMinor,'amountMinor');
 if(amount<=0n||amount>MAX)throw new RangeError('amountMinor must be a positive SQLite integer.');
 if(!Array.isArray(allocations)||allocations.length<1||allocations.length>50)throw new TypeError('One to 50 supplier invoice allocations are required.');
 const normalized=allocations.map((a,i)=>({invoiceId:text(a.invoiceId,'allocations['+i+'].invoiceId',80),amountMinor:minor(a.amountMinor,'allocations['+i+'].amountMinor')}));
 if(normalized.some(a=>a.amountMinor<=0n||a.amountMinor>MAX)||new Set(normalized.map(a=>a.invoiceId)).size!==normalized.length)
  throw new TypeError('Allocation amounts must be positive and invoice IDs must be unique.');
 const allocated=normalized.reduce((sum,a)=>sum+a.amountMinor,0n);
 if(allocated!==amount)throw new TypeError('Payment amount must exactly equal the sum of invoice allocations.');
 const reference=externalReference===null||externalReference===''?null:text(externalReference,'externalReference',120);
 const shiftId=cashShiftId===null||cashShiftId===''?null:text(cashShiftId,'cashShiftId',80);
 return command(db,{actorUserId,branchId,operation:'purchasing.supplier_payment.post',key:idempotencyKey,
  request:{paymentMethodId,amountMinor:String(amount),allocations:normalized.map(a=>({invoiceId:a.invoiceId,amountMinor:String(a.amountMinor)})),cashShiftId:shiftId,externalReference:reference},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'purchasing.payment.post',branchId});
  const method=db.prepare('SELECT id,method_type,requires_cash_shift,requires_external_reference,is_active FROM payment_methods WHERE id=? AND branch_id=?').get(paymentMethodId,branchId);
  if(!method||method.is_active!==1||!['cash','bank_transfer'].includes(method.method_type))
   throw new PurchasingConflictError('Supplier disbursement requires an active cash or bank-transfer payment method.');
  if(method.method_type==='cash'){
   if(method.requires_cash_shift!==1||!shiftId)throw new PurchasingConflictError('Cash supplier payments require an open cashier shift.');
   if(reference&&method.requires_external_reference!==1)throw new TypeError('External reference is not configured for this cash method.');
  }else{
   if(method.requires_cash_shift===1||shiftId)throw new PurchasingConflictError('Bank transfers must not use a cash shift.');
   if(!reference)throw new TypeError('A bank transfer reference is required.');
  }
  if(method.requires_external_reference===1&&!reference)throw new TypeError('This payment method requires an external reference.');
  let shift=null;
  if(method.method_type==='cash'){
   shift=db.prepare('SELECT cs.id,cs.cashbox_id,cs.cashier_user_id,cs.status,cb.currency_code FROM cash_shifts cs JOIN cashboxes cb ON cb.id=cs.cashbox_id AND cb.branch_id=cs.branch_id WHERE cs.id=? AND cs.branch_id=?').get(shiftId,branchId);
   if(!shift||shift.status!=='open'||shift.cashier_user_id!==actorUserId)
    throw new PurchasingConflictError('Cash supplier payment must use the actor own open shift in this branch.');
   const cashBalance=db.prepare("SELECT CAST(COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END),0) AS TEXT) AS balance_minor FROM cash_movements WHERE cash_shift_id=? AND branch_id=?")
    .get(shiftId,branchId);
   if(BigInt(cashBalance.balance_minor)<amount)throw new PurchasingConflictError('Cash shift has insufficient available cash for this supplier payment.');
  }
  const base=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!base)throw new PurchasingConflictError('An active base currency is required.');
  if(method.method_type==='cash'&&shift.currency_code!==base.code)
   throw new PurchasingConflictError('Cash shift currency must match the supplier payment base currency.');
  const invoiceRows=normalized.map(a=>db.prepare(`SELECT i.id,i.supplier_id,i.currency_code,CAST(i.total_minor AS TEXT) AS total_minor,
    CAST(COALESCE((SELECT SUM(pa.amount_minor) FROM supplier_payment_allocations pa WHERE pa.branch_id=i.branch_id AND pa.supplier_invoice_id=i.id),0) AS TEXT) AS paid_minor
    FROM supplier_invoices i WHERE i.id=? AND i.branch_id=? AND i.status='posted'`).get(a.invoiceId,branchId));
  if(invoiceRows.some(x=>!x))throw new PurchasingConflictError('Every allocated supplier invoice must be posted in this branch.');
  const supplierId=invoiceRows[0].supplier_id;
  if(invoiceRows.some(x=>x.supplier_id!==supplierId||x.currency_code!==base.code))
   throw new PurchasingConflictError('A supplier payment can only allocate to one supplier and the active base currency.');
  for(let i=0;i<normalized.length;i++){
   const row=invoiceRows[i],allocation=normalized[i];
   if(allocation.amountMinor>BigInt(row.total_minor)-BigInt(row.paid_minor))
    throw new PurchasingConflictError('Payment allocation exceeds the outstanding balance of invoice '+allocation.invoiceId+'.');
  }
  const paymentId=randomUUID();
  db.prepare("INSERT INTO supplier_payments(id,branch_id,supplier_id,payment_method_id,currency_code,currency_minor_scale,amount_minor,external_reference,status,cash_shift_id,paid_by,paid_at,created_at) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?)")
   .run(paymentId,branchId,supplierId,method.id,base.code,base.minor_unit_scale,amount,reference,shiftId,actorUserId,at,at);
  const allocationIds=[];
  for(const allocation of normalized){
   const allocationId=randomUUID();allocationIds.push({allocationId,amountMinor:allocation.amountMinor});
   db.prepare('INSERT INTO supplier_payment_allocations(id,branch_id,supplier_payment_id,supplier_invoice_id,supplier_id,amount_minor,currency_code,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(allocationId,branchId,paymentId,allocation.invoiceId,supplierId,allocation.amountMinor,base.code,at);
  }
  db.prepare("UPDATE supplier_payments SET status='posted' WHERE id=? AND branch_id=? AND status='pending'").run(paymentId,branchId);
  for(const allocation of allocationIds){
   db.prepare("INSERT INTO supplier_payment_ledger_entries(id,branch_id,supplier_id,supplier_payment_id,allocation_id,entry_type,amount_minor,currency_code,actor_user_id,created_at) VALUES(?,?,?,?,?,'payment_debit',?,?,?,?)")
    .run(randomUUID(),branchId,supplierId,paymentId,allocation.allocationId,allocation.amountMinor,base.code,actorUserId,at);
  }
  if(method.method_type==='cash'){
   db.prepare("INSERT INTO cash_movements(id,branch_id,cashbox_id,cash_shift_id,supplier_payment_id,movement_type,direction,amount_minor,source_type,source_id,actor_user_id,occurred_at) VALUES(?,?,?,?,?,'payment_receipt','out',?,'supplier_payment',?,?,?)")
    .run(randomUUID(),branchId,shift.cashbox_id,shiftId,paymentId,amount,paymentId,actorUserId,at);
  }
  const control=method.method_type==='cash'?'cash_on_hand':'bank_clearing';
  const journal=postJournalInTransaction(db,{actorUserId,branchId,sourceType:'supplier_payment',sourceId:paymentId,postingKind:'settlement',
   postingDate:at.slice(0,10),description:'Supplier payment '+(reference||paymentId),now:at,lines:[
    {controlKey:'accounts_payable',transactionCurrency:base.code,transactionAmountMinor:String(amount),debitBaseMinor:String(amount),creditBaseMinor:'0'},
    {controlKey:control,transactionCurrency:base.code,transactionAmountMinor:String(amount),debitBaseMinor:'0',creditBaseMinor:String(amount)}
   ]});
  audit(db,{actorUserId,branchId,action:'purchasing.supplier_payment.posted',type:'supplier_payment',id:paymentId,
   after:{supplierId,amountMinor:String(amount),currencyCode:base.code,paymentMethod:method.method_type,allocations:normalized.map(a=>({invoiceId:a.invoiceId,amountMinor:String(a.amountMinor)})),journalId:journal.id},now:at});
  return {id:paymentId,branchId,supplierId,amountMinor:String(amount),currencyCode:base.code,paymentMethod:method.method_type,
   externalReference:reference,cashShiftId:shiftId,status:'posted',journalId:journal.id,paidAt:at,
   allocations:normalized.map(a=>({invoiceId:a.invoiceId,amountMinor:String(a.amountMinor)}))};
 });
}
export function listSupplierPayments(db,{branchId}={}){
 return db.prepare(`SELECT p.id,p.supplier_id,s.name AS supplier_name,p.currency_code,CAST(p.amount_minor AS TEXT) AS amount_minor,
  pm.method_type AS payment_method,p.external_reference,p.cash_shift_id,p.paid_at,p.status
  FROM supplier_payments p JOIN suppliers s ON s.id=p.supplier_id AND s.branch_id=p.branch_id
  JOIN payment_methods pm ON pm.id=p.payment_method_id AND pm.branch_id=p.branch_id
  WHERE p.branch_id=? ORDER BY p.paid_at DESC,p.created_at DESC`).all(branchId);
}
