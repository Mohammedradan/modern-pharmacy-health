import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  add,
  blocked,
  catalog,
  checkout,
  lines,
  money,
  formatDate,
  orderBody,
  price,
  rational,
  restore,
  save,
  step,
  start,
  total,
  type Branch,
  type Product,
  type Quote,
  type Shop,
  type Unit,
} from '../src/store/model';
import { Cart } from '../src/store/Cart';
import { History, Profile } from '../src/store/Customer';
const request = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => vi.fn());
const logout = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request, session, logout } }));
afterEach(() => {
  cleanup();
  request.mockReset();
  session.mockReset();
  sessionStorage.clear();
});
const branch: Branch = {
  id: 'b',
  name: 'فرع',
  pharmacyDisplayName: 'الصيدلية',
  pharmacyPhone: '',
  whatsappUrl: '',
  whatsappPhone: '',
  currencyCode: 'YER',
  minorUnitScale: 2,
  allowPickup: true,
  allowDelivery: true,
  showDemoBanner: false,
};
const customer = { id: 'c', viewerId: 'v', displayName: 'عميل', canOrder: true };
const shop: Shop = {
  branches: [branch],
  customer,
  settings: {
    pharmacyName: 'متجر',
    contactPhone: '',
    announcement: '',
    workingHours: '',
    ordersEnabled: true,
    maintenanceMode: false,
  },
};
const unit: Unit = {
  productUnitId: 'u',
  name: 'علبة',
  conversionNumerator: '2',
  conversionDenominator: '1',
  precisionPolicy: 'decimal',
  price: { amountMinor: '125', currencyCode: 'YER' },
  isAvailable: true,
};
const product: Product = {
  id: 'p',
  name: 'صنف',
  genericName: null,
  categoryName: null,
  requiresPrescription: true,
  units: [unit],
};
const items = add([], product, unit);
const quote: Quote = {
  branchId: 'b',
  currencyCode: 'YER',
  minorUnitScale: 2,
  lines: [
    {
      productId: 'p',
      productUnitId: 'u',
      unitName: 'علبة',
      productName: 'صنف',
      requiresPrescription: true,
      quantityNumerator: '1',
      quantityDenominator: '1',
      requestedBaseQuantity: '2',
      unitPriceMinor: '125',
      lineTotalMinor: '125',
      currencyCode: 'YER',
      available: true,
    },
  ],
  allAvailable: true,
  totalMinor: '125',
  taxMinor: '5',
  deliveryFeeMinor: '25',
  minimumOrderMinor: '100',
  ordersEnabled: true,
  maintenanceMode: false,
};
it('preserves Arabic decimals, exact base conversions and unit restrictions', () => {
  expect(rational('١٫٢٥')).toEqual({ quantityNumerator: '5', quantityDenominator: '4' });
  expect(step('2.500', 1)).toBe('3.500');
  expect(step('1.5', -1)).toBe('0.5');
  expect(step('0.5', -1)).toBe('0.5');
  expect(step('1', -1)).toBe('1');
  expect(lines([{ ...items[0], quantity: '٠٫٥' }])[0].quantityDenominator).toBe('2');
  for (const v of ['0', '-1', '1e3', '0.0000001', '0.1', '9223372036854775808'])
    expect(() => lines([{ ...items[0], quantity: v }])).toThrow();
  expect(() =>
    lines([{ ...items[0], quantity: '0.5', unit: { ...unit, precisionPolicy: 'integer' } }]),
  ).toThrow();
});
it('combines matching units only and refuses unavailable units or a 51st line', () => {
  expect(add(items, product, unit)[0].quantity).toBe('2');
  expect(add(items, product, { ...unit, productUnitId: 'u2' })).toHaveLength(2);
  expect(() => add(items, product, { ...unit, isAvailable: false })).toThrow();
  expect(() => add(Array(50).fill(items[0]), product, { ...unit, productUnitId: 'u2' })).toThrow();
});
it('keeps the customer storefront available to a multi-role user and exposes staff access separately', async () => {
  session.mockResolvedValue({
    authenticated: true,
    user: { id: 'v', roles: ['courier', 'customer'], permissions: ['customer.self.read', 'fulfillment.deliver.assigned'] },
  });
  request
    .mockResolvedValueOnce({ branches: [branch] })
    .mockResolvedValueOnce({ settings: { pharmacyName: 'متجر', announcement: null, workingHours: '', contactPhone: '', ordersEnabled: true, maintenanceMode: false } })
    .mockResolvedValueOnce({ viewerId: 'v', canOrder: true, customer: { id: 'c', displayName: 'عميل' } });

  const result = await start();
  expect(result.customer).toMatchObject({ id: 'c', viewerId: 'v', staffPortal: true });
  expect(request).toHaveBeenCalledTimes(3);
});

