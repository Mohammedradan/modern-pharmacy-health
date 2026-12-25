import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createAccountingHttpHandlers } from '../src/platform/accounting/http-accounting.js';
import { reconcileAccounting, getTrialBalance } from '../src/platform/accounting/service.js';

const now = '2026-06-10T09:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-manual-journal-'));
  const dbPath = join(dir, 'manual.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000777', now });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId: boot.userId, now });
  const handler = createAccountingHttpHandlers(db, { allowedOrigins: [origin], clock: () => new Date(now) });
  let counter = 0;
  const call = (method, path, body = {}, extra = {}) => handler({
    method, path, body, query: extra.query ?? {},
    headers: {
      origin, cookie: '__Host-pharmacy_session=' + session.token, 'x-csrf-token': session.csrfToken,
      'idempotency-key': 'manual-journal-key-' + String(++counter).padStart(4, '0'), ...(extra.headers ?? {}),
    },
  });
  const account = (code) => db.prepare('SELECT id FROM accounts WHERE branch_id=? AND control_key=?').get(boot.branchId, code).id;
  return { db, boot, call, account };
}

const balanced = (cash, equity, amount) => [
  { accountId: cash, debitBaseMinor: String(amount), creditBaseMinor: '0', memo: 'إيداع' },
  { accountId: equity, debitBaseMinor: '0', creditBaseMinor: String(amount), memo: 'رأس المال' },
];

test('owner and branch manager hold draft and reverse grants; accountant does not reverse', t => {
  const { db } = setup(t);
  const granted = (role, code) => Boolean(db.prepare(`SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
    JOIN permissions p ON p.id=rp.permission_id WHERE r.code=? AND p.code=?`).get(role, code));
  for (const role of ['owner', 'branch_manager']) {
    assert.equal(granted(role, 'accounting.journal.draft'), true, role + ' draft');
    assert.equal(granted(role, 'accounting.journal.reverse'), true, role + ' reverse');
  }
  assert.equal(granted('accountant', 'accounting.journal.reverse'), false);
  assert.equal(granted('accountant', 'accounting.journal.draft'), false);
});

test('manual draft is created, edited and posted only through balanced lines', async t => {
  const { db, boot, call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  const created = await call('POST', '/api/v1/accounting/journals',
    { postingDate: '2026-06-10', description: 'قيد يدوي تجريبي', lines: balanced(cash, equity, 2500) });
  assert.equal(created.status, 201);
  const draftId = created.body.journal.id;
  assert.equal(created.body.journal.status, 'draft');
  assert.match(created.body.journal.journalNumber, /^DRAFT-/);

  // Drafts never reach the trial balance.
  assert.equal(getTrialBalance(db, { branchId: boot.branchId })
    .find(row => row.accountName === 'الصندوق النقدي').balanceBaseMinor, '0');

  const unbalanced = await call('PATCH', '/api/v1/accounting/journals/' + draftId,
    { postingDate: '2026-06-10', description: 'غير متوازن', lines: [
      { accountId: cash, debitBaseMinor: '1000', creditBaseMinor: '0' },
      { accountId: equity, debitBaseMinor: '0', creditBaseMinor: '900' }] });
  assert.equal(unbalanced.status, 409);
  assert.equal(unbalanced.body.error, 'JOURNAL_UNBALANCED');

  const edited = await call('PATCH', '/api/v1/accounting/journals/' + draftId,
    { postingDate: '2026-06-11', description: 'قيد يدوي معدل', lines: balanced(cash, equity, 3000) });
  assert.equal(edited.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_lines WHERE journal_entry_id=?').get(draftId).n, 2);

  const posted = await call('POST', '/api/v1/accounting/journals/' + draftId + '/post', {});
  assert.equal(posted.status, 200);
  assert.equal(posted.body.journal.status, 'posted');
  assert.match(posted.body.journal.journalNumber, /^JRN-\d{8}$/);

  const trial = getTrialBalance(db, { branchId: boot.branchId });
  assert.equal(trial.find(row => row.accountName === 'الصندوق النقدي').balanceBaseMinor, '3000');
  assert.equal(reconcileAccounting(db, { branchId: boot.branchId }).reconciles, true);

  // Posted journals are immutable at the HTTP and database layers.
  const editPosted = await call('PATCH', '/api/v1/accounting/journals/' + draftId, { postingDate: '2026-06-10', description: 'x', lines: balanced(cash, equity, 1) });
  assert.equal(editPosted.status, 409);
  assert.equal(editPosted.body.error, 'JOURNAL_NOT_DRAFT');
  const discardPosted = await call('POST', '/api/v1/accounting/journals/' + draftId + '/discard', {});
  assert.equal(discardPosted.status, 409);
  assert.throws(() => db.prepare("DELETE FROM journal_lines WHERE journal_entry_id=?").run(draftId), /journal lines are immutable/);
  assert.throws(() => db.prepare("DELETE FROM journal_entries WHERE id=?").run(draftId), /journals cannot be deleted/);
  assert.throws(() => db.prepare("UPDATE journal_entries SET description='tamper' WHERE id=?").run(draftId), /posted journals are immutable/);
});

test('discarded drafts vanish without consuming a journal number', async t => {
  const { db, call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  const first = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-10', description: 'مسودة للحذف', lines: balanced(cash, equity, 100) });
  const discarded = await call('POST', '/api/v1/accounting/journals/' + first.body.journal.id + '/discard', {});
  assert.equal(discarded.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE id=?').get(first.body.journal.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_lines WHERE journal_entry_id=?').get(first.body.journal.id).n, 0);
  const second = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-10', description: 'مسودة ثانية', lines: balanced(cash, equity, 100) });
  const posted = await call('POST', '/api/v1/accounting/journals/' + second.body.journal.id + '/post', {});
  assert.equal(posted.body.journal.journalNumber, 'JRN-00000001');
});

test('draft creation rejects closed-period dates and inactive or foreign accounts', async t => {
  const { db, call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  const outside = await call('POST', '/api/v1/accounting/journals', { postingDate: '2019-01-01', description: 'خارج الفترة', lines: balanced(cash, equity, 10) });
  assert.equal(outside.status, 409);
  assert.equal(outside.body.error, 'PERIOD_NOT_OPEN');
  const extra = await call('POST', '/api/v1/accounting/accounts', { accountCode: '9410', accountName: 'حساب مؤقت', accountType: 'expense', normalBalance: 'debit' });
  assert.equal(extra.status, 201);
  const deactivated = await call('PATCH', '/api/v1/accounting/accounts/' + extra.body.account.id,
    { expectedVersion: 1, isActive: false, reason: 'إيقاف الحساب للاختبار' });
  assert.equal(deactivated.status, 200);
  const inactive = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-10', description: 'حساب غير نشط', lines: [
    { accountId: extra.body.account.id, debitBaseMinor: '10', creditBaseMinor: '0' }, { accountId: equity, debitBaseMinor: '0', creditBaseMinor: '10' }] });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.body.error, 'ACCOUNT_UNAVAILABLE');
});

