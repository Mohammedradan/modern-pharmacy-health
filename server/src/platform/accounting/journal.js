import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';

// Business-rule failures carry a stable code and HTTP status; they never surface as 500.
export class AccountingRuleError extends Error {
  constructor(code,message,status=409) { super(message); this.code=code; this.status=status; }
}

const MAX=9_223_372_036_854_775_807n;
function amount(value,name) {
  let n;
  try { n=typeof value==='bigint'?value:BigInt(value); } catch { n=-1n; }
  if(n<0n||n>MAX) throw new RangeError(name+' must be a non-negative SQLite integer.');
  return n;
}
function required(value,name,max=180) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new TypeError(name+' is required.');
  return value.trim();
}
function journalNumber(db,branchId,now) {
  db.prepare("INSERT OR IGNORE INTO document_sequences(branch_id,document_type,prefix,current_value,updated_at) VALUES(?,'journal','JRN',0,?)")
    .run(branchId,now);
  const row=db.prepare("UPDATE document_sequences SET current_value=current_value+1,updated_at=? WHERE branch_id=? AND document_type='journal' RETURNING prefix,current_value")
    .get(now,branchId);
  return row.prefix+'-'+String(row.current_value).padStart(8,'0');
}
export function postJournalInTransaction(db,{
  actorUserId,branchId,sourceType,sourceId,postingKind,postingDate,description,lines,
  now=new Date().toISOString(),reversalOfId=null
}) {
  const source=required(sourceType,'sourceType',80),sourceKey=required(sourceId,'sourceId',160);
  const kind=required(postingKind,'postingKind',80),date=required(postingDate,'postingDate',10);
  const memo=required(description,'description',500);
  if(!Array.isArray(lines)||lines.length<2||lines.length>200) throw new TypeError('A journal requires between 2 and 200 lines.');
  const existing=db.prepare('SELECT id,status,journal_number FROM journal_entries WHERE branch_id=? AND source_type=? AND source_id=? AND posting_kind=?')
    .get(branchId,source,sourceKey,kind);
  if(existing) {
    if(existing.status!=='posted') throw new AccountingRuleError('JOURNAL_SOURCE_NOT_POSTED','A prior journal source is not fully posted.');
    return {id:existing.id,journalNumber:existing.journal_number,status:'posted',replayed:true};
  }
  const period=db.prepare("SELECT id FROM accounting_periods WHERE branch_id=? AND status='open' AND starts_on<=? AND ends_on>=? ORDER BY starts_on DESC LIMIT 1")
    .get(branchId,date,date);
  if(!period) throw new AccountingRuleError('PERIOD_NOT_OPEN','No open accounting period covers the posting date.');
  const normalized=lines.map((line,index)=>{
    const debit=amount(line.debitBaseMinor??0,'debitBaseMinor');
    const credit=amount(line.creditBaseMinor??0,'creditBaseMinor');
    if((debit>0n)===(credit>0n)) throw new TypeError('Each journal line must have exactly one positive debit or credit.');
    const transactionAmount=amount(line.transactionAmountMinor??0,'transactionAmountMinor');
    const currency=required(line.transactionCurrency,'transactionCurrency',3);
    const control=required(line.controlKey,'controlKey',80);
    const account=db.prepare('SELECT id FROM accounts WHERE branch_id=? AND control_key=? AND is_active=1').get(branchId,control);
    if(!account) throw new AccountingRuleError('ACCOUNT_UNAVAILABLE','Active chart account is missing for control key '+control+'.');
    if(!db.prepare('SELECT 1 FROM currencies WHERE code=? AND is_active=1').get(currency)) throw new AccountingRuleError('CURRENCY_INACTIVE','Journal transaction currency is inactive.');
    return {lineNo:index+1,accountId:account.id,currency,transactionAmount,debit,credit,
      fxRateId:line.fxRateId??null,fxRateScaled:line.fxRateScaled??null,fxRateScale:line.fxRateScale??null,
      memo:line.memo===undefined?null:String(line.memo).slice(0,300)};
  });
  const debits=normalized.reduce((sum,line)=>sum+line.debit,0n);
  const credits=normalized.reduce((sum,line)=>sum+line.credit,0n);
  if(debits!==credits||debits===0n) throw new AccountingRuleError('JOURNAL_UNBALANCED','Journal base-currency debits and credits must balance exactly.');
  const id=randomUUID(),number=journalNumber(db,branchId,now);
  db.prepare("INSERT INTO journal_entries(id,branch_id,period_id,journal_number,posting_date,source_type,source_id,posting_kind,status,description,created_by,created_at,reversal_of_id) VALUES(?,?,?,?,?,?,?,?,'draft',?,?,?,?)")
    .run(id,branchId,period.id,number,date,source,sourceKey,kind,memo,actorUserId,now,reversalOfId);
  const insert=db.prepare('INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,transaction_amount_minor,fx_rate_id,fx_rate_scaled,fx_rate_scale,debit_base_minor,credit_base_minor,memo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const line of normalized) insert.run(randomUUID(),branchId,id,line.lineNo,line.accountId,line.currency,
    line.transactionAmount,line.fxRateId,line.fxRateScaled,line.fxRateScale,line.debit,line.credit,line.memo,now);
  db.prepare('INSERT INTO journal_sources(id,branch_id,journal_entry_id,source_type,source_id,posting_kind,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(randomUUID(),branchId,id,source,sourceKey,kind,now);
  db.prepare("UPDATE journal_entries SET status='posted',posted_by=?,posted_at=? WHERE id=? AND branch_id=? AND status='draft'")
    .run(actorUserId,now,id,branchId);
  appendAuditEvent(db,{actorUserId,branchId,action:'accounting.journal.posted',entityType:'journal_entry',
    entityId:id,after:{journalNumber:number,sourceType:source,sourceId:sourceKey,postingKind:kind,
      debitBaseMinor:String(debits),creditBaseMinor:String(credits)},requestId:randomUUID(),occurredAt:now});
  return {id,journalNumber:number,status:'posted',replayed:false,debitBaseMinor:String(debits),creditBaseMinor:String(credits)};
}
export function reverseJournalInTransaction(db,{actorUserId,branchId,journalId,postingDate,reason,now=new Date().toISOString()}) {
  const original=db.prepare("SELECT id,source_type,source_id,journal_number,status FROM journal_entries WHERE id=? AND branch_id=? AND status='posted'")
    .get(journalId,branchId);
  if(!original) throw new AccountingRuleError('JOURNAL_NOT_REVERSIBLE','Posted journal is unavailable for reversal.');
  const prior=db.prepare("SELECT id,journal_number FROM journal_entries WHERE branch_id=? AND reversal_of_id=? AND status='posted'")
    .get(branchId,journalId);
  if(prior) return {id:prior.id,journalNumber:prior.journal_number,status:'posted',replayed:true};
  const lineStmt=db.prepare('SELECT jl.transaction_currency,jl.transaction_amount_minor,jl.fx_rate_id,jl.fx_rate_scaled,jl.fx_rate_scale,jl.debit_base_minor,jl.credit_base_minor,a.control_key FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id AND a.branch_id=jl.branch_id WHERE jl.journal_entry_id=? AND jl.branch_id=? ORDER BY jl.line_no');
  const originalLines=lineStmt.all(journalId,branchId);
  const lines=originalLines.map(line=>({controlKey:line.control_key,transactionCurrency:line.transaction_currency,
    transactionAmountMinor:line.transaction_amount_minor,fxRateId:line.fx_rate_id,fxRateScaled:line.fx_rate_scaled,
    fxRateScale:line.fx_rate_scale,debitBaseMinor:line.credit_base_minor,creditBaseMinor:line.debit_base_minor,
    memo:'Reversal: '+reason}));
  return postJournalInTransaction(db,{actorUserId,branchId,sourceType:'journal_reversal',sourceId:journalId,
    postingKind:'reversal',postingDate,description:'Reversal of '+original.journal_number+': '+reason,
    lines,now,reversalOfId:journalId});
}
export function getJournal(db,{branchId,journalId}) {
  const header=db.prepare('SELECT j.id,j.journal_number,j.posting_date,j.source_type,j.source_id,j.posting_kind,j.status,j.description,j.posted_at,j.created_at,'+
    '(SELECT display_name FROM users WHERE id=j.created_by) AS created_by_name,(SELECT display_name FROM users WHERE id=j.posted_by) AS posted_by_name FROM journal_entries j WHERE j.id=? AND j.branch_id=?')
    .get(journalId,branchId);
  if(!header) return null;
  const reversedBy=db.prepare("SELECT id,journal_number FROM journal_entries WHERE branch_id=? AND reversal_of_id=? AND status='posted'").get(branchId,journalId)??null;
  const reversalOf=db.prepare('SELECT je.id,je.journal_number FROM journal_entries je WHERE je.branch_id=? AND je.id=(SELECT reversal_of_id FROM journal_entries WHERE id=? AND branch_id=?)').get(branchId,journalId,branchId)??null;
  const lines=db.prepare('SELECT jl.line_no,a.id AS account_id,a.account_code,a.account_name,jl.transaction_currency,CAST(jl.transaction_amount_minor AS TEXT) AS transaction_amount_minor,CAST(jl.debit_base_minor AS TEXT) AS debit_base_minor,CAST(jl.credit_base_minor AS TEXT) AS credit_base_minor,jl.memo FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id AND a.branch_id=jl.branch_id WHERE jl.journal_entry_id=? AND jl.branch_id=? ORDER BY jl.line_no')
    .all(journalId,branchId);
  return {...header,reversedBy:reversedBy?{id:reversedBy.id,journalNumber:reversedBy.journal_number}:null,reversalOf:reversalOf?{id:reversalOf.id,journalNumber:reversalOf.journal_number}:null,lines};
}

// ---- Manual journal drafts (migration 0038) -------------------------------------------
// A draft is a status='draft' header with draft-only lines. It takes a temporary number and
// receives its sequential JRN number only when posted, so discarded drafts leave no gaps.
const DRAFT_NUMBER_PREFIX='DRAFT-';
function baseCurrencyCode(db) {
  const row=db.prepare('SELECT code FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!row) throw new AccountingRuleError('BASE_CURRENCY_MISSING','Active base currency is required.');
  return row.code;
}
function openPeriodFor(db,branchId,date) {
  return db.prepare("SELECT id FROM accounting_periods WHERE branch_id=? AND status='open' AND starts_on<=? AND ends_on>=? ORDER BY starts_on DESC LIMIT 1")
    .get(branchId,date,date);
}
function normalizeManualLines(db,{branchId,lines}) {
  if(!Array.isArray(lines)||lines.length<2||lines.length>200) throw new TypeError('A journal requires between 2 and 200 lines.');
  const currency=baseCurrencyCode(db);
  const normalized=lines.map((line,index)=>{
    if(!line||typeof line!=='object'||Array.isArray(line)) throw new TypeError('Each journal line must be an object.');
    const accountId=required(line.accountId,'accountId',64);
    const debit=amount(line.debitBaseMinor??0,'debitBaseMinor');
    const credit=amount(line.creditBaseMinor??0,'creditBaseMinor');
    if((debit>0n)===(credit>0n)) throw new TypeError('Each journal line must have exactly one positive debit or credit.');
    const account=db.prepare('SELECT id FROM accounts WHERE id=? AND branch_id=? AND is_active=1').get(accountId,branchId);
    if(!account) throw new AccountingRuleError('ACCOUNT_UNAVAILABLE','Journal line account is not an active account of this branch.');
    const memo=line.memo==null?null:String(line.memo).trim().slice(0,300)||null;
    return {lineNo:index+1,accountId,debit,credit,transactionAmount:debit>0n?debit:credit,memo};
  });
  const debits=normalized.reduce((sum,line)=>sum+line.debit,0n);
  const credits=normalized.reduce((sum,line)=>sum+line.credit,0n);
  if(debits!==credits||debits===0n) throw new AccountingRuleError('JOURNAL_UNBALANCED','Journal debits and credits must balance exactly before posting.');
  return {currency,lines:normalized,debits,credits};
}
function insertDraftLines(db,{branchId,journalId,currency,lines,now}) {
  const insert=db.prepare('INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,transaction_amount_minor,fx_rate_id,fx_rate_scaled,fx_rate_scale,debit_base_minor,credit_base_minor,memo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const line of lines) insert.run(randomUUID(),branchId,journalId,line.lineNo,line.accountId,currency,line.transactionAmount,null,null,null,line.debit,line.credit,line.memo,now);
}
function draftHeader(db,{branchId,journalId}) {
  const header=db.prepare('SELECT id,status,posting_date,journal_number FROM journal_entries WHERE id=? AND branch_id=?').get(journalId,branchId);
  if(!header) throw new AccountingRuleError('JOURNAL_NOT_FOUND','Journal was not found in this branch.',404);
  if(header.status!=='draft') throw new AccountingRuleError('JOURNAL_NOT_DRAFT','Only draft journals can be changed; posted and reversed journals are immutable.');
  return header;
}
export function createDraftJournal(db,{actorUserId,branchId,postingDate,description,lines,now=new Date().toISOString()}) {
  const date=required(postingDate,'postingDate',10),memo=required(description,'description',500);
  const period=openPeriodFor(db,branchId,date);
  if(!period) throw new AccountingRuleError('PERIOD_NOT_OPEN','No open accounting period covers the posting date.');
  const normalized=normalizeManualLines(db,{branchId,lines});
  const id=randomUUID(),number=DRAFT_NUMBER_PREFIX+id.slice(0,8).toUpperCase();
  db.prepare("INSERT INTO journal_entries(id,branch_id,period_id,journal_number,posting_date,source_type,source_id,posting_kind,status,description,created_by,created_at,reversal_of_id) VALUES(?,?,?,?,?,?,?,?,'draft',?,?,?,?)")
    .run(id,branchId,period.id,number,date,'manual',id,'manual',memo,actorUserId,now,null);
  insertDraftLines(db,{branchId,journalId:id,currency:normalized.currency,lines:normalized.lines,now});
  return {id,journalNumber:number,status:'draft',debitBaseMinor:String(normalized.debits),creditBaseMinor:String(normalized.credits)};
}
export function updateDraftJournal(db,{branchId,journalId,postingDate,description,lines,now=new Date().toISOString()}) {
  draftHeader(db,{branchId,journalId});
  const date=required(postingDate,'postingDate',10),memo=required(description,'description',500);
  const period=openPeriodFor(db,branchId,date);
  if(!period) throw new AccountingRuleError('PERIOD_NOT_OPEN','No open accounting period covers the posting date.');
  const normalized=normalizeManualLines(db,{branchId,lines});
  db.prepare("DELETE FROM journal_lines WHERE journal_entry_id=? AND branch_id=?").run(journalId,branchId);
  const changed=db.prepare("UPDATE journal_entries SET period_id=?,posting_date=?,description=? WHERE id=? AND branch_id=? AND status='draft'")
    .run(period.id,date,memo,journalId,branchId).changes;
  if(changed!==1) throw new AccountingRuleError('JOURNAL_NOT_DRAFT','Only draft journals can be changed; posted and reversed journals are immutable.');
  insertDraftLines(db,{branchId,journalId,currency:normalized.currency,lines:normalized.lines,now});
  return {id:journalId,status:'draft',debitBaseMinor:String(normalized.debits),creditBaseMinor:String(normalized.credits)};
}
export function discardDraftJournal(db,{branchId,journalId}) {
  draftHeader(db,{branchId,journalId});
  db.prepare('DELETE FROM journal_lines WHERE journal_entry_id=? AND branch_id=?').run(journalId,branchId);
  const changed=db.prepare("DELETE FROM journal_entries WHERE id=? AND branch_id=? AND status='draft'").run(journalId,branchId).changes;
  if(changed!==1) throw new AccountingRuleError('JOURNAL_NOT_DRAFT','Only draft journals can be discarded.');
  return {id:journalId,discarded:true};
}
export function postDraftJournal(db,{actorUserId,branchId,journalId,now=new Date().toISOString()}) {
  const header=draftHeader(db,{branchId,journalId});
  const totals=readBigTotals(db,{branchId,journalId});
  if(totals.count<2||totals.debits!==totals.credits||totals.debits===0n)
    throw new AccountingRuleError('JOURNAL_UNBALANCED','Journal debits and credits must balance exactly before posting.');
  const inactive=db.prepare('SELECT COUNT(*) AS n FROM journal_lines l JOIN accounts a ON a.id=l.account_id AND a.branch_id=l.branch_id WHERE l.journal_entry_id=? AND l.branch_id=? AND a.is_active=0')
    .get(journalId,branchId).n;
  if(Number(inactive)>0) throw new AccountingRuleError('ACCOUNT_UNAVAILABLE','A journal line uses an inactive account; edit the draft before posting.');
  const period=openPeriodFor(db,branchId,header.posting_date);
  if(!period) throw new AccountingRuleError('PERIOD_NOT_OPEN','No open accounting period covers the posting date.');
  const number=journalNumber(db,branchId,now);
  const changed=db.prepare("UPDATE journal_entries SET journal_number=?,period_id=?,status='posted',posted_by=?,posted_at=? WHERE id=? AND branch_id=? AND status='draft'")
    .run(number,period.id,actorUserId,now,journalId,branchId).changes;
  if(changed!==1) throw new AccountingRuleError('JOURNAL_NOT_DRAFT','Only draft journals can be posted.');
  db.prepare('INSERT INTO journal_sources(id,branch_id,journal_entry_id,source_type,source_id,posting_kind,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(randomUUID(),branchId,journalId,'manual',journalId,'manual',now);
  appendAuditEvent(db,{actorUserId,branchId,action:'accounting.journal.posted',entityType:'journal_entry',
    entityId:journalId,after:{journalNumber:number,sourceType:'manual',sourceId:journalId,postingKind:'manual',
      debitBaseMinor:String(totals.debits),creditBaseMinor:String(totals.credits)},requestId:randomUUID(),occurredAt:now});
  return {id:journalId,journalNumber:number,status:'posted',debitBaseMinor:String(totals.debits),creditBaseMinor:String(totals.credits)};
}
function readBigTotals(db,{branchId,journalId}) {
  const rows=db.prepare('SELECT debit_base_minor AS debit,credit_base_minor AS credit FROM journal_lines WHERE journal_entry_id=? AND branch_id=?').all(journalId,branchId);
  return rows.reduce((acc,row)=>({count:acc.count+1,debits:acc.debits+BigInt(row.debit),credits:acc.credits+BigInt(row.credit)}),{count:0,debits:0n,credits:0n});
}
