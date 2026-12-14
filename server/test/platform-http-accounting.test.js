import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { postJournalInTransaction } from '../src/platform/accounting/journal.js';
import { createAccountingHttpHandlers } from '../src/platform/accounting/http-accounting.js';

const now='2026-06-01T00:00:00.000Z';
test('accounting HTTP API exposes chart versions, periods, journals, trial balance and reconciliation',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m8-http-')),dbPath=join(dir,'accounting-http.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000099',now});
  const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
  const session=createSession(db,{userId:boot.userId,now});
  const handler=createAccountingHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
  const headers={origin:'https://pharmacy.example.test',cookie:'__Host-pharmacy_session='+session.token,
    'x-csrf-token':session.csrfToken,'idempotency-key':'m8-http-key-001'};
  const accounts=await handler({method:'GET',path:'/api/v1/accounting/accounts',headers});
  assert.equal(accounts.status,200);
  const created=await handler({method:'POST',path:'/api/v1/accounting/accounts',headers,
    body:{accountCode:'9200',accountName:'مصروف اختباري',accountType:'expense',normalBalance:'debit',controlKey:'http_expense'}});
  assert.equal(created.status,201);
  const accountId=created.body.account.id;
  const updated=await handler({method:'PATCH',path:'/api/v1/accounting/accounts/'+accountId,headers,
    body:{expectedVersion:1,accountName:'مصروف تشغيلي',reason:'تحديث الاسم'}});
  assert.equal(updated.status,200);
  assert.equal(updated.body.account.versionNo,2);
  const versions=await handler({method:'GET',path:'/api/v1/accounting/accounts/'+accountId+'/versions',headers});
  assert.equal(versions.status,200);
  assert.equal(versions.body.versions.length,2);
  const period=await handler({method:'POST',path:'/api/v1/accounting/periods',headers,
    body:{periodCode:'2027',startsOn:'2027-01-01',endsOn:'2027-12-31'}});
  assert.equal(period.status,201);
  const periods=await handler({method:'GET',path:'/api/v1/accounting/periods',headers});
  assert.ok(periods.body.periods.some(x=>x.id===period.body.period.id));
  const original=postJournalInTransaction(db,{actorUserId:boot.userId,branchId:boot.branchId,sourceType:'http_test',
    sourceId:'http-manual-1',postingKind:'manual',postingDate:'2026-06-01',description:'HTTP journal',now,
    lines:[
      {controlKey:'cash_on_hand',transactionCurrency:'YER',transactionAmountMinor:'100',debitBaseMinor:'100',creditBaseMinor:'0'},
      {controlKey:'owner_equity',transactionCurrency:'YER',transactionAmountMinor:'100',debitBaseMinor:'0',creditBaseMinor:'100'}
    ]});
  const journal=await handler({method:'GET',path:'/api/v1/accounting/journals/'+original.id,headers});
  assert.equal(journal.status,200);
  assert.equal(journal.body.journal.lines.length,2);
  const reversed=await handler({method:'POST',path:'/api/v1/accounting/journals/'+original.id+'/reverse',headers,
    body:{postingDate:'2026-06-01',reason:'اختبار عكس القيد'}});
  assert.equal(reversed.status,201);
  const trial=await handler({method:'GET',path:'/api/v1/accounting/trial-balance',headers});
  assert.equal(trial.status,200);
  const reconciliation=await handler({method:'GET',path:'/api/v1/accounting/reconciliation',headers});
  assert.equal(reconciliation.status,200);
  assert.equal(reconciliation.body.reconciliation.reconciles,true);
  const valuation=await handler({method:'GET',path:'/api/v1/inventory/valuation',headers});
  assert.equal(valuation.status,200);
  const valuationReconciliation=await handler({method:'GET',path:'/api/v1/inventory/valuation/reconciliation',headers});
  assert.equal(valuationReconciliation.status,200);
  const rebuild=await handler({method:'POST',path:'/api/v1/inventory/valuation/rebuild',headers,
    body:{dryRun:true,reason:'اختبار آمن لإعادة بناء التكلفة'}});
  assert.equal(rebuild.status,200);
  assert.equal(rebuild.body.result.dryRun,true);
  const closed=await handler({method:'POST',path:'/api/v1/accounting/periods/'+period.body.period.id+'/close',headers,
    body:{reason:'إقفال اختباري'}});
  assert.equal(closed.status,200);
  const reopened=await handler({method:'POST',path:'/api/v1/accounting/periods/'+period.body.period.id+'/reopen',headers,
    body:{reason:'إعادة فتح للمراجعة'}});
  assert.equal(reopened.status,200);
  const denied=await handler({method:'GET',path:'/api/v1/accounting/accounts',headers:{}});
  assert.equal(denied.status,401);
});

