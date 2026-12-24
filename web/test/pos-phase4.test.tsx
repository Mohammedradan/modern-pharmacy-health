import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Counter } from '../src/pos/Counter';
import { Document } from '../src/pos/Document';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));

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
const manyBatches = [
  { batchNumber: 'B1', expiryDate: '2028-01-01', availableBase: '4' },
  { batchNumber: 'B2', expiryDate: '2028-02-01', availableBase: '4' },
  { batchNumber: 'B3', expiryDate: '2028-03-01', availableBase: '4' },
  { batchNumber: 'B4', expiryDate: '2028-04-01', availableBase: '4' },
];
const stockReply = () => ({
  branchId: 'b', today: '2026-12-23', expiryAlertDays: 90, lowStockThreshold: 10,
  products: [{ productId: 'p', unitName: 'شريط', availableBase: '16', batches: manyBatches }],
});
const customer = {
  id: 'c1', name: 'سالم', lastFour: '1234', available: '50000', currency: 'YER', scale: 2,
};
const ctx = {
  viewerId: 'u', branch: 'b', name: 'الفرع',
  permissions: ['sales.sale.create', 'catalog.product.read', 'customer.account.read',
    'finance.invoice.read', 'finance.invoice.issue', 'customers.account.link', 'orders.create'],
};
afterEach(() => {
  cleanup();
  localStorage.clear();
  request.mockReset();
});

it('shows every batch of a basket line in a quick view without leaving the till', async () => {
  request.mockImplementation((path: string) => {
    if (path.startsWith('/sales/availability')) return Promise.resolve(stockReply());
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?'))
      return Promise.resolve({ branchId: 'b', products: [product] });
    return Promise.reject(new Error('unexpected ' + path));
  });
  const user = userEvent.setup();
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /MP-1/ }));
  await screen.findByLabelText('كمية باراسيتامول');
  await user.click(screen.getByRole('button', { name: 'دفعات باراسيتامول' }));
  const dialog = await screen.findByRole('dialog', { name: 'دفعات باراسيتامول' });
  // The basket itself keeps only three; the quick view must list all four.
  for (const batch of manyBatches) expect(within(dialog).getByText(batch.batchNumber)).toBeTruthy();
  expect(dialog.textContent).toContain('4 دفعة');
  expect(within(dialog).getByText(/الأقرب انتهاءً أولًا/)).toBeTruthy();
});

it('creates a customer inside the till, selects it, and keeps the basket', async () => {
  request.mockImplementation((path: string, options?: { method?: string; body?: unknown }) => {
    if (path.startsWith('/sales/availability')) return Promise.resolve(stockReply());
    if (path === '/catalog/products/p') return Promise.resolve(detail);
    if (path.startsWith('/catalog/products?'))
      return Promise.resolve({ branchId: 'b', products: [product] });
    if (path === '/branches/b/customers' && options?.method === 'POST')
      return Promise.resolve({ result: { customerId: 'c1', status: 'pending' } });
    if (path.startsWith('/sales/credit-customers')) {
      const query = new URL(path, 'https://x').searchParams;
      if (query.get('customerId') === 'c1')
        return Promise.resolve({ branchId: 'b', customers: [customer] });
      return Promise.resolve({ branchId: 'b', customers: [] });
    }
    return Promise.reject(new Error('unexpected ' + path));
  });
  const user = userEvent.setup();
  render(<Counter ctx={ctx} open={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /MP-1/ }));
  expect(await screen.findByLabelText('كمية باراسيتامول')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'اختيار عميل للآجل' }));
  await user.click(await screen.findByRole('button', { name: 'عميل جديد' }));
  await user.type(screen.getByLabelText('الاسم الكامل'), 'سالم');
  await user.type(screen.getByLabelText('رقم الهاتف'), '7770001234');
  await user.type(screen.getByLabelText('ملاحظة التحقق الحضوري'), 'تحقق من الهوية بالبطاقة');
  await user.click(screen.getByRole('button', { name: 'إنشاء واختيار العميل' }));
  expect(await screen.findByText(/سالم · 1234/)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('كمية باراسيتامول').value).toBe('1');
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      '/branches/b/customers',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ displayName: 'سالم', expectedBranchId: 'b' }),
      }),
    ),
  );
});

const posted = {
  id: 's', sale_number: 'SAL-1', branch_id: 'b', source_type: 'pos', source_order_id: null,
  source_order_number: null, tax_minor: '0', delivery_fee_minor: '0', total_minor: '1000',
  currency_code: 'YER', currency_minor_scale: 2, customer_id: null, status: 'posted',
  invoiceId: null, created_at: '2026-12-23T08:00:00.000Z',
  lines: [{ id: 'l', unit_name: 'شريط', sku_snapshot: 'MP-1', product_name_snapshot: 'باراسيتامول',
    unit_price_minor: '500', line_total_minor: '1000', entered_quantity_numerator: '2',
    entered_quantity_denominator: '1' }],
};
it('shows the cash change before issuing and charges only the sale total', async () => {
  request.mockImplementation((path: string, options?: { method?: string }) => {
    if (path === '/sales/s?workspace=1') return Promise.resolve({ sale: posted });
    if (path === '/sales/checkout-options?workspace=1')
      return Promise.resolve({
        branchId: 'b',
        methods: [{ id: 'cash', name: 'نقدًا', type: 'cash', reference: 0, cash: 1 }],
        shifts: [{ id: 'h', name: 'وردية الصباح', currencyCode: 'YER' }],
      });
    if (path === '/sales/s/invoice' && options?.method === 'POST')
      return Promise.resolve({ result: { id: 's' } });
    return Promise.reject(new Error('unexpected ' + path));
  });
  const user = userEvent.setup();
  render(<Document id="s" ctx={{ ...ctx, permissions: ['sales.sale.read', 'finance.invoice.issue'] }} close={vi.fn()} />);
  await user.selectOptions(await screen.findByLabelText('طريقة التحصيل'), '0');
  const issue = screen.getByRole<HTMLButtonElement>('button', { name: 'تسجيل التحصيل وإصدار الفاتورة' });
  expect(issue.disabled).toBe(true);
  await user.type(screen.getByLabelText('المبلغ النقدي المستلم'), '15');
  // 10.00 total from 15.00 received.
  expect(screen.getByText('الباقي للعميل').closest('.till-sum')?.textContent).toContain('5.00 ر.ي');
  await user.click(screen.getByLabelText('أؤكد استلام كامل المبلغ بهذه الطريقة'));
  expect(issue.disabled).toBe(false);
  await user.click(issue);
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      '/sales/s/invoice',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          payments: [
            { paymentMethodId: 'cash', amountMinor: '1000', cashShiftId: 'h', externalReference: null },
          ],
        }),
      }),
    ),
  );
});