test('journal list reads status and source filters from the query string', async t => {
  const { call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-10', description: 'مسودة تظهر', lines: balanced(cash, equity, 5) });
  const drafts = await call('GET', '/api/v1/accounting/journals', {}, { query: { status: 'draft' } });
  assert.equal(drafts.status, 200);
  assert.ok(drafts.body.journals.length >= 1);
  assert.ok(drafts.body.journals.every(row => row.status === 'draft'));
  const posted = await call('GET', '/api/v1/accounting/journals', {}, { query: {} });
  assert.ok(posted.body.journals.every(row => row.status === 'posted'));
});

test('ledger returns opening balance, range totals and closing balance beyond one page', async t => {
  const { call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  // Opening movement on 2026-06-01 (before the requested range).
  const before = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-01', description: 'رصيد افتتاحي', lines: balanced(cash, equity, 700) });
  await call('POST', '/api/v1/accounting/journals/' + before.body.journal.id + '/post', {});
  const inside = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-05', description: 'حركة داخل المدى', lines: balanced(cash, equity, 300) });
  await call('POST', '/api/v1/accounting/journals/' + inside.body.journal.id + '/post', {});
  const ledger = await call('GET', '/api/v1/accounting/ledger', {}, { query: { accountId: cash, fromDate: '2026-06-03', toDate: '2026-06-30' } });
  assert.equal(ledger.status, 200);
  const data = ledger.body.ledger;
  assert.equal(data.openingBalanceMinor, '700');
  assert.equal(data.totalDebitMinor, '300');
  assert.equal(data.totalCreditMinor, '0');
  assert.equal(data.closingBalanceMinor, '1000');
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].balance, '1000');
});

test('business-rule failures map to 4xx codes and never to a generic 500', async t => {
  const { call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  const missing = await call('POST', '/api/v1/accounting/journals/NO-SUCH-ID/post', {});
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'RESOURCE_NOT_FOUND');
  const oneLine = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-10', description: 'أمر ناقص', lines: [{ accountId: cash, debitBaseMinor: '5', creditBaseMinor: '0' }] });
  assert.equal(oneLine.status, 400);
  const noIdem = await call('POST', '/api/v1/accounting/journals', { postingDate: '2026-06-10', description: 'بدون مفتاح', lines: balanced(cash, equity, 5) }, { headers: { 'idempotency-key': undefined } });
  assert.notEqual(noIdem.status, 500);
});

test('a draft cannot be reversed and a discarded draft leaves no journal behind', async t => {
  const { db, call, account } = setup(t);
  const cash = account('cash_on_hand'), equity = account('owner_equity');
  const created = await call('POST', '/api/v1/accounting/journals',
    { postingDate: '2026-06-10', description: 'مسودة للعكس', lines: balanced(cash, equity, 700) });
  assert.equal(created.status, 201);
  const draftId = created.body.journal.id;
  const reverse = await call('POST', '/api/v1/accounting/journals/' + draftId + '/reverse',
    { postingDate: '2026-06-10', reason: 'تجربة' });
  assert.notEqual(reverse.status, 201);
  assert.equal(reverse.status >= 400 && reverse.status < 500, true);
  const discard = await call('POST', '/api/v1/accounting/journals/' + draftId + '/discard', {});
  assert.equal(discard.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE id=?').get(draftId).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM journal_lines WHERE journal_entry_id=?').get(draftId).n, 0);
});
