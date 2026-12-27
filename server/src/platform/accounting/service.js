import { createHash,randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { reverseJournalInTransaction,getJournal,createDraftJournal,updateDraftJournal,discardDraftJournal,postDraftJournal } from './journal.js';
import { reconcileInventoryValuation,planInventoryValuationRebuild,applyInventoryValuationRebuild } from './wac.js';
import { roundHalfEven } from './fx.js';

const MAX=9_223_372_036_854_775_807n;
export class AccountingConflictError extends Error {
  constructor(message='Accounting state conflicts with this command.') { super(message); this.code='ACCOUNTING_CONFLICT'; }
}
function required(value,name,max=160) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new TypeError(name+' is required.');
  return value.trim();
}
function iso(value,name='timestamp') {
  const v=required(value,name,40);
  if(!Number.isFinite(Date.parse(v))||new Date(v).toISOString()!==v) throw new TypeError(name+' must be normalized UTC ISO-8601.');
  return v;
}
function dateOnly(value,name) {
  const v=required(value,name,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||new Date(v+'T00:00:00.000Z').toISOString().slice(0,10)!==v)
    throw new TypeError(name+' must be a valid YYYY-MM-DD date.');
  return v;
}
function canonical(value) {
  if(Array.isArray(value)) return value.map(canonical);
  if(value&&typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
function command(db,{actorUserId,branchId,operation,idempotencyKey,request,now},work) {
  const key=required(idempotencyKey,'Idempotency-Key',128);
  if(key.length<8) throw new TypeError('Idempotency-Key must contain at least 8 characters.');
  const at=iso(now),scope=actorUserId+':'+branchId,requestHash=createHash('sha256').update(JSON.stringify(canonical(request??{}))).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior=db.prepare('SELECT request_hash,status,response_json,expires_at FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?')
      .get(scope,operation,key);
    if(prior&&prior.expires_at>at) {
      if(prior.request_hash!==requestHash||prior.status!=='succeeded'||!prior.response_json)
        throw new AccountingConflictError('Idempotency key conflicts with a different accounting request.');
      const result=JSON.parse(prior.response_json);db.exec('COMMIT');return {...result,replayed:true};
    }
    if(prior) db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,key);
    db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,created_at,expires_at) VALUES(?,?,?,?,?,?,'processing',?,?)")
      .run(randomUUID(),actorUserId,scope,operation,key,requestHash,at,new Date(Date.parse(at)+30*86400000).toISOString());
    const result=work();
    db.prepare("UPDATE idempotency_keys SET status='succeeded',resource_type='accounting_document',resource_id=?,response_json=? WHERE client_scope=? AND operation=? AND idempotency_key=?")
      .run(result.id??result.periodId??result.journalId??null,JSON.stringify(result),scope,operation,key);
    db.exec('COMMIT');return result;
  } catch(error) { db.exec('ROLLBACK');throw error; }
}
function audit(db,{actorUserId,branchId,action,entityType,entityId,after,now}) {
  appendAuditEvent(db,{actorUserId,branchId,action,entityType,entityId,after,requestId:randomUUID(),occurredAt:now});
}
function readBig(statement) { statement.setReadBigInts(true);return statement; }
function pow10(n) { if(!Number.isInteger(n)||n<0||n>6) throw new RangeError('Unsupported base currency scale.');return 10n**BigInt(n); }
function scaledToMinor(value,scale) { return roundHalfEven(value,pow10(6-scale)); }

