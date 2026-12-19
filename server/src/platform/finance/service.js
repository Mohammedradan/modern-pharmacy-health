import { createHash,randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { amountToBase,tenderEquivalentFromBase,currencyInfo } from '../accounting/fx.js';
import { postJournalInTransaction } from '../accounting/journal.js';

const MAX=9_223_372_036_854_775_807n;
export class FinanceConflictError extends Error { constructor(message='Financial document state conflicts with this command.') { super(message); this.code='FINANCE_CONFLICT'; } }
export class FinanceIdempotencyError extends Error { constructor() { super('Idempotency key conflicts with a different financial request.'); this.code='IDEMPOTENCY_CONFLICT'; } }
function iso(value) { if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value) throw new TypeError('Timestamp must be normalized UTC ISO-8601.'); return value; }
function text(value,name,max=160) { if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new TypeError(name+' is required and must not exceed '+max+' characters.'); return value.trim(); }
function positive(value,name,allowZero=false) { const n=typeof value==='bigint'?value:(typeof value==='string'&&/^\d+$/.test(value)?BigInt(value):(typeof value==='number'&&Number.isSafeInteger(value)?BigInt(value):-1n)); if(n<(allowZero?0n:1n)||n>MAX) throw new RangeError(name+' must be '+(allowZero?'a non-negative':'a positive')+' SQLite integer.'); return n; }
function canonical(value) { if(Array.isArray(value)) return value.map(canonical); if(value&&typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])); return value; }
function hash(value) { return createHash('sha256').update(JSON.stringify(canonical(value??{}))).digest('hex'); }
function command(db,{actorUserId,branchId,operation,idempotencyKey,request,now},work) {
 const key=text(idempotencyKey,'Idempotency-Key',128); if(key.length<8) throw new TypeError('Idempotency-Key must contain at least 8 characters.');
 const scope=actorUserId+':'+branchId,requestHash=hash(request); db.exec('BEGIN IMMEDIATE');
 try {
  const existing=db.prepare('SELECT request_hash,status,response_json,expires_at FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').get(scope,operation,key);
  if(existing&&existing.expires_at>now) { if(existing.request_hash!==requestHash||existing.status!=='succeeded'||!existing.response_json) throw new FinanceIdempotencyError(); const out=JSON.parse(existing.response_json); db.exec('COMMIT'); return out; }
  if(existing) db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,key);
  db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,created_at,expires_at) VALUES(?,?,?,?,?,?,'processing',?,?)")
    .run(randomUUID(),actorUserId,scope,operation,key,requestHash,now,new Date(Date.parse(now)+30*86400000).toISOString());
  const out=work();
  db.prepare("UPDATE idempotency_keys SET status='succeeded',resource_type='financial_document',resource_id=?,response_json=? WHERE client_scope=? AND operation=? AND idempotency_key=?")
    .run(out.id??out.invoiceId??out.shiftId??null,JSON.stringify(out),scope,operation,key);
  db.exec('COMMIT'); return out;
 } catch(error) { db.exec('ROLLBACK'); throw error; }
}
function audit(db,{actorUserId,branchId,action,entityType,entityId,after,now}) {
 appendAuditEvent(db,{actorUserId,branchId,action,entityType,entityId,after,requestId:randomUUID(),occurredAt:now});
}
function documentNumber(db,branchId,type,prefix,now) {
 db.prepare('INSERT OR IGNORE INTO document_sequences(branch_id,document_type,prefix,current_value,updated_at) VALUES(?,?,?,0,?)').run(branchId,type,prefix,now);
 const row=db.prepare('UPDATE document_sequences SET current_value=current_value+1,updated_at=? WHERE branch_id=? AND document_type=? RETURNING prefix,current_value').get(now,branchId,type);
 return row.prefix+'-'+String(row.current_value).padStart(6,'0');
}
function addLedgerEntry(db,{branchId,accountId,entryType,invoiceId=null,paymentId=null,amountMinor,actorUserId,now}) {
 db.prepare('INSERT INTO customer_ledger_entries(id,branch_id,account_id,entry_type,invoice_id,payment_id,amount_minor,actor_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(randomUUID(),branchId,accountId,entryType,invoiceId,paymentId,amountMinor,actorUserId,now);
}
export function createPaymentMethod(db,{actorUserId,branchId,code,name,methodType,requiresCashShift=null,requiresExternalReference=false,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now),methodCode=text(code,'code',40).toLowerCase(),methodName=text(name,'name',100);
 if(requiresCashShift!==null&&typeof requiresCashShift!=='boolean') throw new TypeError('requiresCashShift must be boolean.');
 const requires=requiresCashShift===null?methodType==='cash':requiresCashShift;
 if(!['cash','bank_transfer','mobile_wallet','card','other'].includes(methodType)||typeof requiresExternalReference!=='boolean') throw new TypeError('Payment method configuration is invalid.');
 if(methodType==='cash'&&!requires) throw new TypeError('Cash payment methods must require a cashier shift.');
 return command(db,{actorUserId,branchId,operation:'finance.payment_method.create',idempotencyKey,request:{code:methodCode,name:methodName,methodType,requiresCashShift:requires,requiresExternalReference},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'payment.method.manage',branchId});
  const id=randomUUID();
  db.prepare('INSERT INTO payment_methods(id,branch_id,code,name,method_type,requires_cash_shift,requires_external_reference,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .run(id,branchId,methodCode,methodName,methodType,requires?1:0,requiresExternalReference?1:0,actorUserId,at,at);
  audit(db,{actorUserId,branchId,action:'finance.payment_method.created',entityType:'payment_method',entityId:id,after:{code:methodCode,methodType,requiresCashShift:requires},now:at});
  return {id,code:methodCode,name:methodName,methodType,requiresCashShift:requires,requiresExternalReference};
 });
}
export function createCashbox(db,{actorUserId,branchId,code,name,currencyCode,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now),cashCode=text(code,'code',40).toUpperCase(),cashName=text(name,'name',100);
 return command(db,{actorUserId,branchId,operation:'finance.cashbox.create',idempotencyKey,request:{code:cashCode,name:cashName,currencyCode},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'cashbox.manage',branchId});
  if(!db.prepare('SELECT 1 FROM currencies WHERE code=? AND is_active=1').get(currencyCode)) throw new TypeError('An active cashbox currency is required.');
  const id=randomUUID();
  db.prepare('INSERT INTO cashboxes(id,branch_id,code,name,currency_code,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
   .run(id,branchId,cashCode,cashName,currencyCode,actorUserId,at,at);
  audit(db,{actorUserId,branchId,action:'finance.cashbox.created',entityType:'cashbox',entityId:id,after:{code:cashCode,currencyCode},now:at});
  return {id,code:cashCode,name:cashName,currencyCode};
 });
}
export function openCashShift(db,{actorUserId,branchId,cashboxId,openingFloatMinor=0,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now),opening=positive(openingFloatMinor,'openingFloatMinor',true);
 return command(db,{actorUserId,branchId,operation:'finance.cash_shift.open',idempotencyKey,request:{cashboxId,openingFloatMinor:String(opening)},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'cash.shift.open',branchId});
  const box=db.prepare('SELECT id,currency_code,is_active FROM cashboxes WHERE id=? AND branch_id=?').get(cashboxId,branchId);
  if(!box||box.is_active!==1) throw new FinanceConflictError('Cashbox is unavailable.');
  const shiftId=randomUUID();
  db.prepare("INSERT INTO cash_shifts(id,branch_id,cashbox_id,cashier_user_id,status,opened_by,opened_at,opening_float_minor) VALUES(?,?,?,?,'open',?,?,?)")
   .run(shiftId,branchId,cashboxId,actorUserId,actorUserId,at,opening);
  if(opening>0n) db.prepare("INSERT INTO cash_movements(id,branch_id,cashbox_id,cash_shift_id,movement_type,direction,amount_minor,source_type,source_id,actor_user_id,occurred_at) VALUES(?,?,?,?,'opening_float','in',?,'cash_shift',?,?,?)")
   .run(randomUUID(),branchId,cashboxId,shiftId,opening,shiftId,actorUserId,at);
  audit(db,{actorUserId,branchId,action:'finance.cash_shift.opened',entityType:'cash_shift',entityId:shiftId,after:{cashboxId,openingFloatMinor:String(opening)},now:at});
  return {id:shiftId,status:'open',cashboxId,openingFloatMinor:String(opening),currencyCode:box.currency_code};
 });
}
export function closeCashShift(db,{actorUserId,branchId,shiftId,countedCashMinor,expectedCashMinor,reason=null,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now),counted=positive(countedCashMinor,'countedCashMinor',true),why=reason===null?null:text(reason,'reason',500);
 return command(db,{actorUserId,branchId,operation:'finance.cash_shift.close',idempotencyKey,request:{shiftId,countedCashMinor:String(counted),reason:why,...(expectedCashMinor===undefined?{}:{expectedCashMinor})},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'cash.shift.close',branchId});
  const shift=db.prepare('SELECT * FROM cash_shifts WHERE id=? AND branch_id=?').get(shiftId,branchId);
  if(!shift) throw new FinanceConflictError('Cash shift is unavailable.');
  if(shift.status==='closed') return {id:shiftId,status:'closed',changed:false};
  if(shift.cashier_user_id!==actorUserId) assertPermission(db,{userId:actorUserId,permissionCode:'cash.shift.close.any',branchId});
  const sum=db.prepare("SELECT CAST(COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END),0) AS TEXT) AS expected FROM cash_movements WHERE cash_shift_id=? AND branch_id=?")
   .get(shiftId,branchId);
  const expected=BigInt(sum.expected),variance=counted-expected;
  if(expectedCashMinor!==undefined && expectedCashMinor!==String(expected)) {
   throw new FinanceConflictError('Cash balance changed during review.');
  }
  if(variance!==0n) {
   assertPermission(db,{userId:actorUserId,permissionCode:'cash.shift.close.any',branchId});
   if(!why) throw new TypeError('A reason is required for non-zero cash variance.');
   db.prepare("INSERT INTO cash_movements(id,branch_id,cashbox_id,cash_shift_id,movement_type,direction,amount_minor,source_type,source_id,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(),branchId,shift.cashbox_id,shiftId,variance>0n?'variance_in':'variance_out',variance>0n?'in':'out',variance>0n?variance:-variance,'cash_shift',shiftId,actorUserId,at);
   const box=db.prepare('SELECT currency_code FROM cashboxes WHERE id=? AND branch_id=?').get(shift.cashbox_id,branchId);
   const varianceAmount=variance>0n?variance:-variance;
   const valued=amountToBase(db,{branchId,amountMinor:varianceAmount,currencyCode:box.currency_code,at});
   const baseAmount=valued.baseMinor,rate=valued.rate;
   if(baseAmount<=0n) throw new FinanceConflictError('Cash variance must have a positive base-currency value.');
   const cashLine={controlKey:'cash_on_hand',transactionCurrency:box.currency_code,transactionAmountMinor:varianceAmount,
    fxRateId:rate.id,fxRateScaled:rate.id?rate.rateScaled:null,fxRateScale:rate.id?rate.rateScale:null};
   const varianceLine={controlKey:'cash_over_short',transactionCurrency:box.currency_code,transactionAmountMinor:varianceAmount,
    fxRateId:rate.id,fxRateScaled:rate.id?rate.rateScaled:null,fxRateScale:rate.id?rate.rateScale:null};
   const lines=variance>0n?[
    {...cashLine,debitBaseMinor:baseAmount,creditBaseMinor:0n},
    {...varianceLine,debitBaseMinor:0n,creditBaseMinor:baseAmount}
   ]:[
    {...varianceLine,debitBaseMinor:baseAmount,creditBaseMinor:0n},
    {...cashLine,debitBaseMinor:0n,creditBaseMinor:baseAmount}
   ];
   postJournalInTransaction(db,{actorUserId,branchId,sourceType:'cash_shift',sourceId:shiftId,postingKind:'variance',
    postingDate:at.slice(0,10),description:'Cash shift over/short variance',now:at,lines});
  }
  db.prepare("UPDATE cash_shifts SET status='closed',closed_by=?,closed_at=?,expected_cash_minor=?,counted_cash_minor=?,variance_minor=?,close_reason=? WHERE id=? AND branch_id=? AND status='open'")
   .run(actorUserId,at,expected,counted,variance,why,shiftId,branchId);
  audit(db,{actorUserId,branchId,action:'finance.cash_shift.closed',entityType:'cash_shift',entityId:shiftId,after:{expectedCashMinor:String(expected),countedCashMinor:String(counted),varianceMinor:String(variance),reason:why},now:at});
  return {id:shiftId,status:'closed',expectedCashMinor:String(expected),countedCashMinor:String(counted),varianceMinor:String(variance)};
 });
}
export function createCustomerAccount(db,{actorUserId,branchId,customerId,currencyCode,creditLimitMinor=0,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now),limit=positive(creditLimitMinor,'creditLimitMinor',true);
 return command(db,{actorUserId,branchId,operation:'finance.customer_account.create',idempotencyKey,request:{customerId,currencyCode,creditLimitMinor:String(limit)},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'customer.account.manage',branchId});
  if(!db.prepare('SELECT 1 FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(customerId,branchId)) throw new FinanceConflictError('Customer is unavailable to this branch.');
  if(!db.prepare('SELECT 1 FROM currencies WHERE code=? AND is_active=1').get(currencyCode)) throw new TypeError('An active account currency is required.');
  const id=randomUUID();
  db.prepare('INSERT INTO customer_accounts(id,branch_id,customer_id,currency_code,credit_limit_minor,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
   .run(id,branchId,customerId,currencyCode,limit,actorUserId,at,at);
  audit(db,{actorUserId,branchId,action:'finance.customer_account.created',entityType:'customer_account',entityId:id,after:{customerId,currencyCode,creditLimitMinor:String(limit)},now:at});
  return {id,customerId,currencyCode,creditLimitMinor:String(limit),balanceMinor:'0'};
 });
}
export function createCreditOverride(db,{actorUserId,branchId,saleId,accountId,approvedAmountMinor,reason,idempotencyKey,ttlMs=30*60_000,now=new Date().toISOString()}) {
 const at=iso(now),amount=positive(approvedAmountMinor,'approvedAmountMinor'),why=text(reason,'reason',500);
 if(!Number.isSafeInteger(ttlMs)||ttlMs<60_000||ttlMs>24*60*60_000) throw new RangeError('Credit override TTL must be between one minute and 24 hours.');
 return command(db,{actorUserId,branchId,operation:'finance.credit_override.create',idempotencyKey,request:{saleId,accountId,approvedAmountMinor:String(amount),reason:why,ttlMs},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'sales.credit.override',branchId});
  const sale=db.prepare('SELECT customer_id,currency_code,status FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId);
  const account=db.prepare('SELECT customer_id,currency_code,is_active FROM customer_accounts WHERE id=? AND branch_id=?').get(accountId,branchId);
  if(!sale||sale.status!=='posted'||!account||account.is_active!==1||sale.customer_id!==account.customer_id||sale.currency_code!==account.currency_code)
   throw new FinanceConflictError('Sale and customer account do not match an active credit relationship.');
  const id=randomUUID(),expires=new Date(Date.parse(at)+ttlMs).toISOString();
  db.prepare('INSERT INTO credit_limit_overrides(id,branch_id,account_id,sale_id,approved_amount_minor,reason,approved_by,approved_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
   .run(id,branchId,accountId,saleId,amount,why,actorUserId,at,expires);
  audit(db,{actorUserId,branchId,action:'finance.credit_override.approved',entityType:'credit_limit_override',entityId:id,after:{saleId,accountId,approvedAmountMinor:String(amount),reason:why,expiresAt:expires},now:at});
  return {id,saleId,accountId,approvedAmountMinor:String(amount),expiresAt:expires};
 });
}
export function issueInvoiceForSale(db,{actorUserId,branchId,saleId,payments=[],creditOverrideId=null,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now);
 if(creditOverrideId!==null) creditOverrideId=text(creditOverrideId,'creditOverrideId');
 if(!Array.isArray(payments)||payments.length>20) throw new TypeError('Payments must be an array with at most 20 entries.');
 const tenders=payments.map((p,i)=>({paymentMethodId:text(p.paymentMethodId,'paymentMethodId'),
  amountMinor:String(positive(p.amountMinor,'payments['+i+'].amountMinor')),
  externalReference:p.externalReference===undefined||p.externalReference===null?null:text(p.externalReference,'externalReference',120),
  cashShiftId:p.cashShiftId===undefined||p.cashShiftId===null?null:text(p.cashShiftId,'cashShiftId')}));
 return command(db,{actorUserId,branchId,operation:'finance.invoice.issue',idempotencyKey,request:{saleId,payments:tenders,creditOverrideId},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'finance.invoice.issue',branchId});
  const sale=db.prepare("SELECT s.id,s.status,s.customer_id,s.currency_code,s.currency_minor_scale,CAST(s.subtotal_minor AS TEXT) AS subtotal_minor,CAST(s.discount_minor AS TEXT) AS discount_minor,CAST(s.tax_minor AS TEXT) AS tax_minor,CAST(s.delivery_fee_minor AS TEXT) AS delivery_fee_minor,CAST(s.total_minor AS TEXT) AS total_minor,si.id AS issue_id FROM sales s JOIN sale_issues si ON si.sale_id=s.id AND si.branch_id=s.branch_id AND si.status='posted' JOIN stock_movements sm ON sm.id=si.stock_movement_id AND sm.branch_id=si.branch_id AND sm.status='posted' WHERE s.id=? AND s.branch_id=? AND s.status='posted' AND NOT EXISTS(SELECT 1 FROM stock_movements reversal WHERE reversal.branch_id=sm.branch_id AND reversal.reversal_of_id=sm.id AND reversal.status='posted')").get(saleId,branchId);
  if(!sale) throw new FinanceConflictError('Invoice requires a posted sale and stock issue.');
  if(db.prepare('SELECT 1 FROM invoices WHERE sale_id=?').get(saleId)) throw new FinanceConflictError('An invoice already exists for this sale.');
  const saleLines=db.prepare("SELECT id AS sale_line_id,product_id,product_unit_id,unit_version_no,CAST(conversion_numerator AS TEXT) AS conversion_numerator,CAST(conversion_denominator AS TEXT) AS conversion_denominator,CAST(entered_quantity_numerator AS TEXT) AS entered_quantity_numerator,CAST(entered_quantity_denominator AS TEXT) AS entered_quantity_denominator,CAST(base_quantity AS TEXT) AS base_quantity,sku_snapshot,product_name_snapshot,CAST(unit_price_minor AS TEXT) AS unit_price_minor,CAST(line_subtotal_minor AS TEXT) AS line_subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,CAST(tax_minor AS TEXT) AS tax_minor,CAST(line_total_minor AS TEXT) AS line_total_minor,currency_code FROM sale_lines WHERE sale_id=? AND branch_id=? ORDER BY line_no").all(saleId,branchId);
  if(!saleLines.length) throw new FinanceConflictError('A posted sale must contain invoice lines.');
  const total=BigInt(sale.total_minor),paid=tenders.reduce((sum,p)=>sum+BigInt(p.amountMinor),0n);
  if(paid>total) throw new FinanceConflictError('Payments cannot exceed the invoice total.');
  const credit=total-paid;
  let account=null,override=null;
  if(sale.customer_id) account=db.prepare('SELECT id,CAST(credit_limit_minor AS TEXT) AS credit_limit_minor,CAST(balance_minor AS TEXT) AS balance_minor,is_active FROM customer_accounts WHERE branch_id=? AND customer_id=? AND currency_code=?')
    .get(branchId,sale.customer_id,sale.currency_code);
  if(account&&account.is_active!==1) account=null;
  if(credit>0n) {
   if(!account||account.is_active!==1) throw new FinanceConflictError('Unpaid invoice balance requires an active customer credit account.');
   const projected=BigInt(account.balance_minor)+credit,limit=BigInt(account.credit_limit_minor);
   if(projected>limit) {
    if(!creditOverrideId) throw new FinanceConflictError('Customer credit limit would be exceeded; manager approval is required.');
    override=db.prepare('SELECT id,CAST(approved_amount_minor AS TEXT) AS approved_amount_minor,expires_at,used_at FROM credit_limit_overrides WHERE id=? AND branch_id=? AND account_id=? AND sale_id=?')
     .get(creditOverrideId,branchId,account.id,saleId);
    if(!override||override.used_at!==null||Date.parse(override.expires_at)<=Date.parse(at)||BigInt(override.approved_amount_minor)<credit)
     throw new FinanceConflictError('Credit override is missing, expired, already used or insufficient.');
   } else if(creditOverrideId) throw new FinanceConflictError('Credit override is not required within the customer limit.');
  } else if(creditOverrideId) throw new FinanceConflictError('Credit override is not needed for a fully paid invoice.');
  const invoiceBase=amountToBase(db,{branchId,amountMinor:total,currencyCode:sale.currency_code,at});
  const invoiceTaxBase=amountToBase(db,{branchId,amountMinor:BigInt(sale.tax_minor),currencyCode:sale.currency_code,at,rate:invoiceBase.rate});
  const deliveryFeeMinor=BigInt(sale.delivery_fee_minor??'0');
  if(deliveryFeeMinor<0n) throw new FinanceConflictError('Sale delivery fee is invalid.');
  const invoiceFeeBase=deliveryFeeMinor>0n
    ?amountToBase(db,{branchId,amountMinor:deliveryFeeMinor,currencyCode:sale.currency_code,at,rate:invoiceBase.rate})
    :null;
  const revenueBase=invoiceBase.baseMinor-invoiceTaxBase.baseMinor-(invoiceFeeBase?.baseMinor??0n);
  if(revenueBase<0n||invoiceBase.baseMinor<=0n) throw new FinanceConflictError('Invoice base-currency valuation is invalid.');
  const invoiceId=randomUUID(),number=documentNumber(db,branchId,'invoice','INV',at);
  db.prepare("INSERT INTO invoices(id,branch_id,invoice_number,sale_id,customer_id,currency_code,currency_minor_scale,status,settlement_status,subtotal_minor,discount_minor,tax_minor,delivery_fee_minor,total_minor,paid_minor,credit_minor,credit_override_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'draft','unsettled',0,0,0,0,0,0,0,?,?,?)")
    .run(invoiceId,branchId,number,saleId,sale.customer_id,sale.currency_code,sale.currency_minor_scale,override?.id??null,at,at);
  const insertLine=db.prepare('INSERT INTO invoice_lines(id,invoice_id,branch_id,sale_line_id,line_no,product_id,product_unit_id,unit_version_no,conversion_numerator,conversion_denominator,entered_quantity_numerator,entered_quantity_denominator,base_quantity,sku_snapshot,product_name_snapshot,unit_price_minor,line_subtotal_minor,discount_minor,tax_minor,line_total_minor,currency_code,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for(let i=0;i<saleLines.length;i++) {
   const l=saleLines[i];
   insertLine.run(randomUUID(),invoiceId,branchId,l.sale_line_id,i+1,l.product_id,l.product_unit_id,l.unit_version_no,
    BigInt(l.conversion_numerator),BigInt(l.conversion_denominator),BigInt(l.entered_quantity_numerator),BigInt(l.entered_quantity_denominator),
    BigInt(l.base_quantity),l.sku_snapshot,l.product_name_snapshot,BigInt(l.unit_price_minor),BigInt(l.line_subtotal_minor),
    BigInt(l.discount_minor),BigInt(l.tax_minor),BigInt(l.line_total_minor),l.currency_code,at);
  }
  db.prepare('UPDATE invoices SET subtotal_minor=?,discount_minor=?,tax_minor=?,delivery_fee_minor=?,total_minor=?,base_currency=?,invoice_fx_rate_id=?,invoice_fx_rate_scaled=?,invoice_fx_rate_scale=?,invoice_fx_effective_at=?,total_base_minor=? WHERE id=? AND branch_id=?')
   .run(BigInt(sale.subtotal_minor),BigInt(sale.discount_minor),BigInt(sale.tax_minor),deliveryFeeMinor,total,invoiceBase.baseCurrency,
    invoiceBase.rate.id,invoiceBase.rate.rateScaled,invoiceBase.rate.rateScale,invoiceBase.rate.effectiveAt,invoiceBase.baseMinor,invoiceId,branchId);
  const paymentIds=[];
  for(const tender of tenders) {
   const method=db.prepare('SELECT id,method_type,requires_cash_shift,requires_external_reference,is_active FROM payment_methods WHERE id=? AND branch_id=?').get(tender.paymentMethodId,branchId);
   if(!method||method.is_active!==1) throw new FinanceConflictError('Payment method is unavailable.');
   if(method.requires_external_reference===1&&!tender.externalReference) throw new TypeError('This payment method requires an external reference.');
   if(method.requires_cash_shift===1) {
    if(!tender.cashShiftId) throw new FinanceConflictError('Cash payment requires an open cashier shift.');
    const shift=db.prepare('SELECT cs.id,cs.cashbox_id,cs.cashier_user_id,cs.status,cb.currency_code FROM cash_shifts cs JOIN cashboxes cb ON cb.id=cs.cashbox_id AND cb.branch_id=cs.branch_id WHERE cs.id=? AND cs.branch_id=?').get(tender.cashShiftId,branchId);
    if(!shift||shift.status!=='open'||shift.cashier_user_id!==actorUserId||shift.currency_code!==sale.currency_code)
      throw new FinanceConflictError('Cash payment must use the cashier own open shift and matching currency.');
   } else if(tender.cashShiftId) throw new FinanceConflictError('Non-cash payment must not be attached to a cash shift.');
   const paymentBase=amountToBase(db,{branchId,amountMinor:BigInt(tender.amountMinor),currencyCode:sale.currency_code,at});
   const baseReceivable=amountToBase(db,{branchId,amountMinor:BigInt(tender.amountMinor),currencyCode:sale.currency_code,at,rate:invoiceBase.rate}).baseMinor;
   const realizedFx=paymentBase.baseMinor-baseReceivable;
   const paymentId=randomUUID();
   db.prepare("INSERT INTO payments(id,branch_id,payment_method_id,currency_code,currency_minor_scale,amount_minor,external_reference,status,cash_shift_id,received_by,created_at) VALUES(?,?,?,?,?,?,?,'pending',?,?,?)")
    .run(paymentId,branchId,method.id,sale.currency_code,sale.currency_minor_scale,BigInt(tender.amountMinor),tender.externalReference,tender.cashShiftId,actorUserId,at);
   db.prepare('INSERT INTO payment_allocations(id,branch_id,payment_id,invoice_id,amount_minor,tender_equivalent_minor,base_cash_minor,base_receivable_minor,realized_fx_base_minor,invoice_fx_rate_id,payment_fx_rate_id,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),branchId,paymentId,invoiceId,BigInt(tender.amountMinor),BigInt(tender.amountMinor),paymentBase.baseMinor,baseReceivable,realizedFx,
      invoiceBase.rate.id,paymentBase.rate.id,actorUserId,at);
   if(method.requires_cash_shift===1) {
    const shift=db.prepare('SELECT cashbox_id FROM cash_shifts WHERE id=? AND branch_id=?').get(tender.cashShiftId,branchId);
    db.prepare("INSERT INTO cash_movements(id,branch_id,cashbox_id,cash_shift_id,payment_id,movement_type,direction,amount_minor,source_type,source_id,actor_user_id,occurred_at) VALUES(?,?,?,?,?,'payment_receipt','in',?,'payment',?,?,?)")
     .run(randomUUID(),branchId,shift.cashbox_id,tender.cashShiftId,paymentId,BigInt(tender.amountMinor),paymentId,actorUserId,at);
   }
   db.prepare("UPDATE payments SET status='posted',payment_fx_rate_id=?,payment_fx_rate_scaled=?,payment_fx_rate_scale=?,payment_fx_effective_at=?,amount_base_minor=?,posted_at=? WHERE id=? AND branch_id=? AND status='pending'")
    .run(paymentBase.rate.id,paymentBase.rate.rateScaled,paymentBase.rate.rateScale,paymentBase.rate.effectiveAt,paymentBase.baseMinor,at,paymentId,branchId);
   const cashControl=method.method_type==='cash'?'cash_on_hand':'bank_clearing';
   const paymentLines=[
    {controlKey:cashControl,transactionCurrency:sale.currency_code,transactionAmountMinor:tender.amountMinor,fxRateId:paymentBase.rate.id,
      fxRateScaled:paymentBase.rate.id?paymentBase.rate.rateScaled:null,fxRateScale:paymentBase.rate.id?paymentBase.rate.rateScale:null,
      debitBaseMinor:paymentBase.baseMinor,creditBaseMinor:0n},
    {controlKey:'accounts_receivable',transactionCurrency:sale.currency_code,transactionAmountMinor:tender.amountMinor,fxRateId:invoiceBase.rate.id,
      fxRateScaled:invoiceBase.rate.id?invoiceBase.rate.rateScaled:null,fxRateScale:invoiceBase.rate.id?invoiceBase.rate.rateScale:null,
      debitBaseMinor:0n,creditBaseMinor:baseReceivable}
   ];
   if(realizedFx>0n) paymentLines.push({controlKey:'fx_gain',transactionCurrency:invoiceBase.baseCurrency,
     transactionAmountMinor:realizedFx,debitBaseMinor:0n,creditBaseMinor:realizedFx});
   else if(realizedFx<0n) paymentLines.push({controlKey:'fx_loss',transactionCurrency:invoiceBase.baseCurrency,
     transactionAmountMinor:-realizedFx,debitBaseMinor:-realizedFx,creditBaseMinor:0n});
   postJournalInTransaction(db,{actorUserId,branchId,sourceType:'payment',sourceId:paymentId,postingKind:'settlement',
     postingDate:at.slice(0,10),description:'Invoice payment settlement',now:at,lines:paymentLines});
   paymentIds.push({id:paymentId,amountMinor:tender.amountMinor,baseAmountMinor:String(paymentBase.baseMinor),realizedFxBaseMinor:String(realizedFx),methodType:method.method_type});
   audit(db,{actorUserId,branchId,action:'finance.payment.posted',entityType:'payment',entityId:paymentId,
    after:{invoiceId,amountMinor:tender.amountMinor,currencyCode:sale.currency_code,amountBaseMinor:String(paymentBase.baseMinor)},now:at});
  }
  if(override) db.prepare('UPDATE credit_limit_overrides SET used_at=?,invoice_id=? WHERE id=? AND branch_id=? AND used_at IS NULL').run(at,invoiceId,override.id,branchId);
  if(account) {
   addLedgerEntry(db,{branchId,accountId:account.id,entryType:'invoice_debit',invoiceId,amountMinor:total,actorUserId,now:at});
   for(const payment of paymentIds) addLedgerEntry(db,{branchId,accountId:account.id,entryType:'payment_credit',paymentId:payment.id,
     amountMinor:BigInt(payment.amountMinor),actorUserId,now:at});
   db.prepare('UPDATE customer_accounts SET balance_minor=?,updated_at=? WHERE id=? AND branch_id=?')
    .run(BigInt(account.balance_minor)+credit,at,account.id,branchId);
  }
  if(override) db.prepare('UPDATE credit_limit_overrides SET used_at=?,invoice_id=? WHERE id=? AND branch_id=? AND used_at IS NULL').run(at,invoiceId,override.id,branchId);
  db.prepare("UPDATE invoices SET status='issued',settlement_status=?,paid_minor=?,credit_minor=?,issued_by=?,issued_at=?,updated_at=? WHERE id=? AND branch_id=? AND status='draft'")
   .run(credit===0n?'paid':'credit',paid,credit,actorUserId,at,at,invoiceId,branchId);
  const invoiceLines=[
   {controlKey:'accounts_receivable',transactionCurrency:sale.currency_code,transactionAmountMinor:total,fxRateId:invoiceBase.rate.id,
    fxRateScaled:invoiceBase.rate.id?invoiceBase.rate.rateScaled:null,fxRateScale:invoiceBase.rate.id?invoiceBase.rate.rateScale:null,
    debitBaseMinor:invoiceBase.baseMinor,creditBaseMinor:0n}
  ];
  if(revenueBase>0n) invoiceLines.push({controlKey:'sales_revenue',transactionCurrency:sale.currency_code,
    transactionAmountMinor:total-BigInt(sale.tax_minor)-deliveryFeeMinor,fxRateId:invoiceBase.rate.id,
    fxRateScaled:invoiceBase.rate.id?invoiceBase.rate.rateScaled:null,fxRateScale:invoiceBase.rate.id?invoiceBase.rate.rateScale:null,
    debitBaseMinor:0n,creditBaseMinor:revenueBase});
  if(invoiceTaxBase.baseMinor>0n) invoiceLines.push({controlKey:'tax_payable',transactionCurrency:sale.currency_code,
    transactionAmountMinor:BigInt(sale.tax_minor),fxRateId:invoiceBase.rate.id,
    fxRateScaled:invoiceBase.rate.id?invoiceBase.rate.rateScaled:null,fxRateScale:invoiceBase.rate.id?invoiceBase.rate.rateScale:null,
    debitBaseMinor:0n,creditBaseMinor:invoiceTaxBase.baseMinor});
  if(invoiceFeeBase&&invoiceFeeBase.baseMinor>0n) invoiceLines.push({controlKey:'delivery_revenue',transactionCurrency:sale.currency_code,
    transactionAmountMinor:deliveryFeeMinor,fxRateId:invoiceBase.rate.id,
    fxRateScaled:invoiceBase.rate.id?invoiceBase.rate.rateScaled:null,fxRateScale:invoiceBase.rate.id?invoiceBase.rate.rateScale:null,
    debitBaseMinor:0n,creditBaseMinor:invoiceFeeBase.baseMinor});
  postJournalInTransaction(db,{actorUserId,branchId,sourceType:'invoice',sourceId:invoiceId,postingKind:'issue',
    postingDate:at.slice(0,10),description:'Invoice issue',now:at,lines:invoiceLines});
  audit(db,{actorUserId,branchId,action:'finance.invoice.issued',entityType:'invoice',entityId:invoiceId,
    after:{saleId,invoiceNumber:number,totalMinor:String(total),totalBaseMinor:String(invoiceBase.baseMinor),
      paidMinor:String(paid),creditMinor:String(credit),settlementStatus:credit===0n?'paid':'credit'},now:at});
  return {id:invoiceId,invoiceNumber:number,saleId,status:'issued',settlementStatus:credit===0n?'paid':'credit',
    totalMinor:String(total),totalBaseMinor:String(invoiceBase.baseMinor),paidMinor:String(paid),creditMinor:String(credit),payments:paymentIds};
 });
}
export function postInvoicePayment(db,{actorUserId,branchId,invoiceId,paymentMethodId,tenderCurrency,amountMinor,allocatedInvoiceMinor,cashShiftId=null,externalReference=null,idempotencyKey,now=new Date().toISOString()}) {
 const at=iso(now),tender=positive(amountMinor,'amountMinor'),allocated=positive(allocatedInvoiceMinor,'allocatedInvoiceMinor');
 const external=externalReference===null?null:text(externalReference,'externalReference',120);
 return command(db,{actorUserId,branchId,operation:'finance.invoice.payment.post',idempotencyKey,
  request:{invoiceId,paymentMethodId,tenderCurrency,amountMinor:String(tender),allocatedInvoiceMinor:String(allocated),cashShiftId,externalReference:external},now:at},()=>{
  assertPermission(db,{userId:actorUserId,permissionCode:'finance.payment.post',branchId});
  const invoice=db.prepare("SELECT id,customer_id,currency_code,currency_minor_scale,base_currency,invoice_fx_rate_id,invoice_fx_rate_scaled,invoice_fx_rate_scale,invoice_fx_effective_at,CAST(total_minor AS TEXT) AS total_minor,CAST(paid_minor AS TEXT) AS paid_minor,CAST(credit_minor AS TEXT) AS credit_minor,status,settlement_status FROM invoices WHERE id=? AND branch_id=?").get(invoiceId,branchId);
  if(!invoice||invoice.status!=='issued'||invoice.settlement_status==='paid') throw new FinanceConflictError('An issued invoice with an outstanding balance is required.');
  if(allocated>BigInt(invoice.credit_minor)) throw new FinanceConflictError('Invoice payment allocation exceeds its outstanding credit.');
  const method=db.prepare('SELECT id,method_type,requires_cash_shift,requires_external_reference,is_active FROM payment_methods WHERE id=? AND branch_id=?').get(paymentMethodId,branchId);
  if(!method||method.is_active!==1) throw new FinanceConflictError('Payment method is unavailable.');
  if(method.requires_external_reference===1&&!external) throw new TypeError('This payment method requires an external reference.');
  const tenderInfo=currencyInfo(db,tenderCurrency);
  if(method.requires_cash_shift===1) {
   if(!cashShiftId) throw new FinanceConflictError('Cash payment requires an open cashier shift.');
   const shift=db.prepare('SELECT cs.id,cs.cashbox_id,cs.cashier_user_id,cs.status,cb.currency_code FROM cash_shifts cs JOIN cashboxes cb ON cb.id=cs.cashbox_id AND cb.branch_id=cs.branch_id WHERE cs.id=? AND cs.branch_id=?').get(cashShiftId,branchId);
   if(!shift||shift.status!=='open'||shift.cashier_user_id!==actorUserId||shift.currency_code!==tenderCurrency)
    throw new FinanceConflictError('Cash payment must use the cashier own open shift and matching tender currency.');
  } else if(cashShiftId) throw new FinanceConflictError('Non-cash payment must not be attached to a cash shift.');
  const invoiceRate={id:invoice.invoice_fx_rate_id,rateScaled:BigInt(invoice.invoice_fx_rate_scaled),
    rateScale:invoice.invoice_fx_rate_scale,effectiveAt:invoice.invoice_fx_effective_at};
  const baseReceivable=amountToBase(db,{branchId,amountMinor:allocated,currencyCode:invoice.currency_code,at,rate:invoiceRate}).baseMinor;
  const paymentBase=amountToBase(db,{branchId,amountMinor:tender,currencyCode:tenderCurrency,at});
  const tenderEquivalent=tenderCurrency===invoice.currency_code?allocated:
    tenderEquivalentFromBase(db,{branchId,baseAmountMinor:baseReceivable,tenderCurrency,at,rate:paymentBase.rate}).tenderMinor;
  if(tenderEquivalent!==tender) throw new FinanceConflictError('Tender amount does not exactly settle the requested invoice-currency allocation.');
  if(baseReceivable<=0n||paymentBase.baseMinor<=0n) throw new FinanceConflictError('FX conversion rounded the payment to zero base value.');
  const realizedFx=paymentBase.baseMinor-baseReceivable,paymentId=randomUUID();
  db.prepare("INSERT INTO payments(id,branch_id,payment_method_id,currency_code,currency_minor_scale,amount_minor,external_reference,status,cash_shift_id,received_by,created_at) VALUES(?,?,?,?,?,?,?,'pending',?,?,?)")
   .run(paymentId,branchId,method.id,tenderCurrency,tenderInfo.minor_unit_scale,tender,external,cashShiftId,actorUserId,at);
  db.prepare('INSERT INTO payment_allocations(id,branch_id,payment_id,invoice_id,amount_minor,tender_equivalent_minor,base_cash_minor,base_receivable_minor,realized_fx_base_minor,invoice_fx_rate_id,payment_fx_rate_id,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(randomUUID(),branchId,paymentId,invoiceId,allocated,tenderEquivalent,paymentBase.baseMinor,baseReceivable,realizedFx,
    invoice.invoice_fx_rate_id,paymentBase.rate.id,actorUserId,at);
  if(method.requires_cash_shift===1) {
   const shift=db.prepare('SELECT cashbox_id FROM cash_shifts WHERE id=? AND branch_id=?').get(cashShiftId,branchId);
   db.prepare("INSERT INTO cash_movements(id,branch_id,cashbox_id,cash_shift_id,payment_id,movement_type,direction,amount_minor,source_type,source_id,actor_user_id,occurred_at) VALUES(?,?,?,?,?,'payment_receipt','in',?,'payment',?,?,?)")
    .run(randomUUID(),branchId,shift.cashbox_id,cashShiftId,paymentId,tender,paymentId,actorUserId,at);
  }
  db.prepare("UPDATE payments SET status='posted',payment_fx_rate_id=?,payment_fx_rate_scaled=?,payment_fx_rate_scale=?,payment_fx_effective_at=?,amount_base_minor=?,posted_at=? WHERE id=? AND branch_id=? AND status='pending'")
   .run(paymentBase.rate.id,paymentBase.rate.rateScaled,paymentBase.rate.rateScale,paymentBase.rate.effectiveAt,paymentBase.baseMinor,at,paymentId,branchId);
  const cashControl=method.method_type==='cash'?'cash_on_hand':'bank_clearing';
  const lines=[
   {controlKey:cashControl,transactionCurrency:tenderCurrency,transactionAmountMinor:tender,fxRateId:paymentBase.rate.id,
    fxRateScaled:paymentBase.rate.id?paymentBase.rate.rateScaled:null,fxRateScale:paymentBase.rate.id?paymentBase.rate.rateScale:null,
    debitBaseMinor:paymentBase.baseMinor,creditBaseMinor:0n},
   {controlKey:'accounts_receivable',transactionCurrency:invoice.currency_code,transactionAmountMinor:allocated,
    fxRateId:invoice.invoice_fx_rate_id,fxRateScaled:invoice.invoice_fx_rate_id?invoiceRate.rateScaled:null,
    fxRateScale:invoice.invoice_fx_rate_id?invoiceRate.rateScale:null,debitBaseMinor:0n,creditBaseMinor:baseReceivable}
  ];
  if(realizedFx>0n) lines.push({controlKey:'fx_gain',transactionCurrency:invoice.base_currency,transactionAmountMinor:realizedFx,debitBaseMinor:0n,creditBaseMinor:realizedFx});
  else if(realizedFx<0n) lines.push({controlKey:'fx_loss',transactionCurrency:invoice.base_currency,transactionAmountMinor:-realizedFx,debitBaseMinor:-realizedFx,creditBaseMinor:0n});
  postJournalInTransaction(db,{actorUserId,branchId,sourceType:'payment',sourceId:paymentId,postingKind:'settlement',
   postingDate:at.slice(0,10),description:'Invoice balance payment',now:at,lines});
  const account=invoice.customer_id?db.prepare('SELECT id,CAST(balance_minor AS TEXT) AS balance_minor FROM customer_accounts WHERE branch_id=? AND customer_id=? AND currency_code=?')
    .get(branchId,invoice.customer_id,invoice.currency_code):null;
  if(account) {
   addLedgerEntry(db,{branchId,accountId:account.id,entryType:'payment_credit',paymentId,amountMinor:allocated,actorUserId,now:at});
   const nextBalance=BigInt(account.balance_minor)-allocated;
   if(nextBalance<0n) throw new FinanceConflictError('Customer ledger payment would create a negative receivable balance.');
   db.prepare('UPDATE customer_accounts SET balance_minor=?,updated_at=? WHERE id=? AND branch_id=?').run(nextBalance,at,account.id,branchId);
  }
  const newPaid=BigInt(invoice.paid_minor)+allocated,newCredit=BigInt(invoice.credit_minor)-allocated;
  db.prepare("UPDATE invoices SET paid_minor=?,credit_minor=?,settlement_status=?,updated_at=? WHERE id=? AND branch_id=? AND status='issued'")
   .run(newPaid,newCredit,newCredit===0n?'paid':'credit',at,invoiceId,branchId);
  audit(db,{actorUserId,branchId,action:'finance.invoice.payment.posted',entityType:'invoice',entityId:invoiceId,
   after:{paymentId,tenderCurrency,amountMinor:String(tender),allocatedInvoiceMinor:String(allocated),
    baseCashMinor:String(paymentBase.baseMinor),baseReceivableMinor:String(baseReceivable),realizedFxBaseMinor:String(realizedFx),
    outstandingMinor:String(newCredit)},now:at});
  return {id:paymentId,invoiceId,status:'posted',tenderCurrency,amountMinor:String(tender),
   allocatedInvoiceMinor:String(allocated),baseCashMinor:String(paymentBase.baseMinor),
   baseReceivableMinor:String(baseReceivable),realizedFxBaseMinor:String(realizedFx),outstandingMinor:String(newCredit)};
 });
}

