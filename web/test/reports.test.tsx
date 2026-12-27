import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReportsScreen } from '../src/reports/ReportsScreen';
import {
  filterProblem, isoDay, reportQuery, shiftDay, type ReportFilters,
} from '../src/reports/reports-model';
import { csvCell, csvMatrix, reportFileName, toCsv } from '../src/reports/reports-csv';
import { buildSheet } from '../src/reports/reports-model';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));

beforeEach(() => {
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:reports');
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  request.mockReset();
});

const today = isoDay();
const from = shiftDay(today, -29);
const base = { code: 'YER', scale: 2 };
const options = {
  employees: [{ id: 'u-1', name: 'صيدلي أول' }],
  suppliers: [{ id: 's-1', code: 'SUP-1', name: 'مورد الأدوية' }],
  categories: [{ id: 'c-1', code: 'CAT-1', name: 'مضادات حيوية' }],
  paymentMethods: [{ id: 'p-1', code: 'CASH-A', name: 'صندوق الفرع' }],
  orderStatuses: ['submitted', 'delivered'],
};

function salesReport() {
  return {
    report: {
      tab: 'sales',
      branchId: 'A',
      range: { from, to: today },
      base,
      pharmacyName: 'صيدلية النور',
      options,
      filters: { employeeId: null, supplierId: null, categoryId: null, paymentMethodId: null, orderStatus: null },
      orders: { count: 7, valueMinor: '700000', byStatus: { submitted: 4, delivered: 3 } },
      postedCount: 3,
      postedTotalMinor: '800000',
      sales: [
        { status: 'posted', count: 3, totalMinor: '800000', discountMinor: '50000', taxMinor: '0' },
      ],
      revenue: {
        grossMinor: '850000', discountMinor: '50000', taxMinor: '0', netMinor: '800000',
        cancelledCount: 1, cancelledMinor: '20000', discountRatePermille: 59,
      },
      returns: { returnInCount: 2, returnInQuantity: 5, returnOutCount: 0, returnOutQuantity: 0 },
      collections: {
        count: 3, totalMinor: '800000',
        byMethod: [{ methodId: 'p-1', code: 'CASH-A', name: 'صندوق الفرع', count: 3, totalMinor: '800000' }],
      },
    },
  };
}

function inventoryReport() {
  return {
    report: {
      tab: 'inventory',
      branchId: 'A',
      range: { from, to: today },
      base,
      pharmacyName: 'صيدلية النور',
      options,
      filters: {},
      thresholds: { lowStockThreshold: 10, expiryAlertDays: 90 },
      expired: { batchCount: 1, quantity: 3 },
      lowStock: [{ sku: 'SKU-1', name: 'صنف منخفض', unit: 'قرص', quantity: 2 }],
      nearExpiry: [
        { sku: 'SKU-2', name: 'صنف قريب', unit: 'قرص', quantity: 40, batchNumber: 'LOT-30', expiryDate: shiftDay(today, 20) },
      ],
      expiry: {
        today,
        buckets: [
          { days: 30, batchCount: 1, quantity: 40 },
          { days: 60, batchCount: 0, quantity: 0 },
          { days: 90, batchCount: 1, quantity: 9 },
        ],
        expired: { batchCount: 1, quantity: 3 },
        blocked: { batchCount: 1, quantity: 6 },
      },
      writeOff: { movementCount: 2, quantity: 11 },
    },
  };
}

function routeByTab() {
  request.mockImplementation((path: string) => Promise.resolve(
    String(path).includes('tab=inventory') ? inventoryReport() : salesReport(),
  ));
}

function renderScreen(permissions = ['reports.read'], branches = [{ id: 'A', name: 'الفرع الرئيسي' }]) {
  return render(
    <ReportsScreen branch="A" name="الفرع الرئيسي" permissions={permissions} branches={branches} />,
  );
}

