import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Books from '../src/books/Books';
import { AssetStructureChart, CashFlowChart, FinancialKpis, SupplierObligationsChart, bucketCashFlow } from '../src/books/FinancialCharts';
import { formatter, type FinancialSummary } from '../src/books/model';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));

const fmt = formatter({ code: 'YER', scale: 2 });

const summary: FinancialSummary = {
  fromDate: '2026-06-01',
  toDate: '2026-06-02',
  totalAssetsMinor: '138000',
  totalLiabilitiesMinor: '70000',
  cashAvailableMinor: '68000',
  cashOnHandMinor: '38000',
  bankClearingMinor: '30000',
  netFinancialPositionMinor: '68000',
  assetStructure: [
    { accountId: 'inv', code: '1200', name: 'المخزون', accountType: 'asset', balanceMinor: '70000' },
    { accountId: 'cash', code: '1000', name: 'الصندوق النقدي', accountType: 'asset', balanceMinor: '38000' },
  ],
  supplierObligations: [
    { supplierId: 's1', code: 'SUP-1', name: 'مورد الفرع', balanceMinor: '25000' },
  ],
  supplierObligationsTotalMinor: '25000',
  cashFlow: {
    inflowMinor: '30000',
    outflowMinor: '12000',
    netMinor: '18000',
    series: [
      { day: '2026-06-01', inflowMinor: '30000', outflowMinor: '0' },
      { day: '2026-06-02', inflowMinor: '0', outflowMinor: '12000' },
    ],
  },
};

afterEach(() => {
  cleanup();
  request.mockReset();
});

it('renders the four financial summary cards with exact formatted amounts', () => {
  render(<FinancialKpis summary={summary} fmt={fmt} />);
  expect(screen.getByText('إجمالي الأصول')).toBeTruthy();
  expect(screen.getByText('1,380.00')).toBeTruthy();
  expect(screen.getByText('إجمالي الخصوم')).toBeTruthy();
  expect(screen.getByText('700.00')).toBeTruthy();
  expect(screen.getByText(/النقدية المتاحة/)).toBeTruthy();
  expect(screen.getAllByText('680.00')).toHaveLength(2); // available cash + net position coincide here
  expect(screen.getByText(/الصندوق 380\.00/)).toBeTruthy();
  expect(screen.getByText('صافي الموقف المالي')).toBeTruthy();
});

it('renders asset structure, supplier obligations and cash flow charts', () => {
  const { container } = render(
    <>
      <AssetStructureChart summary={summary} fmt={fmt} />
      <SupplierObligationsChart summary={summary} fmt={fmt} />
      <CashFlowChart summary={summary} fmt={fmt} />
    </>,
  );
  expect(screen.getByText(/1200 · المخزون/)).toBeTruthy();
  expect(screen.getByText(/SUP-1 · مورد الفرع/)).toBeTruthy();
  expect(container.textContent).toContain('إجمالي المستحق للموردين');
  expect(container.textContent).toContain('250.00');
  expect(container.textContent).toContain('الداخل');
  expect(container.textContent).toContain('300.00');
  expect(container.querySelectorAll('.books-fin-flow rect')).toHaveLength(4);
  expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
});

it('shows explicit empty states across the financial charts', () => {
  const blank: FinancialSummary = {
    ...summary,
    totalAssetsMinor: '0',
    assetStructure: [],
    supplierObligations: [],
    supplierObligationsTotalMinor: '0',
    cashFlow: { inflowMinor: '0', outflowMinor: '0', netMinor: '0', series: [] },
  };
  render(
    <>
      <AssetStructureChart summary={blank} fmt={fmt} />
      <SupplierObligationsChart summary={blank} fmt={fmt} />
      <CashFlowChart summary={blank} fmt={fmt} />
    </>,
  );
  expect(screen.getByText('لا توجد أرصدة أصول مسجّلة حتى نهاية الفترة.')).toBeTruthy();
  expect(screen.getByText('لا توجد التزامات موردين مفتوحة حتى نهاية الفترة.')).toBeTruthy();
  expect(screen.getByText('لا توجد حركة نقدية داخل الصندوق أو البنك في الفترة المختارة.')).toBeTruthy();
});