it('restores guest checkout but isolates a signed basket by account and enabled branch', () => {
  save('b', items, null);
  expect(restore(shop).items).toEqual(items);
  save('b', items, 'other');
  expect(restore(shop).items).toEqual([]);
  save('b', items, 'c');
  expect(restore({ ...shop, customer: null }).items).toEqual([]);
  save('elsewhere', items, null);
  expect(restore(shop).items).toEqual([]);
});
it('rejects mismatched catalog and quote identities and stale quantities', async () => {
  request.mockResolvedValueOnce({
    branch: { ...branch, id: 'another' },
    categories: [],
    products: [product],
    nextCursor: null,
  });
  await expect(catalog(branch, '', '', '', new AbortController().signal)).rejects.toThrow();
  for (const raw of [
    { viewerId: 'other', quote },
    { viewerId: 'v', quote: { ...quote, totalMinor: '2' } },
    { viewerId: 'v', quote: { ...quote, lines: [{ ...quote.lines[0], quantityNumerator: '2' }] } },
  ]) {
    request.mockResolvedValueOnce(raw);
    await expect(price(branch, items, 'v')).rejects.toThrow();
  }
});
it('enforces intake, minimum, permission, delivery and stock before review', () => {
  for (const patch of [
    { ordersEnabled: false },
    { maintenanceMode: true },
    { minimumOrderMinor: '126' },
    { allAvailable: false },
  ])
    expect(blocked({ ...quote, ...patch })).not.toBe('');
  expect(() => orderBody(branch, customer, quote, true, ['مدينة', ' ', 'شارع'], '')).toThrow();
  expect(() => orderBody({ ...branch, allowPickup: false }, customer, quote, false, [], '')).toThrow();
  expect(() => orderBody(branch, { ...customer, canOrder: false }, quote, false, [], '')).toThrow();
});
it('includes tax once, fees only for delivery and never transmits a pickup address', () => {
  expect(total(quote, false)).toBe('130');
  expect(total(quote, true)).toBe('155');
  expect(money('9007199254740993', 2, 'USD')).toBe('90,071,992,547,409.93 USD');
  const body = orderBody(branch, customer, quote, false, ['مدينة', 'حي', 'شارع'], '');
  expect(body.deliveryAddress).toBeNull();
  expect(body.expectedReview).toMatchObject({
    deliveryFeeMinor: '0',
    taxMinor: '5',
    customerId: 'c',
    lines: [{ requiresPrescription: true, quotedUnitPriceMinor: '125' }],
  });
});
it('retains the same key for an unconfirmed order and changes it after confirmed success', async () => {
  const send = checkout(),
    body = orderBody(branch, customer, quote, false, [], ''),
    order = {
      id: 'o',
      orderNumber: 'ORD-1',
      branchId: 'b',
      deliveryMethod: 'pickup',
      status: 'under_review',
    };
  request.mockResolvedValueOnce({ order: { ...order, branchId: 'x' } }).mockResolvedValue({ order });
  await expect(send(body)).rejects.toThrow();
  expect(await send(body)).toBe('ORD-1');
  await send(body);
  expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
  expect(request.mock.calls[2][1].idempotencyKey).not.toEqual(request.mock.calls[0][1].idempotencyKey);
});
it('never requests a quote for a guest and ignores a late response after changing quantities', async () => {
  let finish!: (v: unknown) => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({
      viewerId: 'v',
      quote: {
        ...quote,
        allAvailable: false,
        lines: [{ ...quote.lines[0], quantityNumerator: '2', lineTotalMinor: '250', available: false }],
        totalMinor: '250',
      },
    });
  const props = { branch, shop, items, submit: checkout(), update: vi.fn(), complete: vi.fn() };
  const view = render(<Cart {...props} shop={{ ...shop, customer: null }} />);
  expect(screen.queryByText('مراجعة الطلب')).toBeNull();
  expect(request).not.toHaveBeenCalled();
  view.rerender(<Cart {...props} />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  view.rerender(<Cart {...props} items={add(items, product, unit)} />);
  await screen.findByText('الكمية غير متوفرة');
  finish({ viewerId: 'v', quote });
  await waitFor(() => expect(screen.getByText('مراجعة الطلب').hasAttribute('disabled')).toBe(true));
});
it('opens a separate review with the prescription notice, sending only on explicit confirmation', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const user = userEvent.setup(),
    complete = vi.fn();
  request
    .mockResolvedValueOnce({ viewerId: 'v', quote })
    .mockResolvedValueOnce({
      order: {
        id: 'o',
        orderNumber: 'ORD-1',
        branchId: 'b',
        deliveryMethod: 'pickup',
        status: 'under_review',
      },
    });
  render(
    <Cart
      shop={shop}
      items={items}
      update={() => {}}
      complete={complete}
      submit={checkout()}
      branch={branch}
    />,
  );
  await screen.findByText('الإجمالي التقديري');
  await user.click(screen.getByText('مراجعة الطلب'));
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/يلزم إرفاق الوصفة/)).toBeTruthy();
  await user.click(screen.getByText('إرسال الطلب للصيدلية'));
  expect(complete).toHaveBeenCalledWith('ORD-1', true);
});