export function listAccounts(db,{branchId,includeInactive=false}) {
  return db.prepare('SELECT id,branch_id,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_system,is_active,version_no,created_at,updated_at FROM accounts WHERE branch_id=?'+
    (includeInactive?'':' AND is_active=1')+' ORDER BY account_code').all(branchId);
}
export function createAccount(db,{actorUserId,branchId,accountCode,accountName,accountType,normalBalance,controlKey=null,parentId=null,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),code=required(accountCode,'accountCode',32).toUpperCase(),name=required(accountName,'accountName',120);
  const type=required(accountType,'accountType',24),normal=required(normalBalance,'normalBalance',8);
  if(!['asset','liability','equity','income','expense','contra_asset','contra_income','clearing'].includes(type)||!['debit','credit'].includes(normal))
    throw new TypeError('Account type or normal balance is invalid.');
  const expected={asset:'debit',expense:'debit',contra_income:'debit',liability:'credit',equity:'credit',income:'credit',contra_asset:'credit'};
  if(expected[type]&&expected[type]!==normal) throw new TypeError('Normal balance does not match the account type.');
  const control=controlKey===null?null:required(controlKey,'controlKey',80);
  if(parentId!==null) parentId=required(parentId,'parentId');
  return command(db,{actorUserId,branchId,operation:'accounting.account.create',idempotencyKey,request:{accountCode:code,accountName:name,accountType:type,normalBalance:normal,controlKey:control,parentId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.account.manage',branchId});
    if(parentId&&!db.prepare('SELECT 1 FROM accounts WHERE id=? AND branch_id=? AND is_active=1').get(parentId,branchId))
      throw new AccountingConflictError('Parent account is not active in this branch.');
    const id=randomUUID();
    db.prepare('INSERT INTO accounts(id,branch_id,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_system,is_active,version_no,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,0,1,1,?,?)')
      .run(id,branchId,code,name,type,normal,control,parentId,at,at);
    db.prepare('INSERT INTO account_versions(id,branch_id,account_id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason) VALUES(?,?,?,1,?,?,?,?,?,?,1,?,?,?)')
      .run(randomUUID(),branchId,id,code,name,type,normal,control,parentId,actorUserId,at,'Account created');
    audit(db,{actorUserId,branchId,action:'accounting.account.created',entityType:'account',entityId:id,
      after:{accountCode:code,accountName:name,accountType:type,normalBalance:normal,controlKey:control,parentId},now:at});
    return {id,accountCode:code,accountName:name,accountType:type,normalBalance:normal,controlKey:control,parentId,versionNo:1};
  });
}
export function listAccountVersions(db,{branchId,accountId}) {
  return db.prepare('SELECT account_id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason FROM account_versions WHERE branch_id=? AND account_id=? ORDER BY version_no DESC')
    .all(branchId,accountId);
}
export function updateAccount(db,{actorUserId,branchId,accountId,expectedVersion,accountCode,accountName,accountType,normalBalance,controlKey,parentId,isActive,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),id=required(accountId,'accountId'),why=required(reason,'reason',500);
  if(!Number.isInteger(expectedVersion)||expectedVersion<1) throw new TypeError('expectedVersion must be a positive integer.');
  return command(db,{actorUserId,branchId,operation:'accounting.account.update',idempotencyKey,
    request:{accountId:id,expectedVersion,accountCode,accountName,accountType,normalBalance,controlKey,parentId,isActive,reason:why},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.account.manage',branchId});
    const old=db.prepare('SELECT * FROM accounts WHERE id=? AND branch_id=?').get(id,branchId);
    if(!old) throw new AccountingConflictError('Account is unavailable.');
    if(old.version_no!==expectedVersion) throw new AccountingConflictError('Account version is stale; reload before updating.');
    const code=accountCode===undefined?old.account_code:required(accountCode,'accountCode',32).toUpperCase();
    const name=accountName===undefined?old.account_name:required(accountName,'accountName',120);
    const type=accountType===undefined?old.account_type:required(accountType,'accountType',24);
    const normal=normalBalance===undefined?old.normal_balance:required(normalBalance,'normalBalance',8);
    const control=controlKey===undefined?old.control_key:(controlKey===null?null:required(controlKey,'controlKey',80));
    const parent=parentId===undefined?old.parent_id:(parentId===null?null:required(parentId,'parentId'));
    const active=isActive===undefined?old.is_active:(isActive===true?1:isActive===false?0:-1);
    if(!['asset','liability','equity','income','expense','contra_asset','contra_income','clearing'].includes(type)||!['debit','credit'].includes(normal)||!['0','1'].includes(String(active)))
      throw new TypeError('Account type, normal balance or active flag is invalid.');
    const expected={asset:'debit',expense:'debit',contra_income:'debit',liability:'credit',equity:'credit',income:'credit',contra_asset:'credit'};
    if(expected[type]&&expected[type]!==normal) throw new TypeError('Normal balance does not match the account type.');
    if(old.is_system===1&&(code!==old.account_code||type!==old.account_type||normal!==old.normal_balance||
      control!==old.control_key||parent!==old.parent_id||active!==old.is_active))
      throw new AccountingConflictError('System account identity, control mapping and activation are protected.');
    if(parent===id) throw new TypeError('An account cannot be its own parent.');
    if(parent&&!db.prepare('SELECT 1 FROM accounts WHERE id=? AND branch_id=? AND is_active=1').get(parent,branchId))
      throw new AccountingConflictError('Parent account is not active in this branch.');
    const used=db.prepare("SELECT 1 FROM journal_lines jl JOIN journal_entries je ON je.id=jl.journal_entry_id AND je.branch_id=jl.branch_id WHERE jl.account_id=? AND jl.branch_id=? AND je.status='posted' LIMIT 1").get(id,branchId);
    if(used&&(code!==old.account_code||type!==old.account_type||normal!==old.normal_balance||control!==old.control_key))
      throw new AccountingConflictError('Posted account mappings cannot be changed; create a new account and use a journal reclassification.');
    if(active===0&&db.prepare('SELECT 1 FROM accounts WHERE parent_id=? AND branch_id=? AND is_active=1 LIMIT 1').get(id,branchId))
      throw new AccountingConflictError('An account with active child accounts cannot be deactivated.');
    const version=old.version_no+1;
    db.prepare('INSERT INTO account_versions(id,branch_id,account_id,version_no,account_code,account_name,account_type,normal_balance,control_key,parent_id,is_active,changed_by,changed_at,change_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),branchId,id,version,code,name,type,normal,control,parent,active,actorUserId,at,why);
    db.prepare('UPDATE accounts SET account_code=?,account_name=?,account_type=?,normal_balance=?,control_key=?,parent_id=?,is_active=?,version_no=?,updated_at=? WHERE id=? AND branch_id=? AND version_no=?')
      .run(code,name,type,normal,control,parent,active,version,at,id,branchId,expectedVersion);
    audit(db,{actorUserId,branchId,action:'accounting.account.updated',entityType:'account',entityId:id,
      after:{versionNo:version,accountCode:code,accountName:name,accountType:type,normalBalance:normal,controlKey:control,parentId:parent,isActive:Boolean(active),reason:why},now:at});
    return {id,versionNo:version,accountCode:code,accountName:name,accountType:type,normalBalance:normal,controlKey:control,parentId:parent,isActive:Boolean(active)};
  });
}
export function listAccountingPeriods(db,{branchId}) {
  return db.prepare('SELECT id,period_code,starts_on,ends_on,status,closed_by,closed_at,reopened_by,reopened_at,close_reason,reopen_reason,created_at,updated_at FROM accounting_periods WHERE branch_id=? ORDER BY starts_on DESC')
    .all(branchId);
}
export function createAccountingPeriod(db,{actorUserId,branchId,periodCode,startsOn,endsOn,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),code=required(periodCode,'periodCode',32).toUpperCase(),start=dateOnly(startsOn,'startsOn'),end=dateOnly(endsOn,'endsOn');
  if(start>end) throw new TypeError('Accounting period start must not be after its end.');
  return command(db,{actorUserId,branchId,operation:'accounting.period.create',idempotencyKey,request:{periodCode:code,startsOn:start,endsOn:end},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.period.manage',branchId});
    const id=randomUUID();
    db.prepare("INSERT INTO accounting_periods(id,branch_id,period_code,starts_on,ends_on,status,created_at,updated_at) VALUES(?,?,?,?,?,'open',?,?)")
      .run(id,branchId,code,start,end,at,at);
    audit(db,{actorUserId,branchId,action:'accounting.period.created',entityType:'accounting_period',entityId:id,
      after:{periodCode:code,startsOn:start,endsOn:end,status:'open'},now:at});
    return {id,periodCode:code,startsOn:start,endsOn:end,status:'open'};
  });
}
export function closeAccountingPeriod(db,{actorUserId,branchId,periodId,expectedUpdatedAt,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=required(reason,'reason',500),id=required(periodId,'periodId');
  return command(db,{actorUserId,branchId,operation:'accounting.period.close',idempotencyKey,request:{periodId:id,reason:why,...(expectedUpdatedAt===undefined?{}:{expectedUpdatedAt})},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.period.close',branchId});
    const period=db.prepare('SELECT id,period_code,status,updated_at FROM accounting_periods WHERE id=? AND branch_id=?').get(id,branchId);
    if(expectedUpdatedAt!==undefined && period?.updated_at!==expectedUpdatedAt) throw new AccountingConflictError('Period changed during review.');
    if(!period) throw new AccountingConflictError('Accounting period is unavailable.');
    if(period.status==='closed') return {periodId:id,status:'closed',changed:false};
    const drafts=db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE period_id=? AND branch_id=? AND status='draft'").get(id,branchId).n;
    if(drafts) throw new AccountingConflictError('Draft journals must be resolved before closing the period.');
    const reconciliation=reconcileAccounting(db,{branchId});
    if(!reconciliation.reconciles) throw new AccountingConflictError('Accounting reconciliation must pass before period close.');
    db.prepare("UPDATE accounting_periods SET status='closed',closed_by=?,closed_at=?,close_reason=?,updated_at=? WHERE id=? AND branch_id=? AND status='open'")
      .run(actorUserId,at,why,at,id,branchId);
    audit(db,{actorUserId,branchId,action:'accounting.period.closed',entityType:'accounting_period',entityId:id,
      after:{periodCode:period.period_code,reason:why},now:at});
    return {periodId:id,status:'closed',changed:true};
  });
}
export function reopenAccountingPeriod(db,{actorUserId,branchId,periodId,expectedUpdatedAt,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=required(reason,'reason',500),id=required(periodId,'periodId');
  return command(db,{actorUserId,branchId,operation:'accounting.period.reopen',idempotencyKey,request:{periodId:id,reason:why,...(expectedUpdatedAt===undefined?{}:{expectedUpdatedAt})},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.period.reopen',branchId});
    const period=db.prepare('SELECT id,period_code,status,updated_at FROM accounting_periods WHERE id=? AND branch_id=?').get(id,branchId);
    if(expectedUpdatedAt!==undefined && period?.updated_at!==expectedUpdatedAt) throw new AccountingConflictError('Period changed during review.');
    if(!period||period.status!=='closed') throw new AccountingConflictError('Only a closed accounting period can be reopened.');
    db.prepare("UPDATE accounting_periods SET status='open',reopened_by=?,reopened_at=?,reopen_reason=?,updated_at=? WHERE id=? AND branch_id=? AND status='closed'")
      .run(actorUserId,at,why,at,id,branchId);
    audit(db,{actorUserId,branchId,action:'accounting.period.reopened',entityType:'accounting_period',entityId:id,
      after:{periodCode:period.period_code,reason:why},now:at});
    return {periodId:id,status:'open',changed:true};
  });
}
export function listJournals(db,{branchId,fromDate=null,toDate=null,sourceType=null,status='posted',limit=50,offset=0}) {
  if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0) throw new RangeError('Invalid journal pagination.');
  const clauses=['j.branch_id=?'],args=[branchId];
  if(fromDate){clauses.push('j.posting_date>=?');args.push(dateOnly(fromDate,'fromDate'));}
  if(toDate){clauses.push('j.posting_date<=?');args.push(dateOnly(toDate,'toDate'));}
  if(sourceType){clauses.push('j.source_type=?');args.push(required(sourceType,'sourceType',80));}
  if(status){clauses.push('j.status=?');args.push(required(status,'status',16));}
  const stmt=readBig(db.prepare('SELECT j.id,j.journal_number,j.posting_date,j.source_type,j.source_id,j.posting_kind,j.status,j.description,j.posted_at,'+
    "CASE WHEN EXISTS(SELECT 1 FROM journal_entries r WHERE r.branch_id=j.branch_id AND r.reversal_of_id=j.id AND r.status='posted') THEN 'yes' ELSE 'no' END AS reversal_state,"+
    'CAST(COALESCE(SUM(l.debit_base_minor),0) AS TEXT) AS debit_base_minor,CAST(COALESCE(SUM(l.credit_base_minor),0) AS TEXT) AS credit_base_minor '+
    'FROM journal_entries j LEFT JOIN journal_lines l ON l.journal_entry_id=j.id AND l.branch_id=j.branch_id WHERE '+clauses.join(' AND ')+
    ' GROUP BY j.id ORDER BY j.posting_date DESC,j.journal_number DESC LIMIT ? OFFSET ?'));
  return stmt.all(...args,limit,offset);
}
export function getTrialBalance(db,{branchId,fromDate=null,toDate=null}) {
  const clauses=['j.branch_id=?',"j.status='posted'"],args=[branchId];
  if(fromDate){clauses.push('j.posting_date>=?');args.push(dateOnly(fromDate,'fromDate'));}
  if(toDate){clauses.push('j.posting_date<=?');args.push(dateOnly(toDate,'toDate'));}
  const stmt=readBig(db.prepare('SELECT a.id,a.account_code,a.account_name,a.account_type,a.normal_balance,'+
    'COALESCE(SUM(CASE WHEN j.id IS NOT NULL THEN l.debit_base_minor ELSE 0 END),0) AS debit_base_minor,COALESCE(SUM(CASE WHEN j.id IS NOT NULL THEN l.credit_base_minor ELSE 0 END),0) AS credit_base_minor '+
    'FROM accounts a LEFT JOIN journal_lines l ON l.account_id=a.id AND l.branch_id=a.branch_id '+
    'LEFT JOIN journal_entries j ON j.id=l.journal_entry_id AND j.branch_id=l.branch_id AND '+clauses.slice(1).join(' AND ')+
    ' WHERE a.branch_id=? GROUP BY a.id HAVING a.is_active=1 OR COUNT(j.id)>0 ORDER BY a.account_code'));
  const rows=stmt.all(...args.slice(1),branchId);
  return rows.map(r=>({id:r.id,accountCode:r.account_code,accountName:r.account_name,accountType:r.account_type,
    normalBalance:r.normal_balance,debitBaseMinor:String(r.debit_base_minor),creditBaseMinor:String(r.credit_base_minor),
    balanceBaseMinor:String(BigInt(r.debit_base_minor)-BigInt(r.credit_base_minor))}));
}
/**
 * Financial summary cards and chart series for the accounting screen, derived
 * from cumulative posted journal balances as of `toDate` (not merely the
 * movement inside the displayed range): total assets and liabilities by
 * account type, available cash (bank + cash on hand control accounts), the
 * supplier subledger obligations, and the cash/bank inflow-outflow series
 * inside the period. All money stays in base-currency minor strings.
 */
export function getFinancialSummary(db,{branchId,fromDate=null,toDate=null}) {
  const end=dateOnly(toDate??'9999-12-31','toDate');
  const start=fromDate==null?null:dateOnly(fromDate,'fromDate');
  if(start&&start>end) throw new RangeError('Invalid financial summary range.');
  const base=db.prepare('SELECT code FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!base) throw new Error('Active base currency is required.');
  const rows=db.prepare(`SELECT a.id,a.account_code,a.account_name,a.account_type,a.control_key,
      CAST(COALESCE(SUM(CASE WHEN j.id IS NOT NULL THEN l.debit_base_minor-l.credit_base_minor ELSE 0 END),0) AS TEXT) AS balance_minor
    FROM accounts a
    LEFT JOIN journal_lines l ON l.account_id=a.id AND l.branch_id=a.branch_id
    LEFT JOIN journal_entries j ON j.id=l.journal_entry_id AND j.branch_id=l.branch_id
      AND j.status='posted' AND j.posting_date<=?
    WHERE a.branch_id=? GROUP BY a.id ORDER BY a.account_code`).all(end,branchId);
  let totalAssets=0n,totalLiabilities=0n,cashOnHand=0n,bankClearing=0n;
  const assetStructure=[];
  for(const row of rows) {
    const balance=BigInt(row.balance_minor);
    if(row.account_type==='asset'||row.account_type==='contra_asset') {
      totalAssets+=balance;
      if(balance!==0n) assetStructure.push({accountId:row.id,code:row.account_code,name:row.account_name,
        accountType:row.account_type,balanceMinor:balance.toString()});
    }
    if(row.account_type==='liability') totalLiabilities-=balance;
    if(row.control_key==='cash_on_hand') cashOnHand=balance;
    if(row.control_key==='bank_clearing') bankClearing=balance;
  }
  assetStructure.sort((a,b)=>{
    const x=BigInt(a.balanceMinor),y=BigInt(b.balanceMinor);
    const ax=x<0n?-x:x,ay=y<0n?-y:y;
    return ax===ay?0:ay>ax?1:-1;
  });
  const supplierObligations=db.prepare(`SELECT s.id,s.supplier_code AS code,s.name,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_ledger_entries l
        WHERE l.supplier_id=s.id AND l.branch_id=s.branch_id AND l.currency_code=? AND l.created_at<=?),0) AS TEXT) AS invoiceMinor,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_payment_ledger_entries l
        WHERE l.supplier_id=s.id AND l.branch_id=s.branch_id AND l.currency_code=? AND l.created_at<=?),0) AS TEXT) AS paidMinor,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_return_ledger_entries l
        WHERE l.supplier_id=s.id AND l.branch_id=s.branch_id AND l.currency_code=? AND l.created_at<=?),0) AS TEXT) AS returnMinor
    FROM suppliers s WHERE s.branch_id=? ORDER BY s.supplier_code`).all(
      base.code,end+'T23:59:59.999Z',base.code,end+'T23:59:59.999Z',base.code,end+'T23:59:59.999Z',branchId)
    .map(row=>({supplierId:row.id,code:row.code,name:row.name,
      balanceMinor:String(BigInt(row.invoiceMinor)-BigInt(row.paidMinor)-BigInt(row.returnMinor))}))
    .filter(row=>BigInt(row.balanceMinor)!==0n);
  const supplierTotal=supplierObligations.reduce((sum,row)=>sum+BigInt(row.balanceMinor),0n);
  const cashClauses=['j.branch_id=?',"j.status='posted'","a.control_key IN ('cash_on_hand','bank_clearing')"];
  const cashParams=[branchId];
  if(start){cashClauses.push('j.posting_date>=?');cashParams.push(start);}
  cashClauses.push('j.posting_date<=?');cashParams.push(end);
  const cashRows=db.prepare(`SELECT j.posting_date AS day,
      CAST(COALESCE(SUM(l.debit_base_minor),0) AS TEXT) AS inflowMinor,
      CAST(COALESCE(SUM(l.credit_base_minor),0) AS TEXT) AS outflowMinor
    FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id=j.id AND l.branch_id=j.branch_id
    JOIN accounts a ON a.id=l.account_id AND a.branch_id=l.branch_id
    WHERE ${cashClauses.join(' AND ')} GROUP BY j.posting_date ORDER BY j.posting_date`).all(...cashParams);
  const cashSeries=cashRows.map(row=>({day:row.day,inflowMinor:String(row.inflowMinor),outflowMinor:String(row.outflowMinor)}));
  const cashIn=cashSeries.reduce((sum,row)=>sum+BigInt(row.inflowMinor),0n);
  const cashOut=cashSeries.reduce((sum,row)=>sum+BigInt(row.outflowMinor),0n);
  const cashAvailable=cashOnHand+bankClearing;
  return {
    fromDate:start,toDate:end,
    totalAssetsMinor:String(totalAssets),
    totalLiabilitiesMinor:String(totalLiabilities),
    cashAvailableMinor:String(cashAvailable),
    cashOnHandMinor:String(cashOnHand),
    bankClearingMinor:String(bankClearing),
    netFinancialPositionMinor:String(totalAssets-totalLiabilities),
    assetStructure:assetStructure.slice(0,8),
    supplierObligations:supplierObligations.slice(0,8),
    supplierObligationsTotalMinor:String(supplierTotal),
    cashFlow:{inflowMinor:String(cashIn),outflowMinor:String(cashOut),
      netMinor:String(cashIn-cashOut),series:cashSeries}
  };
}
function accountBalance(db,branchId,controlKey) {
  const row=readBig(db.prepare("SELECT COALESCE(SUM(jl.debit_base_minor-jl.credit_base_minor),0) AS balance FROM journal_lines jl JOIN journal_entries je ON je.id=jl.journal_entry_id AND je.branch_id=jl.branch_id JOIN accounts a ON a.id=jl.account_id AND a.branch_id=jl.branch_id WHERE jl.branch_id=? AND a.control_key=? AND je.status='posted'")).get(branchId,controlKey);
  return BigInt(row.balance);
}
function baseScale(db) {
  const row=db.prepare('SELECT minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!row) throw new Error('Active base currency is required.');
  return row.minor_unit_scale;
}
export function reconcileAccounting(db,{branchId}) {
  const wac=reconcileInventoryValuation(db,{branchId});
  const unbalanced=readBig(db.prepare("SELECT COUNT(*) AS n FROM (SELECT je.id FROM journal_entries je JOIN journal_lines jl ON jl.journal_entry_id=je.id AND jl.branch_id=je.branch_id WHERE je.branch_id=? AND je.status='posted' GROUP BY je.id HAVING SUM(jl.debit_base_minor)<>SUM(jl.credit_base_minor))")).get(branchId).n;
  const scale=baseScale(db),inventoryScaled=readBig(db.prepare('SELECT COALESCE(SUM(inventory_value_scaled),0) AS value FROM inventory_cost_balances WHERE branch_id=?')).get(branchId).value;
  const cogsScaled=readBig(db.prepare('SELECT COALESCE((SELECT SUM(cogs_value_scaled) FROM inventory_issue_costs WHERE branch_id=?),0)-COALESCE((SELECT SUM(cogs_value_scaled) FROM inventory_issue_cost_reversals WHERE branch_id=?),0) AS value')).get(branchId,branchId).value;
  const inventoryExpected=scaledToMinor(inventoryScaled,scale),cogsExpected=scaledToMinor(cogsScaled,scale);
  const inventoryActual=accountBalance(db,branchId,'inventory'),cogsActual=accountBalance(db,branchId,'cost_of_goods_sold');
  // Sum each invoice's residual, including invoices with zero or multiple allocations.
  const arRow=readBig(db.prepare(`SELECT COALESCE(SUM(i.total_base_minor-COALESCE((
    SELECT SUM(pa.base_receivable_minor) FROM payment_allocations pa WHERE pa.branch_id=i.branch_id AND pa.invoice_id=i.id
  ),0)),0) AS balance FROM invoices i WHERE i.branch_id=? AND i.status='issued'`)).get(branchId);
  const arExpected=BigInt(arRow.balance),arActual=accountBalance(db,branchId,'accounts_receivable');
  const fxRows=readBig(db.prepare('SELECT COALESCE(SUM(realized_fx_base_minor),0) AS realized FROM payment_allocations WHERE branch_id=?')).get(branchId);
  const fxGain=accountBalance(db,branchId,'fx_gain'),fxLoss=accountBalance(db,branchId,'fx_loss');
  const fxActual=-fxGain-fxLoss;
  const customerLedgerMismatches=db.prepare(`SELECT COUNT(*) AS n FROM customer_accounts ca WHERE ca.branch_id=? AND ca.balance_minor<>COALESCE((
    SELECT SUM(CASE WHEN cle.entry_type='invoice_debit' THEN cle.amount_minor ELSE -cle.amount_minor END)
    FROM customer_ledger_entries cle WHERE cle.account_id=ca.id AND cle.branch_id=ca.branch_id
  ),0)`).get(branchId).n;
  const missingInvoices=db.prepare(`SELECT COUNT(*) AS n FROM invoices i WHERE i.branch_id=? AND i.status='issued'
    AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.branch_id=i.branch_id AND j.source_type='invoice' AND j.source_id=i.id AND j.posting_kind='issue' AND j.status='posted')`).get(branchId).n;
  const missingPayments=db.prepare(`SELECT COUNT(*) AS n FROM payments p WHERE p.branch_id=? AND p.status='posted'
    AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.branch_id=p.branch_id AND j.source_type='payment' AND j.source_id=p.id AND j.posting_kind='settlement' AND j.status='posted')`).get(branchId).n;
  const missingCashVariance=db.prepare(`SELECT COUNT(*) AS n FROM cash_shifts cs WHERE cs.branch_id=? AND cs.status='closed' AND cs.variance_minor<>0
    AND NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.branch_id=cs.branch_id AND j.source_type='cash_shift' AND j.source_id=cs.id AND j.posting_kind='variance' AND j.status='posted')`).get(branchId).n;
  const missingCashMovements=db.prepare(`SELECT COUNT(*) AS n FROM payments p JOIN payment_methods pm ON pm.id=p.payment_method_id AND pm.branch_id=p.branch_id
    WHERE p.branch_id=? AND p.status='posted' AND pm.requires_cash_shift=1
      AND NOT EXISTS(SELECT 1 FROM cash_movements cm WHERE cm.payment_id=p.id AND cm.branch_id=p.branch_id AND cm.movement_type='payment_receipt')`).get(branchId).n;
  const missingReceipts=db.prepare(`SELECT COUNT(*) AS n FROM (
    SELECT DISTINCT gr.id AS receipt_id FROM inventory_cost_events e
    JOIN goods_receipt_lines grl ON grl.id=e.source_id
    JOIN goods_receipts gr ON gr.id=grl.receipt_id AND gr.branch_id=grl.branch_id
    WHERE e.branch_id=? AND e.source_type='goods_receipt_line' AND e.event_type='receipt_in' AND e.value_delta_scaled>0
  ) e WHERE NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.branch_id=? AND j.source_type='goods_receipt'
    AND j.source_id=e.receipt_id AND j.posting_kind='inventory_receipt'
    AND (j.status='posted' OR (j.status='reversed' AND EXISTS(
      SELECT 1 FROM journal_entries r WHERE r.reversal_of_id=j.id AND r.branch_id=j.branch_id AND r.status='posted'))))`).get(branchId,branchId).n;
  const missingSaleIssues=db.prepare(`SELECT COUNT(*) AS n FROM (
    SELECT sil.sale_issue_id FROM inventory_issue_costs ic JOIN sale_issue_lines sil ON sil.id=ic.sale_issue_line_id
      AND sil.branch_id=ic.branch_id WHERE ic.branch_id=? GROUP BY sil.sale_issue_id HAVING SUM(ic.cogs_value_scaled)>0
  ) e WHERE NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.branch_id=? AND j.source_type='sale_issue'
    AND j.source_id=e.sale_issue_id AND j.posting_kind='cogs'
    AND (j.status='posted' OR (j.status='reversed' AND EXISTS(
      SELECT 1 FROM journal_entries r WHERE r.reversal_of_id=j.id AND r.branch_id=j.branch_id AND r.status='posted'))))`).get(branchId,branchId).n;
  const missingAdjustments=db.prepare(`SELECT COUNT(*) AS n FROM (
    SELECT DISTINCT source_id FROM inventory_cost_events WHERE branch_id=? AND source_type='stock_movement'
      AND event_type IN ('adjustment_in','adjustment_out') AND value_delta_scaled<>0
  ) e WHERE NOT EXISTS(SELECT 1 FROM journal_entries j WHERE j.branch_id=? AND j.source_type='stock_movement'
    AND j.source_id=e.source_id AND j.posting_kind='inventory_adjustment'
    AND (j.status='posted' OR (j.status='reversed' AND EXISTS(
      SELECT 1 FROM journal_entries r WHERE r.reversal_of_id=j.id AND r.branch_id=j.branch_id AND r.status='posted'))))`).get(branchId,branchId).n;
  const checks=[
    {key:'journal_balance',reconciles:unbalanced===0n,details:{unbalancedJournals:String(unbalanced)}},
    {key:'inventory_cost_events',reconciles:wac.every(row=>row.reconciles),details:{products:wac.length,mismatches:wac.filter(row=>!row.reconciles)}},
    {key:'inventory_gl',reconciles:inventoryExpected===inventoryActual,details:{subledgerBaseMinor:inventoryExpected.toString(),glBaseMinor:inventoryActual.toString()}},
    {key:'cogs_gl',reconciles:cogsExpected===cogsActual,details:{subledgerBaseMinor:cogsExpected.toString(),glBaseMinor:cogsActual.toString()}},
    {key:'accounts_receivable',reconciles:arExpected===arActual,details:{subledgerBaseMinor:arExpected.toString(),glBaseMinor:arActual.toString()}},
    {key:'realized_fx',reconciles:BigInt(fxRows.realized)===fxActual,details:{allocationBaseMinor:String(fxRows.realized),glNetBaseMinor:fxActual.toString()}},
    {key:'customer_ledger',reconciles:customerLedgerMismatches===0,details:{mismatches:String(customerLedgerMismatches)}},
    {key:'source_completeness',reconciles:missingInvoices===0&&missingPayments===0&&missingCashVariance===0&&missingCashMovements===0&&missingReceipts===0&&missingSaleIssues===0&&missingAdjustments===0,
      details:{missingInvoices:String(missingInvoices),missingPayments:String(missingPayments),missingCashVariance:String(missingCashVariance),
        missingCashMovements:String(missingCashMovements),missingReceipts:String(missingReceipts),missingSaleIssues:String(missingSaleIssues),missingAdjustments:String(missingAdjustments)}}
  ];
  return {branchId,reconciles:checks.every(x=>x.reconciles),checks};
}
export function rebuildInventoryValuation(db,{actorUserId,branchId,productId=null,dryRun=true,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=required(reason,'reason',500);
  if(typeof dryRun!=='boolean') throw new TypeError('dryRun must be a boolean.');
  if(productId!==null) productId=required(productId,'productId');
  return command(db,{actorUserId,branchId,operation:'inventory.valuation.rebuild',idempotencyKey,
    request:{productId,dryRun,reason:why},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'inventory.valuation.rebuild',branchId});
    const rows=planInventoryValuationRebuild(db,{branchId,productId});
    if(rows.some(row=>!row.rebuildable)) throw new AccountingConflictError('Immutable WAC event history is incomplete; rebuild is unsafe.');
    const changed=dryRun?0:applyInventoryValuationRebuild(db,{branchId,rows,now:at});
    audit(db,{actorUserId,branchId,action:dryRun?'inventory.valuation.rebuild.dry_run':'inventory.valuation.rebuilt',
      entityType:'inventory_valuation',entityId:productId??branchId,
      after:{reason:why,dryRun,productCount:rows.length,changed,reconciledBefore:rows.every(row=>row.reconciles)},now:at});
    return {dryRun,reason:why,productCount:rows.length,changed,rows};
  });
}
export function getAccountingJournal(db,{branchId,journalId}) { return getJournal(db,{branchId,journalId}); }
export function reverseAccountingJournal(db,{actorUserId,branchId,journalId,postingDate,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),id=required(journalId,'journalId'),date=dateOnly(postingDate,'postingDate'),why=required(reason,'reason',500);
  return command(db,{actorUserId,branchId,operation:'accounting.journal.reverse',idempotencyKey,request:{journalId:id,postingDate:date,reason:why},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.journal.reverse',branchId});
    const result=reverseJournalInTransaction(db,{actorUserId,branchId,journalId:id,postingDate:date,reason:why,now:at});
    audit(db,{actorUserId,branchId,action:'accounting.journal.reversed',entityType:'journal_entry',entityId:id,
      after:{reversalJournalId:result.id,reason:why},now:at});
    return {journalId:id,reversalJournalId:result.id,journalNumber:result.journalNumber,status:result.status};
  });
}

// Use the same posted lines and debit-minus-credit convention as the trial balance.
// Compute the running balance before filtering the displayed dates or page. The opening
// balance and range totals are aggregated over every posted line, not only the returned page.
export function readLedger(db,{branchId,accountId,fromDate,toDate,offset=0}) {
  const start=dateOnly(fromDate,'fromDate'),end=dateOnly(toDate,'toDate');
  if(start>end||!Number.isSafeInteger(offset)||offset<0) throw new RangeError('Invalid ledger range.');
  const rows=db.prepare(`WITH movements AS (
    SELECT j.id,j.journal_number,j.posting_date,j.description,l.line_no,
      CAST(l.debit_base_minor AS TEXT) AS debit,CAST(l.credit_base_minor AS TEXT) AS credit,
      CAST(SUM(l.debit_base_minor-l.credit_base_minor) OVER (
        ORDER BY j.posting_date,j.journal_number,j.id,l.line_no ROWS UNBOUNDED PRECEDING) AS TEXT) AS balance
    FROM journal_entries j JOIN journal_lines l ON j.id=l.journal_entry_id AND j.branch_id=l.branch_id
    WHERE j.branch_id=? AND l.account_id=? AND j.status='posted' AND j.posting_date<=?
  ) SELECT * FROM movements WHERE posting_date>=?
    ORDER BY posting_date,journal_number,id,line_no LIMIT 31 OFFSET ?`).all(branchId,accountId,end,start,offset);
  const opening=db.prepare(`SELECT CAST(COALESCE(SUM(l.debit_base_minor-l.credit_base_minor),0) AS TEXT) AS balance
    FROM journal_entries j JOIN journal_lines l ON j.id=l.journal_entry_id AND j.branch_id=l.branch_id
    WHERE j.branch_id=? AND l.account_id=? AND j.status='posted' AND j.posting_date<?`).get(branchId,accountId,start);
  const totals=db.prepare(`SELECT CAST(COALESCE(SUM(l.debit_base_minor),0) AS TEXT) AS debit,CAST(COALESCE(SUM(l.credit_base_minor),0) AS TEXT) AS credit
    FROM journal_entries j JOIN journal_lines l ON j.id=l.journal_entry_id AND j.branch_id=l.branch_id
    WHERE j.branch_id=? AND l.account_id=? AND j.status='posted' AND j.posting_date>=? AND j.posting_date<=?`).get(branchId,accountId,start,end);
  const openingBalanceMinor=BigInt(opening.balance);
  const closingBalanceMinor=openingBalanceMinor+BigInt(totals.debit)-BigInt(totals.credit);
  return {accountId,rows,
    openingBalanceMinor:String(openingBalanceMinor),
    totalDebitMinor:totals.debit,totalCreditMinor:totals.credit,
    closingBalanceMinor:String(closingBalanceMinor)};
}

// ---- Manual journal drafts: permission, idempotency and audit wrappers ----------------
export function createManualJournal(db,{actorUserId,branchId,postingDate,description,lines,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),date=dateOnly(postingDate,'postingDate');
  return command(db,{actorUserId,branchId,operation:'accounting.journal.draft.create',idempotencyKey,
    request:{postingDate:date,description:String(description??''),lines:lines??null},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.journal.draft',branchId});
    const result=createDraftJournal(db,{actorUserId,branchId,postingDate:date,description,lines,now:at});
    audit(db,{actorUserId,branchId,action:'accounting.journal.draft_created',entityType:'journal_entry',entityId:result.id,
      after:{journalNumber:result.journalNumber,postingDate:date,debitBaseMinor:result.debitBaseMinor,creditBaseMinor:result.creditBaseMinor},now:at});
    return result;
  });
}
export function updateManualJournal(db,{actorUserId,branchId,journalId,postingDate,description,lines,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),id=required(journalId,'journalId'),date=dateOnly(postingDate,'postingDate');
  return command(db,{actorUserId,branchId,operation:'accounting.journal.draft.update',idempotencyKey,
    request:{journalId:id,postingDate:date,description:String(description??''),lines:lines??null},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.journal.draft',branchId});
    const result=updateDraftJournal(db,{branchId,journalId:id,postingDate:date,description,lines,now:at});
    audit(db,{actorUserId,branchId,action:'accounting.journal.draft_updated',entityType:'journal_entry',entityId:id,
      after:{postingDate:date,debitBaseMinor:result.debitBaseMinor,creditBaseMinor:result.creditBaseMinor},now:at});
    return result;
  });
}
export function discardManualJournal(db,{actorUserId,branchId,journalId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),id=required(journalId,'journalId');
  return command(db,{actorUserId,branchId,operation:'accounting.journal.draft.discard',idempotencyKey,request:{journalId:id},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.journal.draft',branchId});
    const result=discardDraftJournal(db,{branchId,journalId:id});
    audit(db,{actorUserId,branchId,action:'accounting.journal.draft_discarded',entityType:'journal_entry',entityId:id,after:{discarded:true},now:at});
    return result;
  });
}
export function postManualJournal(db,{actorUserId,branchId,journalId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),id=required(journalId,'journalId');
  return command(db,{actorUserId,branchId,operation:'accounting.journal.draft.post',idempotencyKey,request:{journalId:id},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'accounting.journal.post',branchId});
    return postDraftJournal(db,{actorUserId,branchId,journalId:id,now:at});
  });
}
