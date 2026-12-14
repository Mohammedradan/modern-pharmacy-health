import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { postJournalInTransaction } from '../src/platform/accounting/journal.js';
import { createAccount,createAccountingPeriod,closeAccountingPeriod,reopenAccountingPeriod,
  listAccounts,listAccountVersions,updateAccount,listAccountingPeriods,listJournals,getAccountingJournal,getTrialBalance,
  reconcileAccounting,reverseAccountingJournal,rebuildInventoryValuation } from '../src/platform/accounting/service.js';

const now='2026-06-01T12:00:00.000Z';
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-accounting-')),dbPath=join(dir,'platform.sqlite');
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Accounting Owner',ownerPhone:'+967700000123',now});
  const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>{try{db.close();}catch{}rmSync(dir,{recursive:true,force:true});});
  return {db,...boot};
}

test('M8 chart account creation is branch-scoped, validated and idempotent',t=>{
  const {db,userId,branchId}=setup(t);
  const created=createAccount(db,{actorUserId:userId,branchId,accountCode:'9100',accountName:'مصروف تجريبي',
    accountType:'expense',normalBalance:'debit',controlKey:'test_expense',idempotencyKey:'m8-account-create',now});
  const replay=createAccount(db,{actorUserId:userId,branchId,accountCode:'9100',accountName:'مصروف تجريبي',
    accountType:'expense',normalBalance:'debit',controlKey:'test_expense',idempotencyKey:'m8-account-create',now});
  assert.equal(replay.id,created.id);
  assert.equal(replay.replayed,true);
  assert.ok(listAccounts(db,{branchId}).some(row=>row.id===created.id));
  assert.throws(()=>createAccount(db,{actorUserId:userId,branchId,accountCode:'9101',accountName:'حساب غير صحيح',
    accountType:'expense',normalBalance:'credit',idempotencyKey:'m8-account-invalid',now}),/Normal balance/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounts WHERE control_key=? AND branch_id=?').get('test_expense',branchId).n,1);
  const updated=updateAccount(db,{actorUserId:userId,branchId,accountId:created.id,expectedVersion:1,accountName:'مصروف تشغيلي',
    reason:'توضيح اسم الحساب',idempotencyKey:'m8-account-update',now});
  assert.equal(updated.versionNo,2);
  assert.equal(listAccountVersions(db,{branchId,accountId:created.id}).length,2);
  assert.throws(()=>updateAccount(db,{actorUserId:userId,branchId,accountId:created.id,expectedVersion:1,
    accountName:'اسم قديم',reason:'نسخة قديمة',idempotencyKey:'m8-account-stale',now}),/version is stale/);
  const system=db.prepare("SELECT id FROM accounts WHERE branch_id=? AND control_key='cash_on_hand'").get(branchId);
  assert.throws(()=>updateAccount(db,{actorUserId:userId,branchId,accountId:system.id,expectedVersion:1,
    accountCode:'9999',reason:'محاولة تغيير حساب نظام',idempotencyKey:'m8-account-system',now}),/System account/);
});

test('M8 journals reverse through a linked balanced journal and trial balance reconciles',t=>{
  const {db,userId,branchId}=setup(t);
  const original=postJournalInTransaction(db,{actorUserId:userId,branchId,sourceType:'test',sourceId:'manual-entry-1',
    postingKind:'manual',postingDate:'2026-06-01',description:'اختبار قيد',now,
    lines:[
      {controlKey:'cash_on_hand',transactionCurrency:'YER',transactionAmountMinor:'1000',debitBaseMinor:'1000',creditBaseMinor:'0'},
      {controlKey:'owner_equity',transactionCurrency:'YER',transactionAmountMinor:'1000',debitBaseMinor:'0',creditBaseMinor:'1000'}
    ]});
  const reversal=reverseAccountingJournal(db,{actorUserId:userId,branchId,journalId:original.id,
    postingDate:'2026-06-01',reason:'تصحيح القيد التجريبي',idempotencyKey:'m8-journal-reverse',now});
  const replay=reverseAccountingJournal(db,{actorUserId:userId,branchId,journalId:original.id,
    postingDate:'2026-06-01',reason:'تصحيح القيد التجريبي',idempotencyKey:'m8-journal-reverse',now});
  assert.equal(replay.reversalJournalId,reversal.reversalJournalId);
  assert.equal(replay.replayed,true);
  const saved=getAccountingJournal(db,{branchId,journalId:reversal.reversalJournalId});
  assert.equal(saved.lines.length,2);
  const totals=saved.lines.reduce((acc,line)=>({debit:acc.debit+BigInt(line.debit_base_minor),credit:acc.credit+BigInt(line.credit_base_minor)}),{debit:0n,credit:0n});
  assert.equal(totals.debit,1000n);
  assert.equal(totals.credit,1000n);
  const trial=getTrialBalance(db,{branchId});
  assert.equal(trial.find(x=>x.accountName==='الصندوق النقدي').balanceBaseMinor,'0');
  assert.equal(trial.find(x=>x.accountName==='رأس المال').balanceBaseMinor,'0');
  assert.equal(listJournals(db,{branchId}).length,2);
  const reconciliation=reconcileAccounting(db,{branchId});
  assert.equal(reconciliation.reconciles,true,JSON.stringify(reconciliation));
});

test('M8 accounting periods cannot overlap and close/reopen require audited reasons',t=>{
  const {db,userId,branchId}=setup(t);
  const period=createAccountingPeriod(db,{actorUserId:userId,branchId,periodCode:'2027',startsOn:'2027-01-01',
    endsOn:'2027-12-31',idempotencyKey:'m8-period-create',now});
  assert.equal(listAccountingPeriods(db,{branchId}).some(x=>x.id===period.id),true);
  assert.throws(()=>createAccountingPeriod(db,{actorUserId:userId,branchId,periodCode:'2027-OVERLAP',
    startsOn:'2027-06-01',endsOn:'2028-01-01',idempotencyKey:'m8-period-overlap',now}),/overlap/);
  const reconciliation=reconcileAccounting(db,{branchId});
  assert.equal(reconciliation.reconciles,true,JSON.stringify(reconciliation));
  const closed=closeAccountingPeriod(db,{actorUserId:userId,branchId,periodId:period.id,reason:'إقفال تجريبي',
    idempotencyKey:'m8-period-close',now});
  assert.equal(closed.status,'closed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE branch_id=? AND action=?').get(branchId,'accounting.period.closed').n,1);
  const reopened=reopenAccountingPeriod(db,{actorUserId:userId,branchId,periodId:period.id,reason:'فتح للمراجعة',
    idempotencyKey:'m8-period-reopen',now});
  assert.equal(reopened.status,'open');
  assert.equal(db.prepare('SELECT reopen_reason FROM accounting_periods WHERE id=?').get(period.id).reopen_reason,'فتح للمراجعة');
});

test('M8 valuation rebuild is owner-only, audited and defaults to a dry run',t=>{
  const {db,userId,branchId}=setup(t);
  const result=rebuildInventoryValuation(db,{actorUserId:userId,branchId,dryRun:true,reason:'فحص إسقاط التكلفة',
    idempotencyKey:'m8-wac-rebuild-dry-run',now});
  assert.equal(result.dryRun,true);
  assert.equal(result.changed,0);
  assert.equal(result.productCount,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE branch_id=? AND action=?').get(branchId,'inventory.valuation.rebuild.dry_run').n,1);
  const manager=db.prepare("SELECT id FROM roles WHERE code='branch_manager'").get();
  const rebuildPermission=db.prepare("SELECT id FROM permissions WHERE code='inventory.valuation.rebuild'").get();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM role_permissions WHERE role_id=? AND permission_id=?').get(manager.id,rebuildPermission.id).n,0);
});