it('builds the read query with the branch precondition and only the set filters', () => {
  const filters: ReportFilters = {
    from, to: today, branchId: 'B',
    employeeId: 'u-1', supplierId: '', categoryId: 'c-1', paymentMethodId: '', orderStatus: 'delivered',
  };
  const query = new URLSearchParams(reportQuery(filters, 'sales'));
  expect(query.get('tab')).toBe('sales');
  expect(query.get('branchId')).toBe('B');
  expect(query.get('expectedBranchId')).toBe('B');
  expect(query.get('workspace')).toBe('1');
  expect(query.get('employeeId')).toBe('u-1');
  expect(query.get('orderStatus')).toBe('delivered');
  expect(query.get('supplierId')).toBeNull();
  expect(query.get('paymentMethodId')).toBeNull();
});

it('validates the custom range before any request leaves the browser', () => {
  const filters: ReportFilters = {
    from: today, to: shiftDay(today, -3), branchId: 'A',
    employeeId: '', supplierId: '', categoryId: '', paymentMethodId: '', orderStatus: '',
  };
  expect(filterProblem(filters, today)).toContain('تاريخ البداية');
  expect(filterProblem({ ...filters, from, to: shiftDay(today, 1) }, today)).toContain('مستقبلي');
  expect(filterProblem({ ...filters, from, to: today }, today)).toBe('');
});

it('renders the sales sheet with Arabic status labels and LTR-isolated amounts', async () => {
  request.mockResolvedValue(salesReport());
  const { container } = renderScreen();
  expect(await screen.findByText('توزيع الطلبات حسب الحالة')).toBeTruthy();
  expect(screen.getAllByText('تم التسليم').length).toBeGreaterThan(0);
  expect(screen.getByText('صافي المبيعات المرحّلة')).toBeTruthy();
  expect(screen.getByText('التحصيل حسب طريقة الدفع')).toBeTruthy();
  const amounts = [...container.querySelectorAll('bdi[dir="ltr"]')];
  expect(amounts.length).toBeGreaterThan(0);
  expect(amounts.some((node) => node.textContent?.includes('8,000.00'))).toBe(true);
  // The print header exists in the DOM but is hidden by CSS on screen.
  expect(screen.getByText('صيدلية النور')).toBeTruthy();
  expect(container.querySelector('.reports-print-head')).not.toBeNull();
});

it('shows a validation notice and sends nothing while the range is invalid', async () => {
  request.mockResolvedValue(salesReport());
  const user = userEvent.setup();
  renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');
  // One report read plus the parallel dashboard read behind the KPI strip.
  expect(request).toHaveBeenCalledTimes(2);

  const to = screen.getByLabelText(/إلى/) as HTMLInputElement;
  const start = screen.getByLabelText(/^من/) as HTMLInputElement;
  await user.clear(start);
  await user.type(start, shiftDay(today, 5));
  await user.clear(to);
  await user.type(to, shiftDay(today, 1));

  expect(screen.getByText(/تاريخ البداية يجب أن يسبق تاريخ النهاية/)).toBeTruthy();
  const apply = screen.getByRole('button', { name: /تطبيق الفلاتر/ }) as HTMLButtonElement;
  expect(apply.disabled).toBe(true);
  await user.click(apply);
  expect(request).toHaveBeenCalledTimes(2);
});

it('applies a quick period and sends the branch precondition', async () => {
  request.mockResolvedValue(salesReport());
  const user = userEvent.setup();
  renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');

  await user.click(screen.getByRole('button', { name: 'آخر 7 أيام' }));
  await user.click(screen.getByRole('button', { name: /تطبيق الفلاتر/ }));

  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  const reportCall = [...request.mock.calls].reverse().find(([callPath]) => String(callPath).includes('tab=sales'));
  const [path, init] = reportCall!;
  const query = new URLSearchParams(String(path).split('?')[1]);
  expect(query.get('from')).toBe(shiftDay(today, -6));
  expect(query.get('to')).toBe(today);
  expect(query.get('expectedBranchId')).toBe('A');
  expect(init.expectedBranch).toBe('A');
});