it('buckets a long cash flow series without losing a minor unit', () => {
  const series = Array.from({ length: 45 }, (_, i) => ({
    day: `2026-01-${String(i + 1).padStart(2, '0')}`,
    inflowMinor: '100',
    outflowMinor: '40',
  }));
  const buckets = bucketCashFlow(series);
  expect(buckets.length).toBeLessThanOrEqual(30);
  expect(buckets[0]?.label).toBe('2026-01-01');
  const inflow = buckets.reduce((sum, b) => sum + BigInt(b.inflowMinor), 0n);
  const outflow = buckets.reduce((sum, b) => sum + BigInt(b.outflowMinor), 0n);
  expect(inflow.toString()).toBe('4500');
  expect(outflow.toString()).toBe('1800');
});

it('drills from a trial-balance account into its ledger keeping the selected period', async () => {
  const meta = { base: { code: 'YER', scale: 2 }, branchId: 'A' };
  request.mockImplementation((path: string) => {
    if (path.includes('/accounts')) {
      return Promise.resolve({
        ...meta,
        accounts: [{
          id: 'cash-1', account_code: '1000', account_name: 'الصندوق النقدي',
          account_type: 'asset', normal_balance: 'debit', is_active: 1, is_system: 1, version_no: 1,
        }],
      });
    }
    if (path.includes('ledger')) {
      return Promise.resolve({
        ...meta,
        ledger: {
          accountId: 'cash-1',
          openingBalanceMinor: '50000',
          totalDebitMinor: '0',
          totalCreditMinor: '12000',
          closingBalanceMinor: '38000',
          rows: [{
            id: 'j1', journal_number: 'JV-1', posting_date: '2026-06-02',
            description: 'صرف تشغيلي', debit: '0', credit: '12000', balance: '38000',
          }],
        },
      });
    }
    return Promise.resolve({
      ...meta,
      trialBalance: [{
        id: 'cash-1', accountCode: '1000', accountName: 'الصندوق النقدي', accountType: 'asset',
        normalBalance: 'debit', debitBaseMinor: '0', creditBaseMinor: '12000', balanceBaseMinor: '-12000',
      }],
      financialSummary: summary,
    });
  });
  const user = userEvent.setup();
  render(
    <Books
      mode="accounting"
      branch="A"
      name="الفرع"
      permissions={['accounting.reconcile', 'accounting.journal.read', 'accounting.account.read']}
    />,
  );
  expect(await screen.findByText('إجمالي الأصول')).toBeTruthy();
  expect(screen.getByText('هيكل الأصول')).toBeTruthy();
  expect(screen.getByText('التزامات الموردين')).toBeTruthy();
  expect(screen.getByText(/التدفق النقدي/)).toBeTruthy();

  const trialPath = String(request.mock.calls[0][0]);
  const drill = await screen.findByRole('button', { name: /كشف حساب/ });
  expect(drill.getAttribute('aria-label')).toContain('1000');
  await user.click(drill);

  await screen.findByText(/كشف حركة الحساب/);
  await waitFor(() => expect(screen.getByText('حركات الحساب المرحلة')).toBeTruthy());
  const ledgerCall = request.mock.calls.map((c) => String(c[0])).find((p) => p.includes('ledger'));
  expect(ledgerCall).toContain('accountId=cash-1');
  const from = new URLSearchParams(trialPath.split('?')[1] ?? '').get('fromDate');
  const to = new URLSearchParams(trialPath.split('?')[1] ?? '').get('toDate');
  expect(ledgerCall).toContain(`fromDate=${from}`);
  expect(ledgerCall).toContain(`toDate=${to}`);

  await user.click(screen.getByRole('button', { name: 'عودة إلى ميزان المراجعة' }));
  expect(await screen.findByText('إجمالي الأصول')).toBeTruthy();
});
