import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { createSession } from '../src/platform/authentication.js';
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
