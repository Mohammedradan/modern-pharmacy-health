import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Books from '../src/books/Books';
import { ChangePeriod, periodCommand } from '../src/books/Dialogs';
import { accounting, csv, currencyLabel, formatter, localizeJournalDescription, tabs, type Context, type Period } from '../src/books/model';
import { operational } from '../src/books/reports';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const ctx: Context = {
  mode: 'accounting',
  branch: 'A',
  name: 'الفرع',
  permissions: ['accounting.period.read'],
};
const base = { code: 'YER', scale: 2 };
const meta = { base, branchId: 'A' };
const range = { from: '2026-01-01', to: '2026-01-31' };
const period: Period = {
  id: 'test',
  status: 'open',
  period_code: 'JAN',
  starts_on: range.from,
  ends_on: range.to,
  updated_at: 'reviewed',
  close_reason: null,
  reopen_reason: null,
};
it('formats negative subunits, scale zero and large values without Number', () => {
  expect(formatter(base)('-1')).toBe('-0.01');
  expect(formatter({ ...base, scale: 0 })('991')).toBe('991');
  expect(formatter(base)('9007199254740993')).toBe('90,071,992,547,409.93');
});
it('requires both chart and journal grants for the ledger; reports do not grant books', () => {
  expect(tabs({ ...ctx, permissions: ['reports.read'] })).toEqual([]);
  expect(tabs({ ...ctx, permissions: ['accounting.journal.read'] })).toEqual(['journals']);
  expect(
    tabs({ ...ctx, permissions: ['accounting.journal.read', 'accounting.account.read'] }),
  ).toContain('ledger');
});
it('sums trial lines exactly and submits the displayed range', async () => {
  const line = {
    id: '1',
    accountCode: '1000',
    accountName: 'الصندوق',
    debitBaseMinor: '9007199254740993',
    creditBaseMinor: '0',
    balanceBaseMinor: '9007199254740993',
  };
  request.mockResolvedValueOnce({
    ...meta,
    trialBalance: [
      line,
      {
        ...line,
        id: '2',
        debitBaseMinor: '0',
        creditBaseMinor: '9007199254740994',
        balanceBaseMinor: '-9007199254740994',
      },
    ],
  });
  const sheet = await accounting('A', 'trial-balance', range, 1, '');
  expect(sheet.stats[2][1]).toBe('-0.01');
  expect(request.mock.calls[0][0]).toContain('fromDate=2026-01-01&toDate=2026-01-31');
});
it('renders a visually marked warning when a debit-nature bank has a credit balance', async () => {
  request.mockResolvedValueOnce({
    ...meta,
    trialBalance: [{
      id: 'bank', accountCode: '1010', accountName: 'البنك والتحويلات', normalBalance: 'debit',
      debitBaseMinor: '0', creditBaseMinor: '55000000', balanceBaseMinor: '-55000000',
    }],
  });
  render(<Books {...ctx} permissions={['accounting.reconcile']} />);
  expect(await screen.findByText('تنبيهات الأرصدة الشاذة')).toBeTruthy();
  expect(screen.getByText('رصيد دائن عكس طبيعة الحساب')).toBeTruthy();
  expect(screen.getByText(/قد يشير إلى دفعة غير ممولة أو قيد افتتاحي ناقص/)).toBeTruthy();
  const account = screen.getAllByText('1010 · البنك والتحويلات')
    .find((node) => node.closest('tr')?.classList.contains('books-row-alert'));
  expect(account).toBeTruthy();
});
it('rejects branch, account, or reporting period mismatches', async () => {
  request
    .mockResolvedValueOnce({ ...meta, branchId: 'B', periods: [] })
    .mockResolvedValueOnce({ ...meta, ledger: { accountId: 'other', rows: [] } })
    .mockResolvedValueOnce({
      report: { ...meta, tab: 'sales', range: { ...range, from: '2026-01-02' } },
    });
  await expect(accounting('A', 'periods', range, 1, '')).rejects.toThrow();
  await expect(accounting('A', 'ledger', range, 1, 'one')).rejects.toThrow();
  await expect(operational('A', 'sales', range)).rejects.toThrow();
});
it('shows only the requested read-only periods, with no manage controls', async () => {
  request.mockResolvedValue({ ...meta, periods: [period] });
  render(<Books {...ctx} />);
  await screen.findByText('JAN');
  expect(screen.queryByText('إنشاء فترة')).toBeNull();
  expect(screen.queryByText('إقفال')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
it('discards an earlier tab response and exports only the active report snapshot', async () => {
  let finish!: (v: unknown) => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    )
    .mockResolvedValueOnce({
      report: {
        ...meta,
        tab: 'inventory',
        range,
        thresholds: { lowStockThreshold: 2, expiryAlertDays: 7 },
        expired: { batchCount: 0, quantity: '0' },
        lowStock: [],
        nearExpiry: [],
      },
    });
  const user = userEvent.setup();
  render(<Books {...ctx} mode="reports" permissions={['reports.read']} />);
  await user.click(screen.getByText('المخزون'));
  await screen.findByText('المخزون المنخفض');
  finish({});
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(request.mock.calls[1][0]).not.toContain('from=');
  const data = csv(
    {
      currency: 'YER',
      stats: [],
      blocks: [{ title: 'فحص', headers: ['الاسم'], rows: [{ cells: ['=1+2'] }] }],
    },
    'الفرع',
  );
  expect(data.startsWith('\uFEFF')).toBe(true);
  expect(data).toContain(`"'=1+2"`);
});
it('guards empty reasons, impossible period dates and stale revisions', () => {
  expect(() => periodCommand(period, '', '', '', ' ')).toThrow();
  expect(() => periodCommand(null, 'T', '2026-02-30', '2026-03-01', '')).toThrow();
  expect(() => periodCommand(null, 'T', range.to, range.from, '')).toThrow();
  expect(periodCommand({ ...period, status: 'closed' }, '', '', '', 'تصحيح')).toMatchObject({
    path: '/accounting/periods/test/reopen',
    body: { expectedUpdatedAt: 'reviewed' },
  });
});
it('period close requires review; an unconfirmed response preserves the key for manual retry', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const done = vi.fn(),
    user = userEvent.setup();
  request
    .mockResolvedValueOnce({ result: { periodId: 'different', status: 'closed' } })
    .mockResolvedValueOnce({ result: { periodId: 'test', status: 'closed' } });
  render(<ChangePeriod period={period} name={ctx.name} branch="A" close={() => {}} done={done} />);
  await user.type(screen.getByLabelText('سبب العملية'), 'مراجعة');
  await user.click(screen.getByText('مراجعة العملية'));
  expect(request).not.toHaveBeenCalled();
  await user.click(screen.getByText('تأكيد إقفال الفترة'));
  await screen.findByRole('alert');
  expect(done).not.toHaveBeenCalled();
  await user.click(screen.getByText('تأكيد إقفال الفترة'));
  expect(done).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
  expect(request.mock.calls[0][1].body).toEqual({
    expectedBranchId: 'A',
    reason: 'مراجعة',
    expectedUpdatedAt: 'reviewed',
  });
});

it('renders a distribution chart beside the order-status table using the real report counts', async () => {
  const reportRange = {
    from: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
  };
  request.mockResolvedValueOnce({
    report: {
      ...meta,
      tab: 'sales',
      range: reportRange,
      orders: { count: 7, valueMinor: '7000', byStatus: { submitted: 4, delivered: 3 } },
      postedCount: 3,
      postedTotalMinor: '8000',
      sales: [{ status: 'posted', count: 3, totalMinor: '8000', discountMinor: '0', taxMinor: '0' }],
    },
  });
  render(<Books {...ctx} mode="reports" permissions={['reports.read']} />);
  const chart = await screen.findByRole('img', { name: 'توزيع الطلبات حسب الحالة' });
  expect(chart.textContent).toContain('جديد');
  expect(chart.textContent).toContain('تم التسليم');
  expect(chart.textContent).toContain('4');
  expect(chart.textContent).toContain('3');
  expect(chart.querySelectorAll('.books-report-bar-track > span')).toHaveLength(2);
});

it('localizes server journal descriptions and displays Yemeni currency as ر.ي', () => {
  expect(localizeJournalDescription('Cash POS sale at pharmacy counter')).toBe('بيع نقدي من نقطة البيع');
  expect(localizeJournalDescription('Supplier payment settlement')).toBe('تسوية دفعة مورد');
  expect(localizeJournalDescription('Reversal: تصحيح قيد')).toBe('عكس قيد: تصحيح قيد');
  expect(localizeJournalDescription('وصف عربي جاهز')).toBe('وصف عربي جاهز');
  expect(currencyLabel('YER')).toBe('ر.ي');
  expect(currencyLabel('USD')).toBe('USD');
});
