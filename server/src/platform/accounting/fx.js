import { createHash,randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../audit.js';
import { assertPermission } from '../authorization.js';

const MAX=9_223_372_036_854_775_807n;
function asBig(value,name) {
  let n; try { n=typeof value==='bigint'?value:BigInt(value); } catch { n=-1n; }
  if(n<0n||n>MAX) throw new RangeError(name+' must be a non-negative SQLite integer.');
  return n;
}
function text(value,name,max=200) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new TypeError(name+' is required.');
  return value.trim();
}
function pow10(n) { if(!Number.isInteger(n)||n<0||n>18) throw new RangeError('Invalid currency scale.'); return 10n**BigInt(n); }
export function roundHalfEven(n,d) { if(n<0n||d<=0n) throw new RangeError('Invalid FX rational.'); const q=n/d,r=n%d,twice=r*2n; return twice<d?q:twice>d?q+1n:(q%2n===0n?q:q+1n); }
export function convertMinor(amountMinor,fromScale,toScale,rateScaled,rateScale) {
  const amount=asBig(amountMinor,'amountMinor'),rate=asBig(rateScaled,'rateScaled');
  if(rate===0n||!Number.isInteger(rateScale)||rateScale<0||rateScale>12) throw new RangeError('Invalid FX rate.');
  const numerator=amount*rate*pow10(toScale);
  const denominator=pow10(fromScale)*pow10(rateScale);
  const converted=roundHalfEven(numerator,denominator);
  if(converted>MAX) throw new RangeError('Converted amount exceeds SQLite INTEGER range.');
  return converted;
}
export function resolveFxRate(db,{branchId,fromCurrency,toCurrency,at}) {
  if(fromCurrency===toCurrency) return {id:null,fromCurrency,toCurrency,rateScaled:1n,rateScale:0,effectiveAt:at};
  const row=db.prepare("SELECT id,CAST(rate_scaled AS TEXT) AS rate_scaled,rate_scale,effective_at FROM exchange_rates WHERE branch_id=? AND from_currency=? AND to_currency=? AND approval_status='approved' AND effective_at<=? ORDER BY effective_at DESC,created_at DESC LIMIT 1")
    .get(branchId,fromCurrency,toCurrency,at);
  if(!row) throw new Error('No approved effective FX rate exists for '+fromCurrency+' to '+toCurrency+'.');
  return {id:row.id,fromCurrency,toCurrency,rateScaled:BigInt(row.rate_scaled),rateScale:row.rate_scale,effectiveAt:row.effective_at};
}
export function currencyInfo(db,code) {
  const row=db.prepare('SELECT code,minor_unit_scale,is_base,is_active FROM currencies WHERE code=?').get(code);
  if(!row||row.is_active!==1) throw new Error('Currency is inactive or unknown: '+code);
  return row;
}
export function amountToBase(db,{branchId,amountMinor,currencyCode,at,rate=null}) {
  const source=currencyInfo(db,currencyCode),base=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!base) throw new Error('Active base currency is required.');
  const snapshot=rate??resolveFxRate(db,{branchId,fromCurrency:currencyCode,toCurrency:base.code,at});
  const baseMinor=convertMinor(amountMinor,source.minor_unit_scale,base.minor_unit_scale,snapshot.rateScaled,snapshot.rateScale);
  return {baseCurrency:base.code,baseMinor,rate:snapshot};
}
export function tenderEquivalentFromBase(db,{branchId,baseAmountMinor,tenderCurrency,at,rate=null}) {
  const base=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  const tender=currencyInfo(db,tenderCurrency);
  const snapshot=rate??resolveFxRate(db,{branchId,fromCurrency:tenderCurrency,toCurrency:base.code,at});
  const numerator=asBig(baseAmountMinor,'baseAmountMinor')*pow10(tender.minor_unit_scale)*pow10(snapshot.rateScale);
  const denominator=BigInt(snapshot.rateScaled)*pow10(base.minor_unit_scale);
  const tenderMinor=roundHalfEven(numerator,denominator);
  if(tenderMinor>MAX) throw new RangeError('Tender equivalent exceeds SQLite INTEGER range.');
  return {tenderMinor,rate:snapshot};
}
export function createExchangeRate(db,{actorUserId,branchId,fromCurrency,toCurrency,rateScaled,rateScale,effectiveAt,source,id=randomUUID(),idempotencyKey,now=new Date().toISOString()}) {
  const rate=asBig(rateScaled,'rateScaled'),scale=Number(rateScale),at=text(now,'now'),effective=text(effectiveAt,'effectiveAt'),note=text(source,'source',240),rateId=text(id,'id',64);
  if(!Number.isFinite(Date.parse(at))||new Date(at).toISOString()!==at||!Number.isFinite(Date.parse(effective))||new Date(effective).toISOString()!==effective) throw new TypeError('FX timestamps must be normalized UTC ISO-8601.');
  if(rate===0n||fromCurrency===toCurrency||!Number.isInteger(scale)||scale<0||scale>12) throw new RangeError('Invalid FX rate direction, value or scale.');
  const key=text(idempotencyKey,'Idempotency-Key',128);
  if(key.length<8) throw new TypeError('Idempotency-Key must contain at least 8 characters.');
  const scope=actorUserId+':'+branchId,operation='finance.fx.rate.create';
  const request={fromCurrency,toCurrency,rateScaled:String(rate),rateScale:scale,effectiveAt:effective,source:note};
  const requestHash=createHash('sha256').update(JSON.stringify(request)).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior=db.prepare('SELECT request_hash,status,response_json,expires_at FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').get(scope,operation,key);
    if(prior&&prior.expires_at>at) {
      if(prior.request_hash!==requestHash||prior.status!=='succeeded'||!prior.response_json) throw new Error('FX rate idempotency key conflicts with a different request.');
      const result=JSON.parse(prior.response_json);db.exec('COMMIT');return {...result,replayed:true};
    }
    if(prior) db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,key);
    assertPermission(db,{userId:actorUserId,permissionCode:'finance.fx.rate.manage',branchId});
    currencyInfo(db,fromCurrency);currencyInfo(db,toCurrency);
    db.prepare("INSERT INTO exchange_rates(id,branch_id,from_currency,to_currency,rate_scaled,rate_scale,effective_at,source,approval_status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,'draft',?,?)")
      .run(rateId,branchId,fromCurrency,toCurrency,rate,scale,effective,note,actorUserId,at);
    const result={id:rateId,approvalStatus:'draft',fromCurrency,toCurrency,rateScaled:String(rate),rateScale:scale,effectiveAt:effective};
    db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,resource_type,resource_id,response_json,created_at,expires_at) VALUES(?,?,?,?,?,?,'succeeded','exchange_rate',?,?,?,?)")
      .run(randomUUID(),actorUserId,scope,operation,key,requestHash,id,JSON.stringify(result),at,new Date(Date.parse(at)+30*86400000).toISOString());
    appendAuditEvent(db,{actorUserId,branchId,action:'finance.fx_rate.created',entityType:'exchange_rate',entityId:rateId,
      after:{fromCurrency,toCurrency,rateScaled:String(rate),rateScale:scale,effectiveAt:effective,approvalStatus:'draft'},
      requestId:randomUUID(),occurredAt:at});
    db.exec('COMMIT');return {...result,replayed:false};
  } catch(error) { db.exec('ROLLBACK');throw error; }
}
export function approveExchangeRate(db,{actorUserId,branchId,rateId,idempotencyKey,now=new Date().toISOString()}) {
  const at=text(now,'now'),key=text(idempotencyKey,'Idempotency-Key',128);
  if(!Number.isFinite(Date.parse(at))||new Date(at).toISOString()!==at) throw new TypeError('FX approval timestamp must be normalized UTC ISO-8601.');
  if(key.length<8) throw new TypeError('Idempotency-Key must contain at least 8 characters.');
  const scope=actorUserId+':'+branchId,operation='finance.fx.rate.approve',requestHash=createHash('sha256').update(JSON.stringify({rateId})).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior=db.prepare('SELECT request_hash,status,response_json,expires_at FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').get(scope,operation,key);
    if(prior&&prior.expires_at>at) {
      if(prior.request_hash!==requestHash||prior.status!=='succeeded'||!prior.response_json) throw new Error('FX approval idempotency conflict.');
      const result=JSON.parse(prior.response_json);db.exec('COMMIT');return {...result,replayed:true};
    }
    if(prior) db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,key);
    assertPermission(db,{userId:actorUserId,permissionCode:'finance.fx.rate.approve',branchId});
    const rate=db.prepare("SELECT id,from_currency,to_currency,CAST(rate_scaled AS TEXT) AS rate_scaled,rate_scale,effective_at,created_by,approval_status FROM exchange_rates WHERE id=? AND branch_id=?").get(rateId,branchId);
    if(!rate||rate.approval_status!=='draft') throw new Error('Draft FX rate is unavailable.');
    if(rate.created_by===actorUserId) throw new Error('FX rate maker cannot approve their own rate.');
    db.prepare("UPDATE exchange_rates SET approval_status='approved',approved_by=?,approved_at=? WHERE id=? AND branch_id=? AND approval_status='draft'")
      .run(actorUserId,at,rateId,branchId);
    const result={id:rateId,approvalStatus:'approved',approvedBy:actorUserId,approvedAt:at};
    db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,resource_type,resource_id,response_json,created_at,expires_at) VALUES(?,?,?,?,?,?,'succeeded','exchange_rate',?,?,?,?)")
      .run(randomUUID(),actorUserId,scope,operation,key,requestHash,rateId,JSON.stringify(result),at,new Date(Date.parse(at)+30*86400000).toISOString());
    appendAuditEvent(db,{actorUserId,branchId,action:'finance.fx_rate.approved',entityType:'exchange_rate',entityId:rateId,
      after:{fromCurrency:rate.from_currency,toCurrency:rate.to_currency,rateScaled:String(rate.rate_scaled),rateScale:rate.rate_scale,
        effectiveAt:rate.effective_at,approvalStatus:'approved'},requestId:randomUUID(),occurredAt:at});
    db.exec('COMMIT');return {...result,replayed:false};
  } catch(error) { db.exec('ROLLBACK');throw error; }
}
export function listExchangeRates(db,{branchId,fromCurrency=null,toCurrency=null}) {
  const clauses=['branch_id=?'],args=[branchId];
  if(fromCurrency){clauses.push('from_currency=?');args.push(fromCurrency);}
  if(toCurrency){clauses.push('to_currency=?');args.push(toCurrency);}
  return db.prepare('SELECT id,from_currency,to_currency,CAST(rate_scaled AS TEXT) AS rate_scaled,rate_scale,effective_at,source,approval_status,created_by,approved_by,approved_at FROM exchange_rates WHERE '+clauses.join(' AND ')+' ORDER BY effective_at DESC,id DESC').all(...args);
}