export function getInvoice(db,{branchId,invoiceId}) {
 const invoice=db.prepare(`SELECT id,branch_id,invoice_number,sale_id,customer_id,currency_code,currency_minor_scale,status,settlement_status,
  CAST(subtotal_minor AS TEXT) AS subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,CAST(tax_minor AS TEXT) AS tax_minor,
  CAST(delivery_fee_minor AS TEXT) AS delivery_fee_minor,
  CAST(total_minor AS TEXT) AS total_minor,CAST(paid_minor AS TEXT) AS paid_minor,CAST(credit_minor AS TEXT) AS credit_minor,
  base_currency,invoice_fx_rate_id,invoice_fx_rate_scaled,invoice_fx_rate_scale,invoice_fx_effective_at,CAST(total_base_minor AS TEXT) AS total_base_minor,
  credit_override_id,issued_by,issued_at,created_at,updated_at FROM invoices WHERE id=? AND branch_id=?`).get(invoiceId,branchId);
 if(!invoice) return null;
 const lines=db.prepare(`SELECT id,invoice_id,branch_id,sale_line_id,line_no,product_id,product_unit_id,unit_version_no,
  CAST(conversion_numerator AS TEXT) AS conversion_numerator,CAST(conversion_denominator AS TEXT) AS conversion_denominator,
  CAST(entered_quantity_numerator AS TEXT) AS entered_quantity_numerator,CAST(entered_quantity_denominator AS TEXT) AS entered_quantity_denominator,
  CAST(base_quantity AS TEXT) AS base_quantity,sku_snapshot,product_name_snapshot,CAST(unit_price_minor AS TEXT) AS unit_price_minor,
  CAST(line_subtotal_minor AS TEXT) AS line_subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,
  CAST(tax_minor AS TEXT) AS tax_minor,CAST(line_total_minor AS TEXT) AS line_total_minor,currency_code,created_at
  FROM invoice_lines WHERE invoice_id=? AND branch_id=? ORDER BY line_no`).all(invoiceId,branchId);
 const payments=db.prepare(`SELECT p.id,p.payment_method_id,pm.code AS method_code,pm.method_type,p.currency_code,
  CAST(p.amount_minor AS TEXT) AS amount_minor,CAST(p.amount_base_minor AS TEXT) AS amount_base_minor,p.payment_fx_rate_id,p.payment_fx_rate_scaled,p.payment_fx_rate_scale,p.payment_fx_effective_at,
  p.external_reference,p.status,p.cash_shift_id,p.received_by,p.posted_at,CAST(pa.amount_minor AS TEXT) AS allocated_minor,
  CAST(pa.tender_equivalent_minor AS TEXT) AS tender_equivalent_minor,CAST(pa.base_cash_minor AS TEXT) AS base_cash_minor,
  CAST(pa.base_receivable_minor AS TEXT) AS base_receivable_minor,CAST(pa.realized_fx_base_minor AS TEXT) AS realized_fx_base_minor
  FROM payment_allocations pa JOIN payments p ON p.id=pa.payment_id AND p.branch_id=pa.branch_id
  JOIN payment_methods pm ON pm.id=p.payment_method_id AND pm.branch_id=p.branch_id
  WHERE pa.invoice_id=? AND pa.branch_id=? ORDER BY p.created_at`).all(invoiceId,branchId);
 return {...invoice,lines,payments};
}
export function getPayment(db,{branchId,paymentId}) {
 const payment=db.prepare(`SELECT p.id,p.branch_id,p.payment_method_id,pm.code AS method_code,pm.name AS method_name,pm.method_type,
  p.currency_code,p.currency_minor_scale,CAST(p.amount_minor AS TEXT) AS amount_minor,CAST(p.amount_base_minor AS TEXT) AS amount_base_minor,
  p.payment_fx_rate_id,p.payment_fx_rate_scaled,p.payment_fx_rate_scale,p.payment_fx_effective_at,p.external_reference,p.status,
  p.cash_shift_id,p.received_by,p.created_at,p.posted_at
  FROM payments p JOIN payment_methods pm ON pm.id=p.payment_method_id AND pm.branch_id=p.branch_id
  WHERE p.id=? AND p.branch_id=?`).get(paymentId,branchId);
 if(!payment) return null;
 const allocations=db.prepare(`SELECT pa.id,pa.invoice_id,i.invoice_number,CAST(pa.amount_minor AS TEXT) AS amount_minor,CAST(pa.tender_equivalent_minor AS TEXT) AS tender_equivalent_minor,
  CAST(pa.base_cash_minor AS TEXT) AS base_cash_minor,CAST(pa.base_receivable_minor AS TEXT) AS base_receivable_minor,
  CAST(pa.realized_fx_base_minor AS TEXT) AS realized_fx_base_minor,pa.invoice_fx_rate_id,pa.payment_fx_rate_id,pa.created_at
  FROM payment_allocations pa JOIN invoices i ON i.id=pa.invoice_id AND i.branch_id=pa.branch_id
  WHERE pa.payment_id=? AND pa.branch_id=? ORDER BY pa.created_at`).all(paymentId,branchId);
 const cashMovement=db.prepare(`SELECT id,cash_shift_id,cashbox_id,movement_type,direction,CAST(amount_minor AS TEXT) AS amount_minor,occurred_at
  FROM cash_movements WHERE payment_id=? AND branch_id=?`).get(paymentId,branchId)??null;
 return {...payment,allocations,cashMovement};
}
export function getCashShift(db,{branchId,shiftId}) {
 const shift=db.prepare(`SELECT cs.id,cs.branch_id,cs.cashbox_id,cb.code AS cashbox_code,cb.name AS cashbox_name,cb.currency_code,
  cs.cashier_user_id,cs.status,cs.opened_by,cs.opened_at,CAST(cs.opening_float_minor AS TEXT) AS opening_float_minor,
  cs.closed_by,cs.closed_at,CAST(cs.expected_cash_minor AS TEXT) AS expected_cash_minor,
  CAST(cs.counted_cash_minor AS TEXT) AS counted_cash_minor,CAST(cs.variance_minor AS TEXT) AS variance_minor,cs.close_reason
  FROM cash_shifts cs JOIN cashboxes cb ON cb.id=cs.cashbox_id AND cb.branch_id=cs.branch_id
  WHERE cs.id=? AND cs.branch_id=?`).get(shiftId,branchId);
 if(!shift) return null;
 const movements=db.prepare(`SELECT id,movement_type,direction,CAST(amount_minor AS TEXT) AS amount_minor,payment_id,source_type,source_id,actor_user_id,occurred_at
  FROM cash_movements WHERE cash_shift_id=? AND branch_id=? ORDER BY occurred_at,id`).all(shiftId,branchId);
 const current=movements.reduce((sum,m)=>sum+(m.direction==='in'?BigInt(m.amount_minor):-BigInt(m.amount_minor)),0n);
 return {...shift,movements,reconciledCashMinor:current.toString()};
}
export function getCustomerAccount(db,{branchId,accountId}) {
 const account=db.prepare(`SELECT id,branch_id,customer_id,currency_code,CAST(credit_limit_minor AS TEXT) AS credit_limit_minor,
  CAST(balance_minor AS TEXT) AS balance_minor,is_active,created_by,created_at,updated_at
  FROM customer_accounts WHERE id=? AND branch_id=?`).get(accountId,branchId);
 if(!account) return null;
 const entries=db.prepare(`SELECT id,entry_type,invoice_id,payment_id,CAST(amount_minor AS TEXT) AS amount_minor,actor_user_id,created_at
  FROM customer_ledger_entries WHERE account_id=? AND branch_id=? ORDER BY created_at,id`).all(accountId,branchId);
 const ledgerBalance=entries.reduce((sum,e)=>sum+(e.entry_type==='invoice_debit'?BigInt(e.amount_minor):-BigInt(e.amount_minor)),0n);
 return {id:account.id,branchId:account.branch_id,customerId:account.customer_id,currencyCode:account.currency_code,
  creditLimitMinor:account.credit_limit_minor,balanceMinor:account.balance_minor,isActive:account.is_active===1,
  entries,ledgerBalanceMinor:ledgerBalance.toString(),reconciles:ledgerBalance===BigInt(account.balance_minor)};
}