it('exports an Excel-safe CSV with a header first row and a period in the name', async () => {
  request.mockResolvedValue(salesReport());
  const user = userEvent.setup();
  const { container } = renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');

  const downloads: string[] = [];
  const blobs: Blob[] = [];
  const createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return 'blob:reports';
  });
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });

  await user.click(screen.getByRole('button', { name: /تصدير Excel \/ CSV/ }));

  await waitFor(() => expect(downloads.length).toBe(1));
  expect(downloads[0]).toBe(`المبيعات-والخصومات-والطلبات-${from}_${today}.csv`);
  expect(blobs.length).toBe(1);
  expect(blobs[0]!.type).toBe('text/csv;charset=utf-8');
  expect(createObjectURL).toHaveBeenCalledTimes(1);
  expect(container.querySelector('a[download]')).toBeNull();
});

it('neutralises formulas but keeps negative balances numeric in CSV', () => {
  expect(csvCell('=SUM(A1)')).toBe(`"'=SUM(A1)"`);
  expect(csvCell('+cmd')).toBe(`"'+cmd"`);
  expect(csvCell('@cmd')).toBe(`"'@cmd"`);
  expect(csvCell('-1500.25')).toBe('-1500.25');
  expect(csvCell('-2+3')).toBe(`"'-2+3"`);
  expect(csvCell('\ttab')).toBe(`"'\ttab"`);
  expect(csvCell('a,b')).toBe('"a,b"');
  expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  expect(toCsv([])).toBe('\uFEFF');
});

it('keeps one report type per response and flattens metrics plus blocks into columns', () => {
  const sheet = buildSheet({
    meta: {
      tab: 'sales', branchId: 'A', range: { from, to: today }, base, pharmacyName: 'صيدلية النور', options,
      filters: { employeeId: null, supplierId: null, categoryId: null, paymentMethodId: null, orderStatus: null },
    },
    payload: salesReport().report as unknown as never,
    options,
  });
  const matrix = csvMatrix(sheet, { includeStats: true });
  expect(matrix[0]!.slice(0, 3)).toEqual(['القسم', 'البيان', 'القيمة']);
  expect(matrix[0]).toContain('الحالة');
  expect(matrix.some((row) => row[0] === 'المؤشرات')).toBe(true);
  expect(matrix.some((row) => row[0] === 'توزيع الطلبات حسب الحالة')).toBe(true);
  const rows = csvMatrix(sheet, { includeStats: false });
  expect(rows[0]).toEqual(['القسم', 'الحالة', 'عدد الطلبات', 'النسبة', 'العدد', 'الإجمالي', 'الخصم', 'الضريبة', 'الطريقة', 'الرمز', 'العمليات', 'المبلغ', 'النوع', 'عدد الحركات', 'الكمية']);
  expect(reportFileName('المبيعات والخصومات والطلبات', { from, to: today } as ReportFilters))
    .toBe(`المبيعات-والخصومات-والطلبات-${from}_${today}.csv`);
});

it('switches to one card layout at 820px and back, without duplicating the values', async () => {
  const listeners = new Set<(event: { matches: boolean }) => void>();
  let matches = false;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    addEventListener: (_: string, handler: (event: { matches: boolean }) => void) => listeners.add(handler),
    removeEventListener: (_: string, handler: (event: { matches: boolean }) => void) => listeners.delete(handler),
  })) as unknown as typeof window.matchMedia;

  routeByTab();
  const { container } = renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');
  await userEvent.setup().click(screen.getByRole('button', { name: 'الصلاحية والهالك والدفعات' }));
  await screen.findByText('دفعات قريبة الانتهاء');
  expect(container.querySelector('.reports-cards')).toBeNull();
  expect(container.querySelectorAll('table').length).toBeGreaterThan(0);

  matches = true;
  act(() => listeners.forEach((handler) => handler({ matches: true })));
  await waitFor(() => expect(container.querySelector('.reports-cards')).not.toBeNull());
  expect(container.querySelectorAll('table').length).toBe(0);

  matches = false;
  act(() => listeners.forEach((handler) => handler({ matches: false })));
  await waitFor(() => expect(container.querySelector('.reports-cards')).toBeNull());
  expect(listeners.size).toBeGreaterThan(0);
});