it('formats customer order dates in Arabic with Western digits and rejects invalid dates', () => {
  const formatted = formatDate('2026-12-17T12:30:00.000Z');
  expect(formatted).toMatch(/[0-9]/);
  expect(formatted).not.toMatch(/[٠-٩]/);
  expect(formatDate('not-a-date')).toBe('—');
});

it('offers an undo banner that restores a removed cart line at its original position', async () => {
  const user = userEvent.setup();
  const secondUnit: Unit = { ...unit, productUnitId: 'u2', name: 'شريط' };
  const secondProduct: Product = { ...product, id: 'p2', name: 'مسكن', requiresPrescription: false, units: [secondUnit] };
  const initialItems = add(add([], product, unit), secondProduct, secondUnit);
  let currentItems = initialItems;
  const update = vi.fn((next: typeof initialItems) => {
    currentItems = next;
  });
  request.mockResolvedValue({ viewerId: 'v', quote });
  const renderCart = () => (
    <Cart
      shop={{ ...shop, customer: null }}
      items={currentItems}
      update={update}
      complete={vi.fn()}
      submit={checkout()}
      branch={branch}
    />
  );
  const view = render(renderCart());
  await user.click(screen.getByRole('button', { name: 'حذف صنف' }));
  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0][0]).toHaveLength(1);
  expect(update.mock.calls[0][0][0].productId).toBe('p2');
  view.rerender(renderCart());
  const undoButton = screen.getByRole('button', { name: 'تراجع' });
  expect(screen.getByRole('status').textContent).toContain('تمت إزالة');
  await user.click(undoButton);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[1][0]).toHaveLength(2);
  expect(update.mock.calls[1][0][0].productId).toBe('p');
  expect(update.mock.calls[1][0][1].productId).toBe('p2');
  view.rerender(renderCart());
  expect(screen.queryByRole('button', { name: 'تراجع' })).toBeNull();
});

it('asks for confirmation before logging out a storefront customer account', async () => {
  const user = userEvent.setup();
  logout.mockResolvedValue(undefined);
  request.mockResolvedValueOnce({ viewerId: 'v', addresses: [] });
  render(<Profile customer={customer} />);
  await screen.findByText('عناوين التوصيل المحفوظة');
  await user.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));
  const confirmDialog = screen.getByRole('alertdialog', { name: 'تأكيد تسجيل الخروج' });
  expect(logout).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'إلغاء' }));
  expect(logout).not.toHaveBeenCalled();
  expect(confirmDialog).toBeTruthy();
});

it('displays customer-safe order status notes in history without exposing staff names', async () => {
  request.mockResolvedValueOnce({
    viewerId: 'v',
    orders: [
      {
        id: 'o-acc',
        orderNumber: 'ORD-101',
        status: 'accepted',
        branchId: 'b',
        branchName: 'الفرع الرئيسي',
        deliveryMethod: 'pickup',
        approvalRequired: true,
        submittedAt: '2026-12-17T10:00:00.000Z',
      },
      {
        id: 'o-rej',
        orderNumber: 'ORD-102',
        status: 'rejected',
        branchId: 'b',
        branchName: 'الفرع الرئيسي',
        deliveryMethod: 'delivery',
        approvalRequired: true,
        rejectionReason: 'غير متوفر حاليًا',
        submittedAt: '2026-12-17T09:00:00.000Z',
      },
    ],
  });
  render(<History customer={customer} />);
  await screen.findByText('ORD-101');
  expect(screen.getByText('تم قبول الطلب من الصيدلية — جارٍ التجهيز.')).toBeTruthy();
  expect(screen.getByText('سبب الرفض: غير متوفر حاليًا')).toBeTruthy();
  expect(document.body.textContent).not.toContain('أحمد محمد');
  expect(document.body.textContent).not.toContain('خالد صالح');
});