test('accounting workspace retains historical movements, includes prior balances and guards period transitions',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'modern-books-')),dbPath=join(dir,'books.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));migrateDatabase({dbPath});
 const {userId,branchId}=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000099',now});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON');t.after(()=>db.close());
 const session=createSession(db,{userId,now});
 const origin='https://pharmacy.example.test';
 const handle=createAccountingHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(now)});
 const headers={origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken,'idempotency-key':'books-key'};
 const path='/api/v1/accounting/';
 const read=(route,query={})=>handle({method:'GET',path:path+route,query:{workspace:'1',...query},headers});
 const post=(route,body,method='POST')=>handle({method,path:path+route,headers,body});
 const created=await post('accounts',{accountCode:'9200',accountName:'مصروف',accountType:'expense',normalBalance:'debit',controlKey:'test_expense'});
 const accountId=created.body.account.id;
 for(const [date,amount] of [['2026-05-31','9007199254740993'],['2026-06-01','101'],['2026-06-02','102']]) {
  postJournalInTransaction(db,{actorUserId:userId,branchId,sourceType:'test',sourceId:date,postingKind:'manual',postingDate:date,description:'حركة اختبار',now,
   lines:[{controlKey:'test_expense',transactionCurrency:'YER',transactionAmountMinor:amount,debitBaseMinor:amount},
    {controlKey:'owner_equity',transactionCurrency:'YER',transactionAmountMinor:amount,creditBaseMinor:amount}]});
 }
 assert.equal((await post('accounts/'+accountId,{expectedVersion:1,isActive:false,reason:'إيقاف'},'PATCH')).status,200);
 const range={fromDate:'2026-06-01',toDate:'2026-06-01'};
 const trial=(await read('trial-balance',range)).body;
 assert.equal(trial.branchId,branchId);
 assert.equal(trial.trialBalance.find(a=>a.id===accountId).balanceBaseMinor,'101');
 assert.equal((await read('journals',range)).body.journals.length,1);
 const ledger=(await read('ledger',{...range,accountId})).body.ledger;
 assert.equal(ledger.rows.length,1);assert.equal(ledger.rows[0].balance,'9007199254741094');
 assert.equal((await read('ledger',{...range,accountId,offset:'1'})).body.ledger.rows.length,0);
 assert.equal((await read('ledger',{...range,accountId:'other'})).status,404);
 assert.equal((await read('journals',{...range,offset:'-1'})).status,400);
 assert.equal((await read('trial-balance',{...range,fromDate:'2026-07-01'})).status,400);
 const period=(await read('periods')).body.periods[0];
 const close='periods/'+period.id+'/close';
 for(const route of ['periods',close,'periods/'+period.id+'/reopen'])assert.equal((await post(route,{expectedBranchId:'other'})).body.error,'BRANCH_CHANGED');
 assert.equal((await post(close,{expectedUpdatedAt:'stale',reason:'اختبار'})).status,409);
 const body={expectedUpdatedAt:period.updated_at,expectedBranchId:branchId,reason:'اختبار'};
 assert.equal((await post(close,body)).body.result.status,'closed');
 assert.equal((await post(close,body)).body.result.replayed,true);
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='accounting.period.closed'").get().n,1);
 db.exec("DELETE FROM role_permissions WHERE permission_id=(SELECT id FROM permissions WHERE code='accounting.journal.read')");
 assert.equal((await read('ledger',{...range,accountId})).status,403);
});
