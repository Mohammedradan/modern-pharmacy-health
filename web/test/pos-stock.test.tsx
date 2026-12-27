import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Counter } from '../src/pos/Counter';
import { Document } from '../src/pos/Document';
import { demand, fit, issued, nearExpiry, shortages, type Stock, type StockMap } from '../src/pos/stock';
import { choose, type Row, type Sale } from '../src/pos/model';
import { PlatformApiError } from '../src/lib/api-client';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));

const strip = { numerator: '1', denominator: '1' },
  box = { numerator: '10', denominator: '1' };
const row = (id: string, quantity: string, toBase = strip): Row => ({
  productId: 'p',
  productUnitId: id,
  unitName: toBase === box ? 'علبة' : 'شريط',
  name: 'باراسيتامول',
  currencyCode: 'YER',
  minorUnitScale: 2,
  amountMinor: '1000',
  quantity,
  toBase,
});
const batches = [
  { batchNumber: 'NEAR', expiryDate: '2027-01-25', availableBase: '5' },
  { batchNumber: 'LATE', expiryDate: '2028-05-01', availableBase: '20' },
];
const known: Stock = {
  productId: 'p',
  unitName: 'شريط',
  availableBase: '25',
  batches,
  today: '2026-12-23',
  expiryAlertDays: 90,
  lowStockThreshold: 10,
};
const map: StockMap = new Map([['p', known]]);

it('measures the basket across units of one product, never past what can be sold', () => {
  const rows = [row('box', '2', box), row('strip', '6')];
  expect(demand(rows, 'p')).toBe(26n);
  expect(shortages(rows, map)).toMatchObject([{ requested: 26n, available: 25n, unitName: 'شريط' }]);
  expect(fit(rows, map).map((r) => r.quantity)).toEqual(['2', '5']);
  // One unit in the basket is described in that unit, rounded down.
  expect(shortages([row('box', '3', box)], map)).toMatchObject([
    { requested: 3n, available: 2n, unitName: 'علبة' },
  ]);
  expect(shortages([row('box', '2', box)], map)).toEqual([]);
  // Nothing left: the line is removed rather than kept at zero.
  expect(fit([row('box', '1', box)], new Map([['p', { ...known, availableBase: '9' }]]))).toEqual([]);
  // Unknown availability is left to the server.
  expect(shortages([row('strip', '999')], new Map())).toEqual([]);
});
it('names only the batches the quantity would actually take, earliest first', () => {
  expect(issued(known, 5n).map((b) => b.batchNumber)).toEqual(['NEAR']);
  expect(issued(known, 6n).map((b) => b.batchNumber)).toEqual(['NEAR', 'LATE']);
  expect(issued(known, 0n)).toEqual([]);
});

