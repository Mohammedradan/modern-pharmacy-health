import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { postJournalInTransaction } from '../src/platform/accounting/journal.js';
import { createAccountingHttpHandlers } from '../src/platform/accounting/http-accounting.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-fin-'));
  const dbPath = join(dir, 'financial.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000401', now });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId: boot.userId, now });
  const handler = createAccountingHttpHandlers(db, { allowedOrigins: [origin], clock: () => new Date(now) });
  const headers = { origin, cookie: `__Host-pharmacy_session=${session.token}`, 'x-csrf-token': session.csrfToken };
  const journal = (sourceId, postingDate, debitKey, creditKey, amount) => postJournalInTransaction(db, {
    actorUserId: boot.userId, branchId: boot.branchId, sourceType: 'test', sourceId,
    postingKind: 'manual', postingDate, description: 'قيد اختباري', now,
    lines: [
      { controlKey: debitKey, transactionCurrency: 'YER', transactionAmountMinor: amount, debitBaseMinor: amount, creditBaseMinor: '0' },
      { controlKey: creditKey, transactionCurrency: 'YER', transactionAmountMinor: amount, debitBaseMinor: '0', creditBaseMinor: amount },
    ],
  });
  // Opening cash before the window, then June movements for bank + inventory.
  journal('fin-open', '2026-05-30', 'cash_on_hand', 'owner_equity', '500');
  journal('fin-sale', '2026-06-01', 'bank_clearing', 'sales_revenue', '300');
  journal('fin-stock', '2026-06-01', 'inventory', 'grni', '700');
  journal('fin-spend', '2026-06-02', 'cost_of_goods_sold', 'cash_on_hand', '120');
  return { db, ...boot, handler, headers };
}

test('financial summary aggregates cumulative assets, liabilities, cash and flow', async (t) => {
  const f = setup(t);
  const res = await f.handler({
    method: 'GET', path: '/api/v1/accounting/financial-summary',
    query: { workspace: '1', fromDate: '2026-06-01', toDate: '2026-06-02' }, headers: f.headers,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const s = res.body.financialSummary;
  assert.equal(s.fromDate, '2026-06-01');
  assert.equal(s.toDate, '2026-06-02');
  // Cumulative to 2026-06-02: cash 500-120=380, bank 300, inventory 700.
  assert.equal(s.totalAssetsMinor, '1380');
  assert.equal(s.totalLiabilitiesMinor, '700'); // GRNI credit balance
  assert.equal(s.cashOnHandMinor, '380');
  assert.equal(s.bankClearingMinor, '300');
  assert.equal(s.cashAvailableMinor, '680');
  assert.equal(s.netFinancialPositionMinor, '680'); // 1380 - 700
  assert.ok(s.assetStructure.some((row) => row.code === '1000' && row.balanceMinor === '380'));
  assert.ok(s.assetStructure.some((row) => row.code === '1200' && row.balanceMinor === '700'));
  assert.deepEqual(s.supplierObligations, []);
  assert.equal(s.supplierObligationsTotalMinor, '0');
  // Cash flow inside the window only: bank inflow 300 on 06-01, cash outflow 120 on 06-02.
  assert.equal(s.cashFlow.inflowMinor, '300');
  assert.equal(s.cashFlow.outflowMinor, '120');
  assert.equal(s.cashFlow.netMinor, '180');
  assert.deepEqual(s.cashFlow.series, [
    { day: '2026-06-01', inflowMinor: '300', outflowMinor: '0' },
    { day: '2026-06-02', inflowMinor: '0', outflowMinor: '120' },
  ]);

  const denied = await f.handler({ method: 'GET', path: '/api/v1/accounting/financial-summary', headers: {} });
  assert.equal(denied.status, 401);
});

test('trial balance embeds the same financial summary and ledger keeps its period', async (t) => {
  const f = setup(t);
  const res = await f.handler({
    method: 'GET', path: '/api/v1/accounting/trial-balance',
    query: { workspace: '1', fromDate: '2026-06-01', toDate: '2026-06-02' }, headers: f.headers,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body)?.slice(0, 300));
  assert.equal(res.body.financialSummary.totalAssetsMinor, '1380');
  assert.equal(res.body.financialSummary.cashAvailableMinor, '680');
  const cash = res.body.trialBalance.find((row) => row.accountCode === '1000');
  // The trial balance is period movement (June credits on cash = 120 out);
  // the cumulative position lives in financialSummary above.
  assert.equal(cash.balanceBaseMinor, '-120');

  // Drill-down basis: the ledger for the cash account over the same window
  // opens with the May balance and lists only the in-window posting.
  const ledgerRes = await f.handler({
    method: 'GET', path: '/api/v1/accounting/ledger',
    query: { workspace: '1', fromDate: '2026-06-01', toDate: '2026-06-02', accountId: cash.id }, headers: f.headers,
  });
  assert.equal(ledgerRes.status, 200, JSON.stringify(ledgerRes.body));
  assert.equal(ledgerRes.body.ledger.openingBalanceMinor, '500');
  assert.equal(ledgerRes.body.ledger.rows.length, 1);
  assert.equal(ledgerRes.body.ledger.rows[0].balance, '380');
});
