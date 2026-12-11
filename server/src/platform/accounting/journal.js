import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../audit.js';
import { convertMinor,currencyInfo } from './fx.js';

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
    if(existing.status!=='posted') throw new Error('A prior journal source is not fully posted.');
    return {id:existing.id,journalNumber:existing.journal_number,status:'posted',replayed:true};
  }
  const period=db.prepare("SELECT id FROM accounting_periods WHERE branch_id=? AND status='open' AND starts_on<=? AND ends_on>=? ORDER BY starts_on DESC LIMIT 1")
    .get(branchId,date,date);
  if(!period) throw new Error('No open accounting period covers the posting date.');
  const base=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!base) throw new Error('Active base accounting currency is required.');
  const normalized=lines.map((line,index)=>{
    const debit=amount(line.debitBaseMinor??0,'debitBaseMinor');
    const credit=amount(line.creditBaseMinor??0,'creditBaseMinor');
    if((debit>0n)===(credit>0n)) throw new TypeError('Each journal line must have exactly one positive debit or credit.');
    const transactionAmount=amount(line.transactionAmountMinor??0,'transactionAmountMinor');
    if(transactionAmount===0n) throw new TypeError('Journal transaction amount must be positive.');
    const currency=required(line.transactionCurrency,'transactionCurrency',3),currencyRow=currencyInfo(db,currency);
    const control=required(line.controlKey,'controlKey',80);
    const account=db.prepare('SELECT id FROM accounts WHERE branch_id=? AND control_key=? AND is_active=1').get(branchId,control);
    if(!account) throw new Error('Active chart account is missing for control key '+control+'.');
    const fxRateId=line.fxRateId??null,fxRateScaled=line.fxRateScaled??null,fxRateScale=line.fxRateScale??null;
    const baseLine=debit+credit;
    if(currency===base.code) {
      if(fxRateId!==null||fxRateScaled!==null||fxRateScale!==null||transactionAmount!==baseLine)
        throw new Error('Base-currency journal line must have no FX snapshot and equal base amount.');
    } else {
      if(!fxRateId||fxRateScaled===null||fxRateScale===null) throw new Error('Foreign-currency journal line requires its approved FX snapshot.');
      const rate=db.prepare("SELECT CAST(rate_scaled AS TEXT) AS rate_scaled,rate_scale FROM exchange_rates WHERE id=? AND branch_id=? AND from_currency=? AND to_currency=? AND approval_status='approved'")
        .get(fxRateId,branchId,currency,base.code);
      if(!rate||BigInt(rate.rate_scaled)!==BigInt(fxRateScaled)||rate.rate_scale!==fxRateScale)
        throw new Error('Journal FX snapshot does not match an approved directional rate.');
      const expected=convertMinor(transactionAmount,currencyRow.minor_unit_scale,base.minor_unit_scale,BigInt(fxRateScaled),fxRateScale);
      if(expected!==baseLine) throw new Error('Journal base amount does not match the stored FX snapshot.');
    }
    return {lineNo:index+1,accountId:account.id,currency,transactionAmount,debit,credit,
      fxRateId,fxRateScaled,fxRateScale,memo:line.memo===undefined?null:String(line.memo).slice(0,300)};
  });
  const debits=normalized.reduce((sum,line)=>sum+line.debit,0n);
  const credits=normalized.reduce((sum,line)=>sum+line.credit,0n);
  if(debits!==credits||debits===0n) throw new Error('Journal base-currency debits and credits must balance exactly.');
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
  const why=required(reason,'reason',500);
  const original=db.prepare("SELECT id,source_type,source_id,journal_number,status FROM journal_entries WHERE id=? AND branch_id=? AND status='posted'")
    .get(journalId,branchId);
  if(!original) throw new Error('Posted journal is unavailable for reversal.');
  const prior=db.prepare("SELECT id,journal_number FROM journal_entries WHERE branch_id=? AND reversal_of_id=? AND status='posted'")
    .get(branchId,journalId);
  if(prior) return {id:prior.id,journalNumber:prior.journal_number,status:'posted',replayed:true};
  const lineStmt=db.prepare('SELECT jl.transaction_currency,CAST(jl.transaction_amount_minor AS TEXT) AS transaction_amount_minor,jl.fx_rate_id,CAST(jl.fx_rate_scaled AS TEXT) AS fx_rate_scaled,jl.fx_rate_scale,CAST(jl.debit_base_minor AS TEXT) AS debit_base_minor,CAST(jl.credit_base_minor AS TEXT) AS credit_base_minor,a.control_key FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id AND a.branch_id=jl.branch_id WHERE jl.journal_entry_id=? AND jl.branch_id=? ORDER BY jl.line_no');
  const originalLines=lineStmt.all(journalId,branchId);
  const lines=originalLines.map(line=>({controlKey:line.control_key,transactionCurrency:line.transaction_currency,
    transactionAmountMinor:line.transaction_amount_minor,fxRateId:line.fx_rate_id,fxRateScaled:line.fx_rate_scaled,
    fxRateScale:line.fx_rate_scale,debitBaseMinor:line.credit_base_minor,creditBaseMinor:line.debit_base_minor,
    memo:'Reversal: '+why}));
  return postJournalInTransaction(db,{actorUserId,branchId,sourceType:'journal_reversal',sourceId:journalId,
    postingKind:'reversal',postingDate,description:'Reversal of '+original.journal_number+': '+why,
    lines,now,reversalOfId:journalId});
}
export function getJournal(db,{branchId,journalId}) {
  const header=db.prepare('SELECT id,journal_number,posting_date,source_type,source_id,posting_kind,status,description,posted_at FROM journal_entries WHERE id=? AND branch_id=?')
    .get(journalId,branchId);
  if(!header) return null;
  const lines=db.prepare('SELECT jl.line_no,a.account_code,a.account_name,jl.transaction_currency,CAST(jl.transaction_amount_minor AS TEXT) AS transaction_amount_minor,CAST(jl.debit_base_minor AS TEXT) AS debit_base_minor,CAST(jl.credit_base_minor AS TEXT) AS credit_base_minor,jl.memo FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id AND a.branch_id=jl.branch_id WHERE jl.journal_entry_id=? AND jl.branch_id=? ORDER BY jl.line_no')
    .all(journalId,branchId);
  return {...header,lines};
}
