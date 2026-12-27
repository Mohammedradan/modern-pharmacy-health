import { authorizePlatformRequest,PlatformPolicyError } from '../runtime/request-policy.js';
import { AuthorizationError,assertPermission } from '../services/authorization.js';
import { AccountingConflictError,readLedger,listAccounts,createAccount,updateAccount,listAccountVersions,listAccountingPeriods,createAccountingPeriod,
  closeAccountingPeriod,reopenAccountingPeriod,listJournals,getAccountingJournal,getTrialBalance,getFinancialSummary,
  reconcileAccounting,reverseAccountingJournal,rebuildInventoryValuation,
  createManualJournal,updateManualJournal,discardManualJournal,postManualJournal } from './service.js';
import { AccountingRuleError } from './journal.js';
import { getInventoryValuation,reconcileInventoryValuation } from './wac.js';

function response(status,body) { return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body}; }
function key(headers) {
  const value=headers['idempotency-key'];
  if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
  return value;
}
function mapError(error,onError) {
  onError(error);
  if(error instanceof PlatformPolicyError) return response(error.status,{error:error.code,message:error.message});
  if(error instanceof AuthorizationError) return response(403,{error:error.code,message:error.message});
  if(error instanceof AccountingConflictError) return response(409,{error:error.code,message:error.message});
  if(error instanceof AccountingRuleError) return response(error.status,{error:error.code,message:error.message});
  if(error instanceof TypeError||error instanceof RangeError) return response(400,{error:'INVALID_ACCOUNTING_REQUEST',message:error.message});
  if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint|accounting periods cannot overlap|journal lines are immutable|posted journals are immutable|journals cannot be deleted|draft journals can only be posted|journal must balance|journals must be created as drafts/.test(String(error?.message||'')))
    return response(409,{error:'ACCOUNTING_CONFLICT'});
  return response(500,{error:'INTERNAL_ERROR'});
}
export function createAccountingHttpHandlers(db,{allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{}}={}) {
  if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length) throw new TypeError('Database and explicit allowedOrigins are required.');
  const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
  const authorize=(method,headers,permissionCode,resourceCheck=null)=>authorizePlatformRequest(db,{
    method,headers,allowedOrigins,cookieName,permissionCode,resourceCheck,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()
  });
  return async function handleAccounting({method,path,headers={},body={},query={}}) {
    const workspace=query.workspace==='1';
    const read=(branch,data)=>response(200,workspace?{...data,branchId:branch.id,
      base:db.prepare('SELECT code,minor_unit_scale AS scale FROM currencies WHERE is_base=1 AND is_active=1').get()}:data);
    function checkBranch(branch) {
      if(body.expectedBranchId!==undefined && body.expectedBranchId!==branch.id)
        throw new PlatformPolicyError(409,'BRANCH_CHANGED','تغيّر الفرع النشط.');
    }
    const accountVersions=/^\/api\/v1\/accounting\/accounts\/([^/]+)\/versions$/.exec(path);
    const accountItem=/^\/api\/v1\/accounting\/accounts\/([^/]+)$/.exec(path);
    const periodClose=/^\/api\/v1\/accounting\/periods\/([^/]+)\/close$/.exec(path);
    const periodReopen=/^\/api\/v1\/accounting\/periods\/([^/]+)\/reopen$/.exec(path);
    const journalReverse=/^\/api\/v1\/accounting\/journals\/([^/]+)\/reverse$/.exec(path);
    const journalItem=/^\/api\/v1\/accounting\/journals\/([^/]+)$/.exec(path);
    const journalPost=/^\/api\/v1\/accounting\/journals\/([^/]+)\/post$/.exec(path);
    const journalDiscard=/^\/api\/v1\/accounting\/journals\/([^/]+)\/discard$/.exec(path);
    const journalExists=(database,branchId,journalId)=>Boolean(database.prepare('SELECT 1 FROM journal_entries WHERE id=? AND branch_id=?').get(journalId,branchId));
    try {
      const fromDate=query.fromDate??body.fromDate??null,toDate=query.toDate??body.toDate??null;
      if(method==='GET' && fromDate && toDate && fromDate>toDate) throw new TypeError('Invalid range.');
      if(path==='/api/v1/accounting/ledger'&&method==='GET') {
        const {identity,branch}=authorize(method,headers,'accounting.account.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM accounts WHERE id=? AND branch_id=?').get(query.accountId??'',branchId)));
        assertPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode:'accounting.journal.read'});
        return read(branch,{ledger:readLedger(db,{branchId:branch.id,accountId:query.accountId,fromDate,toDate,offset:Number(query.offset??0)})});
      }
      if(path==='/api/v1/accounting/accounts'&&method==='GET') {
        const {branch}=authorize(method,headers,'accounting.account.read');
        return read(branch,{accounts:listAccounts(db,{branchId:branch.id,includeInactive:workspace||body.includeInactive===true})});
      }
      if(path==='/api/v1/accounting/accounts'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'accounting.account.manage');
        return response(201,{account:createAccount(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(accountVersions&&method==='GET') {
        const accountId=decodeURIComponent(accountVersions[1]);
        const {branch}=authorize(method,headers,'accounting.account.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM accounts WHERE id=? AND branch_id=?').get(accountId,branchId)));
        return response(200,{versions:listAccountVersions(db,{branchId:branch.id,accountId})});
      }
      if(accountItem&&method==='PATCH') {
        const accountId=decodeURIComponent(accountItem[1]);
        const {identity,branch}=authorize(method,headers,'accounting.account.manage',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM accounts WHERE id=? AND branch_id=?').get(accountId,branchId)));
        return response(200,{account:updateAccount(db,{...body,actorUserId:identity.userId,branchId:branch.id,accountId,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/accounting/periods'&&method==='GET') {
        const {branch}=authorize(method,headers,'accounting.period.read');
        return read(branch,{periods:listAccountingPeriods(db,{branchId:branch.id})});
      }
      if(path==='/api/v1/accounting/periods'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'accounting.period.manage');
        checkBranch(branch);
        return response(201,{period:createAccountingPeriod(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(periodClose&&method==='POST') {
        const periodId=decodeURIComponent(periodClose[1]);
        const {identity,branch}=authorize(method,headers,'accounting.period.close',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM accounting_periods WHERE id=? AND branch_id=?').get(periodId,branchId)));
        checkBranch(branch);
        return response(200,{result:closeAccountingPeriod(db,{actorUserId:identity.userId,branchId:branch.id,periodId,
          expectedUpdatedAt:body.expectedUpdatedAt,reason:body.reason,idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(periodReopen&&method==='POST') {
        const periodId=decodeURIComponent(periodReopen[1]);
        const {identity,branch}=authorize(method,headers,'accounting.period.reopen',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM accounting_periods WHERE id=? AND branch_id=?').get(periodId,branchId)));
        checkBranch(branch);
        return response(200,{result:reopenAccountingPeriod(db,{actorUserId:identity.userId,branchId:branch.id,periodId,
          expectedUpdatedAt:body.expectedUpdatedAt,reason:body.reason,idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/accounting/journals'&&method==='GET') {
        const {branch}=authorize(method,headers,'accounting.journal.read');
        return read(branch,{journals:listJournals(db,{branchId:branch.id,fromDate,toDate,
          sourceType:query.sourceType??body.sourceType??null,status:query.status??body.status??'posted',
          limit:workspace?31:Number(query.limit??body.limit??50),offset:Number(query.offset??body.offset??0)})});
      }
      if(path==='/api/v1/accounting/journals'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'accounting.journal.draft');
        checkBranch(branch);
        return response(201,{journal:createManualJournal(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(journalItem&&method==='PATCH') {
        const journalId=decodeURIComponent(journalItem[1]);
        const {identity,branch}=authorize(method,headers,'accounting.journal.draft',
          ({db:database,branchId})=>journalExists(database,branchId,journalId));
        checkBranch(branch);
        return response(200,{journal:updateManualJournal(db,{...body,actorUserId:identity.userId,branchId:branch.id,journalId,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(journalDiscard&&method==='POST') {
        const journalId=decodeURIComponent(journalDiscard[1]);
        const {identity,branch}=authorize(method,headers,'accounting.journal.draft',
          ({db:database,branchId})=>journalExists(database,branchId,journalId));
        checkBranch(branch);
        return response(200,{result:discardManualJournal(db,{actorUserId:identity.userId,branchId:branch.id,journalId,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(journalPost&&method==='POST') {
        const journalId=decodeURIComponent(journalPost[1]);
        const {identity,branch}=authorize(method,headers,'accounting.journal.post',
          ({db:database,branchId})=>journalExists(database,branchId,journalId));
        checkBranch(branch);
        return response(200,{journal:postManualJournal(db,{actorUserId:identity.userId,branchId:branch.id,journalId,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(journalReverse&&method==='POST') {
        const journalId=decodeURIComponent(journalReverse[1]);
        const {identity,branch}=authorize(method,headers,'accounting.journal.reverse',
          ({db:database,branchId})=>Boolean(database.prepare("SELECT 1 FROM journal_entries WHERE id=? AND branch_id=? AND status='posted'").get(journalId,branchId)));
        return response(201,{reversal:reverseAccountingJournal(db,{...body,actorUserId:identity.userId,branchId:branch.id,journalId,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(journalItem&&method==='GET') {
        const journalId=decodeURIComponent(journalItem[1]);
        const {branch}=authorize(method,headers,'accounting.journal.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM journal_entries WHERE id=? AND branch_id=?').get(journalId,branchId)));
        const journal=getAccountingJournal(db,{branchId:branch.id,journalId});
        return journal?read(branch,{journal}):response(404,{error:'JOURNAL_NOT_FOUND'});
      }
      if(path==='/api/v1/accounting/trial-balance'&&method==='GET') {
        const {branch}=authorize(method,headers,'accounting.reconcile');
        return read(branch,{trialBalance:getTrialBalance(db,{branchId:branch.id,fromDate,toDate}),
          financialSummary:getFinancialSummary(db,{branchId:branch.id,fromDate,toDate})});
      }
      if(path==='/api/v1/accounting/financial-summary'&&method==='GET') {
        const {branch}=authorize(method,headers,'accounting.reconcile');
        return read(branch,{financialSummary:getFinancialSummary(db,{branchId:branch.id,fromDate,toDate})});
      }
      if(path==='/api/v1/accounting/reconciliation'&&method==='GET') {
        const {branch}=authorize(method,headers,'accounting.reconcile');
        return read(branch,{reconciliation:reconcileAccounting(db,{branchId:branch.id})});
      }
      if(path==='/api/v1/inventory/valuation'&&method==='GET') {
        const {branch}=authorize(method,headers,'inventory.cost.read');
        return response(200,{valuation:getInventoryValuation(db,{branchId:branch.id,productId:body.productId??null})});
      }
      if(path==='/api/v1/inventory/valuation/rebuild'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'inventory.valuation.rebuild');
        return response(200,{result:rebuildInventoryValuation(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:key(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/valuation/reconciliation'&&method==='GET') {
        const {branch}=authorize(method,headers,'inventory.cost.reconcile');
        return response(200,{reconciliation:reconcileInventoryValuation(db,{branchId:branch.id})});
      }
      return response(404,{error:'NOT_FOUND'});
    } catch(error) { return mapError(error,onError); }
  };
}
