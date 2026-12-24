import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Supply } from '../src/purchasing/Supply';
import { LineForm } from '../src/purchasing/Forms';
import {
  calculateLine,
  isShortDated,
  today,
  payment,
  credit,
  totals,
  load,
  type Bill,
  type Receipt,
  type Receiving,
  type Unit,
  type ReturnLine,
} from '../src/purchasing/model';
import { writer } from '../src/command';
import type { Product } from '../src/catalog/model';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const b: Bill = {
  id: 'bill',
  supplier_id: 'supplier',
  supplier_name: 'مورد',
  invoice_date: '2026-01-01',
  due_date: null,
  invoice_number: 'A1',
  currency_code: 'YER',
  currency_minor_scale: 2,
  total_minor: '950',
  paid_minor: '200',
  returned_minor: '50',
  outstanding_minor: '700',
  status: 'posted',
};
const line = {
  original_unit_cost_scaled: '1005000',
  returnable_quantity_base: '8',
  receipt_line_id: 'l',
  location_id: 'loc',
} as ReturnLine;
const stock: Receiving = {
  branchId: 'A',
  locations: [],
  currency: { code: 'YER', minorUnitScale: 2 },
  quarantine: true,
  receipts: [],
};
const receipt: Receipt = {
  id: 'draft',
  receivedAt: '2026-01-01T00:00:00.000Z',
  number: 'GR1',
  status: 'draft',
  reference: null,
  source: 'supplier',
  lines: [],
};
const u = {
  id: 'unit',
  precisionPolicy: 'decimal',
  toBaseNumerator: '6',
  toBaseDenominator: '1',
} as Unit;
const product = { id: 'p', trackingPolicy: 'batch_expiry_required' } as Product;
const f = {
  batch: 'B',
  expiry: '2099-01-01',
  quantity: '١٫٥',
  rejected: '2',
  cost: '10',
  location: 'loc',
};
it('converts purchase quantities exactly and rounds cost to six places per base unit', () => {
  const result = calculateLine(product, u, stock, receipt, f);
  expect(result.accepted).toBe('7');
  expect(result.body).toMatchObject({
    unitCostScaled: '1666667',
    quantityNumerator: '15',
    quantityDenominator: '10',
    rejectedQuantityBase: '2',
  });
  expect(() =>
    calculateLine(product, { ...u, precisionPolicy: 'integer' }, stock, receipt, f),
  ).toThrow();
  expect(() => calculateLine(product, u, stock, receipt, { ...f, quantity: '0.1' })).toThrow();
});
it('blocks missing tracking, expired goods, and rejected goods without quarantine', () => {
  for (const patch of [
    { expiry: '' },
    { expiry: '2000-01-01' },
    { batch: '' },
    { rejected: '10' },
    { manufactured: '2026-01-02' },
  ])
    expect(() => calculateLine(product, u, stock, receipt, { ...f, ...patch })).toThrow();
  expect(() => calculateLine(product, u, { ...stock, quarantine: false }, receipt, f)).toThrow();
});
it('allocates exact minor units and separates currencies without loss of precision', () => {
  expect(payment(b, '٦٫٥٠')).toEqual({
    amountMinor: '650',
    allocations: [{ invoiceId: 'bill', amountMinor: '650' }],
  });
  for (const bad of ['0', '-1', '7.01', '7.004']) expect(() => payment(b, bad)).toThrow();
  expect(
    totals(
      [b, { ...b, total_minor: '9007199254740993' }, { ...b, currency_code: 'USD' }],
      'total_minor',
    ),
  ).toBe('90,071,992,547,419.43 ر.ي · 9.50 USD');
});
it('rounds supplier credit once and enforces both remaining stock and outstanding balance', () => {
  expect(credit(b, line, '1').minor).toBe('101');
  expect(credit(b, line, '2').minor).toBe('201');
  for (const bad of ['0', '1.2', '7', '9']) expect(() => credit(b, line, bad)).toThrow();
});
it('never requests invoice or payment data for a returns-only reader', async () => {
  request.mockResolvedValue({ branchId: 'A', returns: [] });
  render(
    <Supply
      mode="purchasing"
      branchId="A"
      branchName="صنعاء"
      permissions={['purchasing.return.read']}
    />,
  );
  await screen.findByText('لا توجد سجلات مطابقة.');
  expect(request.mock.calls).toEqual([['/supplier-returns?workspace=1']]);
  expect(screen.queryByText('فاتورة جديدة')).toBeNull();
});
it('rejects stale branches and malformed amounts', async () => {
  request
    .mockResolvedValueOnce({ branchId: 'B', invoices: [b] })
    .mockResolvedValueOnce({ branchId: 'A', invoices: [{ ...b, total_minor: 950 }] });
  for (let i = 0; i < 2; i++)
    await expect(load('purchasing', 'A', ['purchasing.invoice.read'])).rejects.toThrow();
});
it('keeps a payment retry key after an invalid server response', async () => {
  const write = writer('A'),
    cmd = { path: '/supplier-payments', method: 'POST' as const, body: payment(b, '1') };
  request.mockResolvedValue({});
  await expect(
    write(cmd, () => {
      throw new Error();
    }),
  ).rejects.toThrow();
  await write(cmd);
  expect(request.mock.calls[0][1]).toEqual(request.mock.calls[1][1]);
  expect(request.mock.calls[1][1].body.expectedBranchId).toBe('A');
});
it('reopens the newly persisted draft, without posting inventory', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  request
    .mockResolvedValueOnce(stock)
    .mockResolvedValueOnce({ receipt })
    .mockResolvedValueOnce({ ...stock, receipts: [receipt] });
  const user = userEvent.setup();
  render(
    <Supply
      mode="receiving"
      branchId="A"
      branchName="فرع"
      permissions={['inventory.receipt.post', 'catalog.product.read']}
    />,
  );
  await screen.findByText('لا توجد سجلات مطابقة.');
  await user.click(screen.getByText('سند جديد'));
  await user.type(screen.getByLabelText('رقم السند'), 'GR1');
  await user.click(screen.getByText('مراجعة العملية'));
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText('تأكيد العملية'));
  await screen.findByText('إضافة بند');
  expect(request.mock.calls[1][0]).toBe('/inventory/receipts');
  expect(request).toHaveBeenCalledTimes(3);
});
const inDays = (days: number) => new Date(Date.parse(today()) + days * 86_400_000).toISOString().slice(0, 10);
it('uses the configured alert window for short-dated goods', () => {
  expect(isShortDated(inDays(90), stock)).toBe(true);
  expect(isShortDated(inDays(91), stock)).toBe(false);
  expect(isShortDated(inDays(31), { ...stock, expiryAlertDays: 30 })).toBe(false);
  expect(isShortDated(null, stock)).toBe(false);
});
it('asks before accepting a short expiry and keeps the entry when the date is reviewed', async () => {
  const user = userEvent.setup(), review = vi.fn();
  request.mockImplementation((path: string) =>
    Promise.resolve(
      path.endsWith('/units')
        ? { productId: 'p', units: [{ id: 'unit', name: 'علبة', canPurchase: 1, validFrom: '2020-01-01', validTo: null,
            toBaseNumerator: '1', toBaseDenominator: '1', precisionPolicy: 'integer' }] }
        : { branchId: 'A', products: [{ id: 'p', name: 'زنك', sku: 'Z', genericName: null, categoryId: null, baseUnitId: 'b',
            trackingPolicy: 'batch_expiry_required', isSplittable: true, isActive: true, requiresPrescription: false }] },
    ),
  );
  render(<LineForm branch="A" receipt={receipt} review={review}
    stock={{ ...stock, expiryAlertDays: 60, locations: [{ id: 'loc', code: 'M', name: 'المخزن' }] }} />);
  await user.selectOptions(await screen.findByLabelText('الصنف'), 'p');
  await user.type(await screen.findByLabelText('الكمية بوحدة الشراء'), '5');
  await user.type(screen.getByLabelText(/تكلفة وحدة الشراء/), '10');
  await user.type(screen.getByLabelText('رقم الدفعة'), 'LOT');
  fireEvent.change(screen.getByLabelText('تاريخ الانتهاء'), { target: { value: inDays(20) } });
  const submit = screen.getByRole('button', { name: 'مراجعة العملية' });
  await user.click(submit);
  let warning = await screen.findByRole('alertdialog', { name: 'صلاحية قصيرة' });
  expect(warning.textContent).toMatch(/زنك.*LOT.*20 يومًا/);
  // A short expiry is a caution: the shared orange tone, never a red action,
  // and the safe button keeps the keyboard.
  expect(warning.classList.contains('ui-confirm-warning')).toBe(true);
  expect(
    within(warning).getByRole('button', { name: 'قبول الصلاحية القصيرة' }).className,
  ).not.toContain('negative');
  expect(document.activeElement?.textContent).toBe('مراجعة التاريخ');
  await user.click(within(warning).getByRole('button', { name: 'مراجعة التاريخ' }));
  expect(review).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>('رقم الدفعة').value).toBe('LOT');
  await user.click(submit);
  warning = await screen.findByRole('alertdialog', { name: 'صلاحية قصيرة' });
  await user.click(within(warning).getByRole('button', { name: 'قبول الصلاحية القصيرة' }));
  await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
  expect(review.mock.calls[0]?.[0].change.body.expiryDate).toBe(inDays(20));
  // A comfortable date goes straight to the review step.
  fireEvent.change(screen.getByLabelText('تاريخ الانتهاء'), { target: { value: inDays(61) } });
  await user.click(submit);
  await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('alertdialog')).toBeNull();
});
