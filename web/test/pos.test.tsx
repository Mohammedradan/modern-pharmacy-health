import { it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Pos } from '../src/pos/Pos';
import { Document } from '../src/pos/Document';
import {
  cartTotal,
  choose,
  choices,
  history,
  issue,
  draft,
  readDoc,
  closeShift,
  type Row,
  type Shift,
  type Sale,
  type Options,
} from '../src/pos/model';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const row: Row = {
  productId: 'p',
  productUnitId: 'u',
  unitName: 'علبة',
  name: 'صنف',
  currencyCode: 'YER',
  minorUnitScale: 2,
  amountMinor: '9007199254740993',
  quantity: '٢',
};
const sale: Sale = {
  id: 's',
  sale_number: 'SAL-1',
  branch_id: 'A',
  source_type: 'pos',
  source_order_id: null,
  source_order_number: null,
  tax_minor: '0',
  delivery_fee_minor: '0',
  total_minor: '500',
  currency_code: 'YER',
  currency_minor_scale: 2,
  customer_id: null,
  status: 'posted',
  invoiceId: null,
  created_at: '2026-01-01',
  lines: [
    {
      id: 'l',
      unit_name: 'علبة',
      sku_snapshot: 'P1',
      product_name_snapshot: 'صنف',
      unit_price_minor: '500',
      line_total_minor: '500',
      entered_quantity_numerator: '1',
      entered_quantity_denominator: '1',
    },
  ],
};
const options: Options = {
  branchId: 'A',
  methods: [
    { id: 'cash', name: 'نقدي', cash: 1, reference: 0, type: 'cash' },
    { id: 'bank', name: 'تحويل', cash: 0, reference: 0, type: 'bank_transfer' },
  ],
  shifts: [{ id: 'dollar', name: 'صندوق', currencyCode: 'USD' }],
};
const shift: Shift = {
  id: 'z',
  name: 'صندوق',
  currency: 'YER',
  scale: 2,
  expected: '500',
  opening: '0',
  openedAt: '2026-01-01',
};
it('sends only ids and safe whole quantities; preview never rounds minor units', () => {
  expect(cartTotal([row])).toBe('18014398509481986');
  expect(draft([row], null).body.lines).toEqual([
    { productId: 'p', productUnitId: 'u', quantityNumerator: 2 },
  ]);
  for (const quantity of ['0', '1.5', '9007199254740992', '-1'])
    expect(() => draft([{ ...row, quantity, amountMinor: '1' }], null)).toThrow();
});
it('restricts scanned items to the matching sellable unit and excludes prescription products', async () => {
  const product = { id: 'p', name: 'صنف', isActive: true, requiresPrescription: false };
  const data = {
    branchId: 'A',
    product,
    units: [{ id: 'u', validFrom: '2020-01-01', validTo: null, canSell: 1 }],
    prices: [row, { ...row, productUnitId: 'u2' }],
  };
  request
    .mockResolvedValueOnce(data)
    .mockResolvedValueOnce(data)
    .mockResolvedValueOnce({ ...data, product: { ...product, requiresPrescription: true } });
  expect((await choose('A', 'p', 'u')).length).toBe(1);
  await expect(choose('A', 'p', 'u2')).rejects.toThrow();
  await expect(choose('A', 'p')).rejects.toThrow();
});
it('requires explicit receipt confirmation and a bank reference; cash needs a matching shift', () => {
  const methods = choices(sale, options);
  expect(methods.map((m) => m.id)).toEqual(['bank']);
  expect(() => issue(sale, methods[0], 'ref', false)).toThrow();
  expect(() => issue(sale, methods[0], ' ', true)).toThrow();
  const [cash] = choices(sale, {
    ...options,
    shifts: [{ id: 'z', name: 'الرئيسي', currencyCode: 'YER' }],
  });
  expect(issue(sale, cash, '', true).body.payments).toMatchObject([
    { cashShiftId: 'z', paymentMethodId: 'cash', amountMinor: '500' },
  ]);
});
it('never creates an unpaid invoice by default or above available credit', () => {
  const customer = {
    id: 'c',
    name: 'عميل',
    available: '500',
    currency: 'YER',
    scale: 2,
    lastFour: null,
  };
  const selected = { ...sale, customer_id: 'c', creditCustomer: customer };
  expect(() => issue(sale, null, '', true)).toThrow();
  expect(() => issue({ ...selected, total_minor: '501' }, null, '', true)).toThrow();
  expect(issue(selected, null, '', true).body).toEqual({ payments: [] });
});
it('checks cash variance, authority, reason and reviewed balance', () => {
  expect(() => closeShift(shift, '4', 'فرق', false)).toThrow();
  expect(() => closeShift(shift, '4', ' ', true)).toThrow();
  expect(closeShift(shift, '٤٫٩٩', 'فرق جرد', true)).toMatchObject({
    variance: '-1',
    command: { body: { countedCashMinor: '499', expectedCashMinor: '500' } },
  });
});
it('rejects stale branch sales and mismatched document identities', async () => {
  request
    .mockResolvedValueOnce({ branchId: 'B', sales: [], hasMore: false })
    .mockResolvedValueOnce({ sale });
  await expect(history('A', '', '', 0)).rejects.toThrow(/الفرع/);
  await expect(readDoc('A', 'other')).rejects.toThrow(/متطابقة/);
});
it('limits a reader to the sales register', async () => {
  request.mockResolvedValue({ branchId: 'A', sales: [], hasMore: false });
  render(<Pos viewerId="user" branch="A" name="الفرع" permissions={['sales.sale.read']} />);
  await screen.findByText('لا توجد مبيعات مطابقة.');
  expect(screen.queryByText('بيع جديد')).toBeNull();
  expect(screen.queryByText('وردياتي')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
it('offers invoicing for a posted sale converted from an order', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const orderSale: Sale = {
    ...sale,
    source_type: 'order',
    source_order_id: 'o',
    source_order_number: 'ORD-7',
  };
  request
    .mockResolvedValueOnce({ sale: orderSale })
    .mockResolvedValue(options);
  render(
    <Document
      id="s"
      ctx={{
        viewerId: 'user',
        branch: 'A',
        name: 'الفرع',
        permissions: ['finance.invoice.issue'],
      }}
      close={() => {}}
    />,
  );
  await screen.findByLabelText('طريقة التحصيل');
  expect(screen.queryByText(/للعرض فقط/)).toBeNull();
  expect(screen.getByText(/ORD-7/)).toBeTruthy();
});
it('keeps order sales view-only without the invoice permission', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  request.mockResolvedValueOnce({
    sale: { ...sale, source_type: 'order', source_order_id: 'o', source_order_number: 'ORD-7' },
  });
  render(
    <Document
      id="s"
      ctx={{ viewerId: 'user', branch: 'A', name: 'الفرع', permissions: ['sales.sale.read'] }}
      close={() => {}}
    />,
  );
  await screen.findByText(/للعرض فقط/);
  expect(screen.queryByLabelText('طريقة التحصيل')).toBeNull();
});
it('does not issue a payment on post; an explicit retry reuses the same key', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({ sale: { ...sale, status: 'draft' } })
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ result: { id: 's' } })
    .mockResolvedValueOnce({ sale })
    .mockResolvedValueOnce(options);
  render(
    <Document
      id="s"
      ctx={{ viewerId: 'user', branch: 'A', name: 'الفرع', permissions: ['sales.sale.post', 'finance.invoice.issue'] }}
      close={() => {}}
    />,
  );
  await user.click(await screen.findByText('ترحيل البيع وخصم المخزون'));
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText('تأكيد الترحيل'));
  await screen.findByRole('alert');
  await user.click(screen.getByText('تأكيد الترحيل'));
  await screen.findByLabelText('طريقة التحصيل');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  expect(request.mock.calls[1]).toEqual(request.mock.calls[2]);
  expect(request.mock.calls[1][1].body.expectedBranchId).toBe('A');
  expect(screen.queryByText('طباعة الفاتورة')).toBeNull();
});
