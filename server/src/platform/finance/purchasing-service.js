import {createHash,randomUUID} from 'node:crypto';
import {appendAuditEvent} from '../services/audit.js';
import {assertPermission} from '../services/authorization.js';
import {postJournalInTransaction} from '../accounting/journal.js';
import {applySupplierReturnWacInTransaction} from '../accounting/wac.js';

const MAX=9_223_372_036_854_775_807n;
export class PurchasingConflictError extends Error {constructor(message='Purchase document conflicts with current state.'){super(message);this.code='PURCHASING_CONFLICT';}}
export class PurchasingIdempotencyError extends Error {constructor(){super('Idempotency key conflicts with a different request.');this.code='IDEMPOTENCY_CONFLICT';}}
function iso(value,name='timestamp'){if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)throw new TypeError(name+' must be normalized UTC ISO-8601.');return value;}
function date(value,name,optional=false){if((value===null||value===undefined||value==='')&&optional)return null;if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||new Date(value+'T00:00:00.000Z').toISOString().slice(0,10)!==value)throw new TypeError(name+' must be a valid YYYY-MM-DD date.');return value;}
function text(value,name,max=160){if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw new TypeError(name+' is required and must not exceed '+max+' characters.');return value.trim();}
function minor(value,name){if(!(typeof value==='string'&&/^\d+$/.test(value))&&!(typeof value==='number'&&Number.isSafeInteger(value)))throw new TypeError(name+' must be an integer amount in minor units.');const n=BigInt(value);if(n<0n||n>MAX)throw new RangeError(name+' must be a non-negative SQLite integer.');return n;}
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
function serializeSupplier(row){
 return {id:row.id,branchId:row.branch_id,code:row.supplier_code,name:row.name,
  phone:row.phone,email:row.email,taxNumber:row.tax_number,address:row.address,
  isActive:row.is_active===1,createdAt:row.created_at,updatedAt:row.updated_at};
}

export function updateSupplier(db,{actorUserId,branchId,supplierId,code,name,phone,email,taxNumber,address,idempotencyKey,now=new Date().toISOString()}){
 const at=iso(now);
 const optional=(v,n,m)=>v===undefined?undefined:(v===null||v===''?null:text(v,n,m));
 const input={
  code:code===undefined?undefined:text(code,'supplier code',40).toUpperCase(),
  name:name===undefined?undefined:text(name,'supplier name',160),
  phone:optional(phone,'phone',40),
  email:optional(email,'email',160),
  taxNumber:optional(taxNumber,'taxNumber',80),
  address:optional(address,'address',300)
 };
 return command(db,{actorUserId,branchId,operation:'purchasing.supplier.update',key:idempotencyKey,request:{supplierId,...input},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'purchasing.supplier.manage',branchId});
  const current=db.prepare('SELECT * FROM suppliers WHERE id=? AND branch_id=?').get(supplierId,branchId);
  if(!current)throw new PurchasingConflictError('Supplier is unavailable.');
  if(input.code!==undefined&&input.code!==current.supplier_code&&
    db.prepare('SELECT 1 FROM suppliers WHERE branch_id=? AND supplier_code=? AND id<>?').get(branchId,input.code,supplierId))
   throw new PurchasingConflictError('Supplier code is already in use.');
  const next={
   code:input.code===undefined?current.supplier_code:input.code,
   name:input.name===undefined?current.name:input.name,
   phone:input.phone===undefined?current.phone:input.phone,
   email:input.email===undefined?current.email:input.email,
   taxNumber:input.taxNumber===undefined?current.tax_number:input.taxNumber,
   address:input.address===undefined?current.address:input.address
  };
  const before=serializeSupplier(current);
  db.prepare('UPDATE suppliers SET supplier_code=?,name=?,phone=?,email=?,tax_number=?,address=?,updated_at=? WHERE id=?')
   .run(next.code,next.name,next.phone,next.email,next.taxNumber,next.address,at,supplierId);
  appendAuditEvent(db,{actorUserId,branchId,action:'purchasing.supplier.updated',entityType:'supplier',entityId:supplierId,
   before:{code:before.code,name:before.name,phone:before.phone,email:before.email,taxNumber:before.taxNumber,address:before.address},
   after:{code:next.code,name:next.name,phone:next.phone,email:next.email,taxNumber:next.taxNumber,address:next.address},
   requestId:randomUUID(),occurredAt:at});
  return serializeSupplier(db.prepare('SELECT * FROM suppliers WHERE id=?').get(supplierId));
 });
}