const product = {
  id: 'p', sku: 'MP-1', name: 'باراسيتامول', genericName: null, categoryId: null,
  baseUnitId: 'u', trackingPolicy: 'batch_expiry_required',
  requiresPrescription: false, isActive: true, isSplittable: true,
};
const detail = {
  branchId: 'b',
  product: { id: 'p', name: 'باراسيتامول', isActive: true, requiresPrescription: false },
  prices: [{ productUnitId: 'strip', unitName: 'شريط', currencyCode: 'YER', minorUnitScale: 2, amountMinor: '1000' }],
  units: [{ id: 'strip', canSell: 1, validFrom: '2020-01-01', validTo: null, toBaseNumerator: '1', toBaseDenominator: '1' }],
};
let available = '3';
let offline = false;
const stockReply = () => ({
  branchId: 'b', today: '2026-12-23', expiryAlertDays: 90, lowStockThreshold: 10,
  products: [{ productId: 'p', unitName: 'شريط', availableBase: available,
    batches: available === '0' ? [] : [{ batchNumber: 'NEAR', expiryDate: '2027-01-25', availableBase: available }] }],
});
const ctx = { viewerId: 'u', branch: 'b', name: 'الفرع', permissions: ['sales.sale.create', 'catalog.product.read'] };
beforeEach(() => {
  available = '3';
  offline = false;
  request.mockImplementation((path: string) => {
    if (path.startsWith('/sales/availability')) return offline ? Promise.reject(new Error('offline')) : Promise.resolve(stockReply());
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?')) return Promise.resolve({ branchId: 'b', products: [product] });
    if (path === '/sales') return Promise.resolve({ sale: { id: 's' } });
    return Promise.reject(new Error('unexpected ' + path));
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  request.mockReset();
});
const saved = () => request.mock.calls.filter(([path]) => path === '/sales').length;
async function addToCart(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText('المتاح 3 شريط');
  // One active sale unit is added directly, without a unit picker.
  await user.click(screen.getByRole('button', { name: /MP-1/ }));
  return screen.findByLabelText<HTMLInputElement>('كمية باراسيتامول');
}

it('shows availability and expiry, and stops the basket at the available quantity', async () => {
  const user = userEvent.setup(), open = vi.fn();
  render(<Counter ctx={ctx} open={open} />);
  const input = await addToCart(user);
  expect(screen.getByText('المتاح للبيع: 3 شريط')).toBeTruthy();
  expect(screen.getByText(/أصناف قريبة من انتهاء الصلاحية/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'زيادة' }));
  await user.click(screen.getByRole('button', { name: 'زيادة' }));
  expect(input.value).toBe('3');
  // The plus button refuses immediately and leaves the basket as it was.
  await user.click(screen.getByRole('button', { name: 'زيادة' }));
  let alert = await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
  expect(within(alert).getByText(/المطلوب/).textContent).toContain('4 شريط');
  await user.click(within(alert).getByRole('button', { name: 'حسنًا' }));
  expect(input.value).toBe('3');
  // A typed quantity is challenged on Enter and can be reduced in one step.
  await user.clear(input);
  await user.type(input, '50{Enter}');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  alert = await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
  await user.click(within(alert).getByRole('button', { name: 'ضبط السلة على المتاح' }));
  expect(input.value).toBe('3');
  await user.click(screen.getByRole('button', { name: 'حفظ المسودة ومراجعتها' }));
  // The FEFO batch expires inside the alert window: the cashier must accept it.
  const expiry = await screen.findByRole('dialog', { name: 'صلاحية قريبة من الانتهاء' });
  expect(within(expiry).getByText('NEAR')).toBeTruthy();
  expect(within(expiry).getByText(/FEFO/)).toBeTruthy();
  const confirm = within(expiry).getByRole<HTMLButtonElement>('button', {
    name: 'تأكيد ومتابعة الحفظ',
  });
  expect(confirm.disabled).toBe(true);
  expect(saved()).toBe(0);
  await user.click(within(expiry).getByLabelText(/راجعت تواريخ الصلاحية/));
  await user.click(confirm);
  await waitFor(() => expect(open).toHaveBeenCalledWith('s'));
  expect(saved()).toBe(1);
});
it('flags only the FEFO batches that fall inside the expiry window', () => {
  expect(nearExpiry([row('strip', '5')], map)).toMatchObject([
    { productId: 'p', name: 'باراسيتامول', alertDays: 90 },
  ]);
  expect(nearExpiry([row('strip', '5')], map)[0]?.batches.map((b) => b.batchNumber)).toEqual([
    'NEAR',
  ]);
  // The later batch would also be issued, but it is not near expiry.
  expect(nearExpiry([row('strip', '6')], map)[0]?.batches.map((b) => b.batchNumber)).toEqual([
    'NEAR',
  ]);
  const far = new Map([['p', { ...known, batches: [batches[1]!] }]]);
  expect(nearExpiry([row('strip', '1')], far)).toEqual([]);
  expect(nearExpiry([row('strip', '1')], new Map())).toEqual([]);
});
it('holds the sale until the near-expiry prompt is accepted or dismissed', async () => {
  const user = userEvent.setup(), open = vi.fn();
  render(<Counter ctx={ctx} open={open} />);
  const input = await addToCart(user);
  await user.click(screen.getByRole('button', { name: 'حفظ المسودة ومراجعتها' }));
  const expiry = await screen.findByRole('dialog', { name: 'صلاحية قريبة من الانتهاء' });
  await user.click(within(expiry).getByRole('button', { name: 'مراجعة السلة' }));
  expect(screen.queryByRole('dialog', { name: 'صلاحية قريبة من الانتهاء' })).toBeNull();
  expect(input.value).toBe('1');
  expect(saved()).toBe(0);
  expect(open).not.toHaveBeenCalled();
});
it('keeps the basket and shows the server message when another till takes the stock', async () => {
  const user = userEvent.setup();
  const shortage = {
    productId: 'p',
    productName: 'باراسيتامول',
    unitName: 'شريط',
    availableQuantity: '1',
    requestedQuantity: '2',
  };
  request.mockImplementation((path: string) => {
    if (path.startsWith('/sales/availability')) return Promise.resolve(stockReply());
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?'))
      return Promise.resolve({ branchId: 'b', products: [product] });
    if (path === '/sales')
      return Promise.reject(
        new PlatformApiError(
          'المخزون غير كافٍ من «باراسيتامول»: المتاح 1 شريط والمطلوب 2 شريط.',
          { status: 409, code: 'INSUFFICIENT_STOCK', details: { error: 'INSUFFICIENT_STOCK', shortage } },
        ),
      );
    return Promise.reject(new Error('unexpected ' + path));
  });
  render(<Counter ctx={ctx} open={vi.fn()} />);
  const input = await addToCart(user);
  await user.click(screen.getByRole('button', { name: 'زيادة' }));
  await user.click(screen.getByRole('button', { name: 'حفظ المسودة ومراجعتها' }));
  const expiry = await screen.findByRole('dialog', { name: 'صلاحية قريبة من الانتهاء' });
  await user.click(within(expiry).getByLabelText(/راجعت تواريخ الصلاحية/));
  await user.click(within(expiry).getByRole('button', { name: 'تأكيد ومتابعة الحفظ' }));
  const alert = await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
  // The server's own 409 text names the item and both quantities.
  expect(alert.textContent).toContain('باراسيتامول');
  expect(alert.textContent).toContain('المتاح 1 شريط');
  expect(alert.textContent).toContain('المطلوب 2 شريط');
  // Nothing was lost from the basket, so the cashier can correct and retry.
  expect(input.value).toBe('2');
  expect(screen.getByLabelText('كمية باراسيتامول')).toBe(input);
  // The stored cart is a real draft again, not a pending send that blocks recovery.
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem('pharmacy.pos.cart.v1:u:b') ?? '{}')).toMatchObject({
      state: 'draft',
      items: [{ productId: 'p', productUnitId: 'strip', quantity: '2' }],
    }),
  );
  await user.click(within(alert).getByRole('button', { name: 'تعديل يدوي' }));
  expect(input.value).toBe('2');
  expect(saved()).toBe(1);
});
it('explains an exhausted item instead of offering its units', async () => {
  available = '0';
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByText('نفد المخزون');
  await userEvent.click(screen.getByRole('button', { name: /MP-1/ }));
  const alert = await screen.findByRole('dialog', { name: 'نفد المخزون' });
  expect(within(alert).getByText('باراسيتامول')).toBeTruthy();
  expect(screen.queryByText('اختر وحدة البيع لإضافتها إلى السلة')).toBeNull();
});
it('reads stock again before saving, so a sale at another till is noticed', async () => {
  const user = userEvent.setup();
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await addToCart(user);
  await user.click(screen.getByRole('button', { name: 'زيادة' }));
  available = '1';
  await user.click(screen.getByRole('button', { name: 'حفظ المسودة ومراجعتها' }));
  await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
  expect(saved()).toBe(0);
});
it('keeps selling when availability cannot be read; the server still decides', async () => {
  offline = true;
  const user = userEvent.setup(), open = vi.fn();
  render(<Counter ctx={ctx} open={open} />);
  await screen.findByText(/تعذّرت قراءة الكميات المتاحة/);
  await user.click(screen.getByRole('button', { name: /MP-1/ }));
  await screen.findByLabelText('كمية باراسيتامول');
  await user.click(screen.getByRole('button', { name: 'حفظ المسودة ومراجعتها' }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('s'));
});
it('opens the customer chooser straight from the catalogue on a phone', async () => {
  const permissions = [...ctx.permissions, 'customer.account.read', 'finance.invoice.read', 'finance.invoice.issue'];
  render(<Counter ctx={{ ...ctx, permissions }} open={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'اختيار العميل' }));
  expect(screen.getByRole('dialog', { name: 'حساب العميل' })).toBeTruthy();
});
it('keeps the unit ratio needed to compare the basket with stock', async () => {
  expect((await choose('b', 'p'))[0]?.toBase).toEqual({ numerator: '1', denominator: '1' });
});

