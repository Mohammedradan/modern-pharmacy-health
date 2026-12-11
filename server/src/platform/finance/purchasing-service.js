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
  i.currency_code,CAST(i.total_minor AS TEXT) AS total_minor,i.status,i.posted_at
  FROM supplier_invoices i JOIN suppliers s ON s.id=i.supplier_id AND s.branch_id=i.branch_id
  WHERE i.branch_id=? ORDER BY i.invoice_date DESC,i.created_at DESC`).all(branchId);
}