export function setSupplierActive(db,{actorUserId,branchId,supplierId,isActive,idempotencyKey,now=new Date().toISOString()}){
 if(typeof isActive!=='boolean')throw new TypeError('isActive must be a boolean.');
 const at=iso(now);
 return command(db,{actorUserId,branchId,operation:'purchasing.supplier.status',key:idempotencyKey,request:{supplierId,isActive},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'purchasing.supplier.manage',branchId});
  const current=db.prepare('SELECT * FROM suppliers WHERE id=? AND branch_id=?').get(supplierId,branchId);
  if(!current)throw new PurchasingConflictError('Supplier is unavailable.');
  const wasActive=current.is_active===1;
  if(wasActive===isActive)return {id:supplierId,isActive,changed:false};
  db.prepare('UPDATE suppliers SET is_active=?,updated_at=? WHERE id=?').run(isActive?1:0,at,supplierId);
  appendAuditEvent(db,{actorUserId,branchId,action:isActive?'purchasing.supplier.reactivated':'purchasing.supplier.deactivated',entityType:'supplier',entityId:supplierId,
   before:{isActive:wasActive,code:current.supplier_code},after:{isActive,code:current.supplier_code},
   requestId:randomUUID(),occurredAt:at});
  return {id:supplierId,isActive,changed:true};
 });
}