const draft: Sale = {
  id: 's', sale_number: 'SAL-1', branch_id: 'b', source_type: 'pos', source_order_id: null, source_order_number: null,
  tax_minor: '0', delivery_fee_minor: '0', total_minor: '1000', currency_code: 'YER', currency_minor_scale: 2,
  customer_id: null, status: 'draft', invoiceId: null, created_at: '2026-12-23T08:00:00.000Z',
  dispense: {
    today: '2026-12-23', expiryAlertDays: 90,
    items: [{ productId: 'p', productName: 'باراسيتامول', unitName: 'شريط', requestedBase: '2', availableBase: '5',
      batches: [{ batchNumber: 'NEAR', expiryDate: '2027-01-25', quantityBase: '2' }] }],
  },
  lines: [{ id: 'l', unit_name: 'شريط', sku_snapshot: 'MP-1', product_name_snapshot: 'باراسيتامول', unit_price_minor: '500',
    line_total_minor: '1000', entered_quantity_numerator: '2', entered_quantity_denominator: '1' }],
};
const staff = { ...ctx, permissions: ['sales.sale.read', 'sales.sale.post'] };
it('requires the cashier to acknowledge a near-expiry batch before it is dispensed', async () => {
  const user = userEvent.setup();
  request.mockReset();
  request.mockResolvedValueOnce({ sale: draft }).mockResolvedValueOnce({ result: { id: 's' } })
    .mockResolvedValue({ sale: { ...draft, status: 'posted', dispense: undefined } });
  render(<Document id="s" ctx={staff} close={vi.fn()} />);
  expect((await screen.findByText('NEAR')).closest('small')?.textContent).toMatch(/2 شريط.*2027.*المتبقي 33 يومًا/);
  await user.click(screen.getByRole('button', { name: 'ترحيل البيع وخصم المخزون' }));
  const post = screen.getByRole<HTMLButtonElement>('button', { name: 'تأكيد الترحيل' });
  expect(post.disabled).toBe(true);
  await user.click(screen.getByLabelText(/راجعت الدفعات القريبة من الانتهاء/));
  await user.click(post);
  await waitFor(() => expect(request.mock.calls[1]?.[0]).toBe('/sales/s/post'));
});
it('does not start posting a draft that stock can no longer cover', async () => {
  const short = structuredClone(draft);
  short.dispense!.items[0]!.requestedBase = '9';
  request.mockReset();
  request.mockResolvedValue({ sale: short });
  render(<Document id="s" ctx={staff} close={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'ترحيل البيع وخصم المخزون' }));
  expect(await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'تأكيد الترحيل' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
it('raises the server stock conflict as a window that names the item', async () => {
  const user = userEvent.setup();
  const calm = structuredClone(draft);
  calm.dispense!.items[0]!.batches[0]!.expiryDate = '2028-05-01';
  request.mockReset();
  request.mockResolvedValueOnce({ sale: calm }).mockRejectedValueOnce(
    new PlatformApiError('المخزون غير كافٍ من «باراسيتامول»: المتاح 1 شريط والمطلوب 2 شريط.', { status: 409, code: 'INSUFFICIENT_STOCK' }),
  ).mockResolvedValue({ sale: calm });
  render(<Document id="s" ctx={staff} close={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: 'ترحيل البيع وخصم المخزون' }));
  await user.click(screen.getByRole('button', { name: 'تأكيد الترحيل' }));
  const alert = await screen.findByRole('dialog', { name: 'المخزون غير كافٍ' });
  expect(within(alert).getByText(/المتاح 1 شريط والمطلوب 2/)).toBeTruthy();
  await user.click(within(alert).getByRole('button', { name: 'تحديث المستند' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole('dialog', { name: 'المخزون غير كافٍ' })).toBeNull();
});

it('flags a basket line the moment its stock reaches the low-stock threshold', async () => {
  const user = userEvent.setup();
  available = '10'; // exactly the branch threshold
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByText('المتاح 10 شريط');
  expect(screen.queryByRole('status', { name: '' })).toBeNull();
  await user.click(screen.getByRole('button', { name: /MP-1/ }));
  const banner = await screen.findByText(/تنبيه مخزون منخفض/);
  expect(banner.closest('[role="status"]')?.textContent).toMatch(/المتاح 10 شريط/);
  expect(screen.getByText('عند الحد الأدنى أو دونه')).toBeTruthy();
});

it('keeps the low-stock warning away while stock is above the threshold', async () => {
  const user = userEvent.setup();
  available = '11';
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByText('المتاح 11 شريط');
  await user.click(screen.getByRole('button', { name: /MP-1/ }));
  await screen.findByLabelText('كمية باراسيتامول');
  expect(screen.queryByText(/تنبيه مخزون منخفض/)).toBeNull();
  expect(screen.queryByText('عند الحد الأدنى أو دونه')).toBeNull();
});

it('lists the practical keyboard shortcuts compactly and honours F4', async () => {
  const user = userEvent.setup();
  render(<Counter ctx={ctx} open={vi.fn()} />);
  const summary = screen.getByText('اختصارات لوحة المفاتيح');
  const details = summary.closest('details')!;
  expect(details.open).toBe(false);
  expect(within(details).getByText('إتمام البيع (حفظ المسودة ومراجعتها)')).toBeTruthy();
  expect(within(details).getByText('طباعة الفاتورة المفتوحة')).toBeTruthy();

  await addToCart(user);
  // F4 runs the same guarded save as the button: near-expiry needs a decision first.
  const key = new KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true });
  window.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  expect(await screen.findByRole('dialog', { name: 'صلاحية قريبة من الانتهاء' })).toBeTruthy();
  expect(saved()).toBe(0);
});

it('ignores F4 on an empty basket and leaves the default action alone', async () => {
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await screen.findByText('المتاح 3 شريط');
  const key = new KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true });
  window.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(false);
  expect(saved()).toBe(0);
});