it('opens a single dialog at a time and keeps its actions in the footer', async () => {
  request.mockResolvedValue(salesReport());
  const user = userEvent.setup();
  const { container } = renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');

  await user.click(screen.getByRole('button', { name: /تخصيص الأقسام/ }));
  const dialog = await waitFor(() => {
    const found = container.querySelector('dialog[open]');
    if (!found) throw new Error('dialog not open');
    return found as HTMLDialogElement;
  });
  expect(container.querySelectorAll('dialog[open]').length).toBe(1);
  expect(dialog.querySelector('.ui-dialog-body .ui-actions')).toBeNull();
  expect(dialog.querySelector(':scope > .ui-actions')).not.toBeNull();

  await user.click(within(dialog).getByRole('checkbox', { name: /توزيع الطلبات حسب الحالة/ }));
  const result = container.querySelector('.reports-result') as HTMLElement;
  expect(within(result).queryByText('توزيع الطلبات حسب الحالة')).toBeNull();
  expect(container.querySelectorAll('dialog[open]').length).toBe(1);
});

it('previews one section in a read-only dialog and never stacks two', async () => {
  request.mockResolvedValue(salesReport());
  const user = userEvent.setup();
  const { container } = renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');

  const previews = screen.getAllByRole('button', { name: /معاينة كاملة/ });
  await user.click(previews[0]!);
  const dialog = await waitFor(() => {
    const found = container.querySelector('dialog[open]');
    if (!found) throw new Error('dialog not open');
    return found as HTMLDialogElement;
  });
  expect(container.querySelectorAll('dialog[open]').length).toBe(1);
  expect(dialog.textContent).toContain('4');
  const footer = dialog.querySelector(':scope > .ui-actions') as HTMLElement;
  await user.click(within(footer).getByRole('button', { name: 'إغلاق' }));
  await waitFor(() => expect(container.querySelector('dialog[open]')).toBeNull());
});

it('renders the five report types and the inventory buckets from real payload fields', async () => {
  routeByTab();
  const user = userEvent.setup();
  renderScreen();
  await user.click(screen.getByRole('button', { name: 'الصلاحية والهالك والدفعات' }));
  expect(await screen.findByText('قريب الانتهاء خلال 30 يومًا')).toBeTruthy();
  expect(screen.getByText('محظور أو في الحجر')).toBeTruthy();
  expect(screen.getByText('الهالك المسجّل في الفترة')).toBeTruthy();
  const query = new URLSearchParams(String(request.mock.calls.at(-1)![0]).split('?')[1]);
  expect(query.get('tab')).toBe('inventory');
});

it('refuses to read when reports.read is missing and sends no request', async () => {
  renderScreen(['accounting.journal.read']);
  expect(await screen.findByText(/لا تملك صلاحية عرض تقارير الفرع/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('reports an unparseable payload instead of showing invented numbers', async () => {
  request.mockResolvedValue({ report: { tab: 'sales', branchId: 'A' } });
  renderScreen();
  expect(await screen.findByText(/تعذّر التحقق من بيانات التقرير/)).toBeTruthy();
  expect(screen.queryByText('صافي المبيعات المرحّلة')).toBeNull();
});

it('renders calm Arabic copy: no jargon, no emoji, no duplicated sheet', async () => {
  routeByTab();
  const { container } = renderScreen();
  await screen.findByText('توزيع الطلبات حسب الحالة');
  const text = container.textContent ?? '';
  expect(text).not.toMatch(/\bAPI\b/);
  expect(text).not.toMatch(/وحدة صغرى|subunit/);
  expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(container.querySelectorAll('.reports-print-head').length).toBe(1);
  expect(container.querySelectorAll('.reports-result').length).toBe(1);
  expect(container.querySelectorAll('dialog[open]').length).toBe(0);
});