export function listSuppliers(db,{branchId,includeInactive=false}={}){
 return db.prepare('SELECT id,supplier_code AS code,name,phone,email,tax_number AS taxNumber,address,is_active AS isActive,created_at AS createdAt FROM suppliers WHERE branch_id=? AND (?=1 OR is_active=1) ORDER BY supplier_code,id')
  .all(branchId,includeInactive?1:0).map(x=>({...x,isActive:x.isActive===1}));
}
export function receiptValue(db,branchId,goodsReceiptId,scale){
  const lines=db.prepare(`SELECT CAST(l.base_quantity AS TEXT) AS base_quantity,CAST(l.rejected_quantity_base AS TEXT) AS rejected_quantity_base,CAST(l.unit_cost_scaled AS TEXT) AS unit_cost_scaled,sl.location_type
   FROM goods_receipt_lines l JOIN stock_locations sl ON sl.id=l.location_id AND sl.branch_id=l.branch_id
   WHERE l.receipt_id=? AND l.branch_id=?`).all(goodsReceiptId,branchId);
  let valueScaled=0n;
  for(const line of lines){const accepted=BigInt(line.base_quantity)-BigInt(line.rejected_quantity_base);if(accepted>0n&&line.location_type==='saleable')valueScaled+=accepted*BigInt(line.unit_cost_scaled);}
  return minorFromScaled(valueScaled,scale);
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
  const expected=receiptValue(db,branchId,goodsReceiptId,base.minor_unit_scale);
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
 if(!row) return null;
 // The invoice is valued from its posted goods receipt, so its lines are read-only.
 row.lines=db.prepare(`SELECT l.id,p.name AS product_name,p.sku,sl.code AS location_code,
  CAST(l.base_quantity AS TEXT) AS quantity_base,CAST(l.rejected_quantity_base AS TEXT) AS rejected_base,
  CAST(l.unit_cost_scaled AS TEXT) AS unit_cost_scaled,l.batch_number,l.expiry_date
  FROM goods_receipt_lines l JOIN products p ON p.id=l.product_id
  JOIN stock_locations sl ON sl.id=l.location_id AND sl.branch_id=l.branch_id
  WHERE l.receipt_id=? AND l.branch_id=? ORDER BY l.rowid`).all(row.goods_receipt_id,branchId);
 return row;
}
export function listSupplierInvoices(db,{branchId,supplierId=null}={}){
 return db.prepare(`SELECT i.id,i.supplier_id,s.name AS supplier_name,i.goods_receipt_id,i.invoice_number,i.invoice_date,i.due_date,
  i.currency_minor_scale,i.currency_code,CAST(i.total_minor AS TEXT) AS total_minor,
  CAST(COALESCE((SELECT SUM(a.amount_minor) FROM supplier_payment_allocations a WHERE a.branch_id=i.branch_id AND a.supplier_invoice_id=i.id),0) AS TEXT) AS paid_minor,
  CAST(i.total_minor-COALESCE((SELECT SUM(a.amount_minor) FROM supplier_payment_allocations a WHERE a.branch_id=i.branch_id AND a.supplier_invoice_id=i.id),0)
   -COALESCE((SELECT SUM(ra.amount_minor) FROM supplier_return_ledger_entries ra WHERE ra.branch_id=i.branch_id
      AND ra.supplier_return_id IN (SELECT sr.id FROM supplier_returns sr WHERE sr.supplier_invoice_id=i.id AND sr.branch_id=i.branch_id)),0) AS TEXT) AS outstanding_minor,
  CAST(COALESCE((SELECT SUM(ra.amount_minor) FROM supplier_return_ledger_entries ra WHERE ra.branch_id=i.branch_id
      AND ra.supplier_return_id IN (SELECT sr.id FROM supplier_returns sr WHERE sr.supplier_invoice_id=i.id AND sr.branch_id=i.branch_id)),0) AS TEXT) AS returned_minor,
  i.status,i.posted_at
  FROM supplier_invoices i JOIN suppliers s ON s.id=i.supplier_id AND s.branch_id=i.branch_id
  WHERE i.branch_id=? AND (? IS NULL OR i.supplier_id=?) ORDER BY i.invoice_date DESC,i.created_at DESC`).all(branchId,supplierId,supplierId);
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
    CAST(COALESCE((SELECT SUM(pa.amount_minor) FROM supplier_payment_allocations pa WHERE pa.branch_id=i.branch_id AND pa.supplier_invoice_id=i.id),0) AS TEXT) AS paid_minor,
  CAST(COALESCE((SELECT SUM(ra.amount_minor) FROM supplier_return_ledger_entries ra JOIN supplier_returns sr ON sr.id=ra.supplier_return_id AND sr.branch_id=ra.branch_id WHERE sr.supplier_invoice_id=i.id AND sr.branch_id=i.branch_id),0) AS TEXT) AS returned_minor
    FROM supplier_invoices i WHERE i.id=? AND i.branch_id=? AND i.status='posted'`).get(a.invoiceId,branchId));
  if(invoiceRows.some(x=>!x))throw new PurchasingConflictError('Every allocated supplier invoice must be posted in this branch.');
  const supplierId=invoiceRows[0].supplier_id;
  if(invoiceRows.some(x=>x.supplier_id!==supplierId||x.currency_code!==base.code))
   throw new PurchasingConflictError('A supplier payment can only allocate to one supplier and the active base currency.');
  for(let i=0;i<normalized.length;i++){
   const row=invoiceRows[i],allocation=normalized[i];
   if(allocation.amountMinor>BigInt(row.total_minor)-BigInt(row.paid_minor)-BigInt(row.returned_minor))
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

export function listSupplierReturnableLines(db,{branchId,invoiceId}={}){
 return db.prepare(`SELECT grl.id AS receipt_line_id,grl.product_id,p.sku,p.name AS product_name,
  b.id AS batch_id,b.batch_number,b.expiry_date,sl.id AS location_id,sl.code AS location_code,sl.location_type,
  CAST(grl.base_quantity-grl.rejected_quantity_base-COALESCE((SELECT SUM(srl.quantity_base)
   FROM supplier_return_lines srl JOIN supplier_returns sr ON sr.id=srl.supplier_return_id AND sr.branch_id=srl.branch_id
   WHERE srl.goods_receipt_line_id=grl.id AND sr.status IN ('pending','posted')),0) AS TEXT) AS remaining_receipt_quantity,
  CAST(MAX(ib.on_hand_base-ib.reserved_base,0) AS TEXT) AS available_quantity,
  CAST(grl.unit_cost_scaled AS TEXT) AS original_unit_cost_scaled
  FROM supplier_invoices i JOIN goods_receipt_lines grl ON grl.receipt_id=i.goods_receipt_id AND grl.branch_id=i.branch_id
  JOIN products p ON p.id=grl.product_id
  JOIN batches b ON b.receipt_line_id=grl.id AND b.branch_id=grl.branch_id
  JOIN inventory_balances ib ON ib.batch_id=b.id AND ib.branch_id=b.branch_id
  JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id AND sl.is_active=1
   AND sl.location_type='saleable' AND sl.id=grl.location_id
  WHERE i.id=? AND i.branch_id=? AND i.status='posted' AND grl.base_quantity>grl.rejected_quantity_base
   AND ib.on_hand_base>ib.reserved_base
  ORDER BY grl.id,sl.code`).all(invoiceId,branchId).map(row=>({...row,
   returnable_quantity_base:(BigInt(row.remaining_receipt_quantity)<BigInt(row.available_quantity)?
    BigInt(row.remaining_receipt_quantity):BigInt(row.available_quantity)).toString()}));
}
export function postSupplierReturn(db,{actorUserId,branchId,invoiceId,returnNumber,returnDate,reason,lines,idempotencyKey,now=new Date().toISOString()}){
 const at=iso(now),number=text(returnNumber,'returnNumber',80),issued=date(returnDate,'returnDate'),why=text(reason,'reason',500);
 if(issued>at.slice(0,10))throw new TypeError('Supplier return date cannot be in the future.');
 if(!Array.isArray(lines)||lines.length<1||lines.length>50)throw new TypeError('One to 50 supplier return lines are required.');
 const normalized=lines.map((line,index)=>({receiptLineId:text(line.receiptLineId,'lines['+index+'].receiptLineId',80),
  locationId:text(line.locationId,'lines['+index+'].locationId',80),quantityBase:minor(line.quantityBase,'lines['+index+'].quantityBase')}));
 if(normalized.some(x=>x.quantityBase<=0n)||new Set(normalized.map(x=>x.receiptLineId)).size!==normalized.length)
  throw new TypeError('Return quantities must be positive and each receipt line may appear only once.');
 return command(db,{actorUserId,branchId,operation:'purchasing.supplier_return.post',key:idempotencyKey,
  request:{invoiceId,returnNumber:number,returnDate:issued,reason:why,lines:normalized.map(x=>({...x,quantityBase:String(x.quantityBase)}))},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'purchasing.return.post',branchId});
  const invoice=db.prepare(`SELECT i.id,i.supplier_id,i.goods_receipt_id,i.invoice_date,i.currency_code,i.total_minor
   FROM supplier_invoices i WHERE i.id=? AND i.branch_id=? AND i.status='posted'`).get(invoiceId,branchId);
  if(!invoice)throw new PurchasingConflictError('Posted supplier invoice is unavailable in this branch.');
  if(issued<invoice.invoice_date)throw new TypeError('Supplier return date cannot precede the invoice date.');
  const base=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!base||invoice.currency_code!==base.code)throw new PurchasingConflictError('Supplier returns currently require the active base currency.');
  const prepared=[];let vendorValueScaled=0n;
  for(const line of normalized){
   const row=db.prepare(`SELECT grl.id,grl.product_id,grl.base_quantity,grl.rejected_quantity_base,grl.unit_cost_scaled,
    b.id AS batch_id,sl.id AS location_id,sl.location_type,ib.on_hand_base,ib.reserved_base
    FROM goods_receipt_lines grl JOIN batches b ON b.receipt_line_id=grl.id AND b.branch_id=grl.branch_id
    JOIN inventory_balances ib ON ib.batch_id=b.id AND ib.branch_id=b.branch_id
    JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id AND sl.location_type='saleable' AND sl.id=grl.location_id
    WHERE grl.id=? AND grl.branch_id=? AND grl.receipt_id=? AND sl.id=? AND sl.is_active=1`)
    .get(line.receiptLineId,branchId,invoice.goods_receipt_id,line.locationId);
   if(!row)throw new PurchasingConflictError('Return line must reference available stock from this invoice receipt.');
   const already=BigInt(db.prepare(`SELECT COALESCE(SUM(srl.quantity_base),0) AS quantity FROM supplier_return_lines srl
    JOIN supplier_returns sr ON sr.id=srl.supplier_return_id AND sr.branch_id=srl.branch_id
    WHERE srl.goods_receipt_line_id=? AND sr.status IN ('pending','posted')`).get(line.receiptLineId).quantity);
   const receiptRemaining=BigInt(row.base_quantity)-BigInt(row.rejected_quantity_base)-already;
   const available=BigInt(row.on_hand_base)-BigInt(row.reserved_base);
   if(line.quantityBase>receiptRemaining||line.quantityBase>available)
    throw new PurchasingConflictError('Return quantity exceeds the unreturned accepted quantity or available unreserved stock.');
   const scaled=line.quantityBase*BigInt(row.unit_cost_scaled);
   vendorValueScaled+=scaled;
   if(vendorValueScaled>MAX)throw new RangeError('Supplier return credit exceeds supported inventory value.');
   prepared.push({...line,productId:row.product_id,batchId:row.batch_id,locationType:row.location_type,
    originalUnitCostScaled:BigInt(row.unit_cost_scaled),vendorValueScaled:scaled,lineId:randomUUID()});
  }
  const credit=minorFromScaled(vendorValueScaled,base.minor_unit_scale);
  if(credit<=0n||credit>MAX)throw new PurchasingConflictError('Supplier return value must be a positive base-currency amount.');
  const paid=BigInt(db.prepare('SELECT COALESCE(SUM(amount_minor),0) AS amount FROM supplier_payment_allocations WHERE branch_id=? AND supplier_invoice_id=?')
   .get(branchId,invoiceId).amount);
  const returned=BigInt(db.prepare(`SELECT COALESCE(SUM(amount_minor),0) AS amount FROM supplier_return_ledger_entries
   WHERE branch_id=? AND supplier_return_id IN (SELECT id FROM supplier_returns WHERE branch_id=? AND supplier_invoice_id=?)`)
   .get(branchId,branchId,invoiceId).amount);
  if(credit>BigInt(invoice.total_minor)-paid-returned)
   throw new PurchasingConflictError('Supplier credit note cannot exceed the invoice outstanding balance after payments and previous returns.');
  const returnId=randomUUID();
  db.prepare(`INSERT INTO supplier_returns(id,branch_id,supplier_id,supplier_invoice_id,return_number,return_date,currency_code,
   currency_minor_scale,total_minor,status,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`)
   .run(returnId,branchId,invoice.supplier_id,invoiceId,number,issued,base.code,base.minor_unit_scale,credit,why,actorUserId,at);
  const valuation=applySupplierReturnWacInTransaction(db,{actorUserId,branchId,returnId,postingDate:issued,
   vendorCreditMinor:String(credit),lines:prepared.map(x=>({lineId:x.lineId,productId:x.productId,quantityBase:String(x.quantityBase)})),now:at});
  const divisor=10n**BigInt(6-Number(base.minor_unit_scale));
  let allocatedCredit=0n;
  for(let i=0;i<prepared.length;i++){
   const line=prepared[i];
   line.creditMinor=i===prepared.length-1?credit-allocatedCredit:line.vendorValueScaled/divisor;
   allocatedCredit+=line.creditMinor;
  }
  const movementId=randomUUID();
  db.prepare(`INSERT INTO stock_movements(id,branch_id,movement_type,source_type,source_id,status,occurred_at,reason)
   VALUES(?,?, 'return_out','supplier_return',?,'draft',?,?)`).run(movementId,branchId,returnId,at,why);
  db.prepare(`UPDATE supplier_returns SET inventory_movement_id=? WHERE id=? AND branch_id=? AND status='pending'`)
   .run(movementId,returnId,branchId);
  const valuationByLine=new Map(valuation.valuations.map(x=>[x.lineId,x]));
  for(const line of prepared){
   const v=valuationByLine.get(line.lineId);
   db.prepare(`INSERT INTO supplier_return_lines(id,branch_id,supplier_return_id,goods_receipt_line_id,product_id,batch_id,
    location_id,quantity_base,original_unit_cost_scaled,credit_minor,carrying_value_scaled,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(line.lineId,branchId,returnId,line.receiptLineId,line.productId,line.batchId,line.locationId,line.quantityBase,
     line.originalUnitCostScaled,line.creditMinor,BigInt(v.carryingValueScaled),at);
   db.prepare(`INSERT INTO stock_movement_lines(id,movement_id,branch_id,product_id,batch_id,from_location_id,to_location_id,
    quantity_base,unit_cost_scaled,line_value_scaled,receipt_line_id,created_at,supplier_return_line_id)
    VALUES(?,?,?,?,?,?,NULL,?,?,?,NULL,?,?)`)
    .run(randomUUID(),movementId,branchId,line.productId,line.batchId,line.locationId,line.quantityBase,
     BigInt(v.unitCostScaled),BigInt(v.carryingValueScaled),at,line.lineId);
   const changed=db.prepare(`UPDATE inventory_balances SET on_hand_base=on_hand_base-?,updated_at=?,last_movement_id=?
    WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=? AND on_hand_base-reserved_base>=?`)
    .run(line.quantityBase,at,movementId,branchId,line.locationId,line.productId,line.batchId,line.quantityBase);
   if(changed.changes!==1)throw new PurchasingConflictError('Stock changed while posting supplier return.');
  }
  db.prepare(`UPDATE stock_movements SET status='posted',posted_at=?,posted_by=? WHERE id=? AND branch_id=? AND status='draft'`)
   .run(at,actorUserId,movementId,branchId);
  db.prepare(`UPDATE supplier_returns SET status='posted',posted_by=?,posted_at=?
   WHERE id=? AND branch_id=? AND status='pending'`).run(actorUserId,at,returnId,branchId);
  db.prepare(`INSERT INTO supplier_return_ledger_entries(id,branch_id,supplier_id,supplier_return_id,entry_type,amount_minor,currency_code,actor_user_id,created_at)
   VALUES(?,?,?,?,'return_debit',?,?,?,?)`).run(randomUUID(),branchId,invoice.supplier_id,returnId,credit,base.code,actorUserId,at);
  audit(db,{actorUserId,branchId,action:'purchasing.supplier_return.posted',type:'supplier_return',id:returnId,
   after:{invoiceId,supplierId:invoice.supplier_id,returnNumber:number,creditMinor:String(credit),currencyCode:base.code,
    inventoryMovementId:movementId,journalCarryingMinor:valuation.carryingMinor,varianceMinor:valuation.varianceMinor},now:at});
  return {id:returnId,branchId,supplierId:invoice.supplier_id,invoiceId,returnNumber:number,returnDate:issued,
   currencyCode:base.code,totalMinor:String(credit),carryingMinor:valuation.carryingMinor,status:'posted',
   inventoryMovementId:movementId,reason:why,postedAt:at};
 });
}
export function listSupplierReturns(db,{branchId,workspace=false}={}){
 return db.prepare(`SELECT ${workspace?'r.currency_minor_scale,':''}r.id,r.supplier_invoice_id AS invoice_id,i.invoice_number,s.name AS supplier_name,
  r.return_number,r.return_date,r.currency_code,CAST(r.total_minor AS TEXT) AS total_minor,r.reason,
  r.inventory_movement_id,r.status,r.posted_at
  FROM supplier_returns r JOIN suppliers s ON s.id=r.supplier_id AND s.branch_id=r.branch_id
  JOIN supplier_invoices i ON i.id=r.supplier_invoice_id AND i.branch_id=r.branch_id
  WHERE r.branch_id=? ORDER BY r.return_date DESC,r.created_at DESC`).all(branchId);
}

export function listSupplierPayments(db,{branchId,workspace=false}={}){
 return db.prepare(`SELECT ${workspace?'p.currency_minor_scale,':''}p.id,p.supplier_id,s.name AS supplier_name,p.currency_code,CAST(p.amount_minor AS TEXT) AS amount_minor,
  pm.method_type AS payment_method,p.external_reference,p.cash_shift_id,p.paid_at,p.status
  FROM supplier_payments p JOIN suppliers s ON s.id=p.supplier_id AND s.branch_id=p.branch_id
  JOIN payment_methods pm ON pm.id=p.payment_method_id AND pm.branch_id=p.branch_id
  WHERE p.branch_id=? ORDER BY p.paid_at DESC,p.created_at DESC`).all(branchId);
}
