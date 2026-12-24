import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { available, command, message, quantity, readQueue, readOrder, type Order } from '../src/dispatch/model';
import { Dispatch } from '../src/dispatch/Dispatch';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const rights = { review: true, dispatch: true, sales: false };
const row = {
  id: 'f',
  orderNumber: 'ORD-001',
  contactName: 'عميل',
  contactPhone: '777123456',
  status: 'dispatched',
  deliveryMethod: 'delivery' as const,
  address: 'صنعاء',
  sortAt: '2026-12-13T11:00:00Z',
};
const queue = {
  branchId: 'B',
  rows: [row],
  total: 1,
  pageSize: 12,
  counts: { dispatched: 1 },
  review: false,
  dispatch: false,
};
const order: Order = {
  id: 'o',
  status: 'ready',
  branch_id: 'B',
  order_number: 'ORD-001',
  contact_name: 'عميل',
  contact_phone: null,
  delivery_method: 'delivery',
  submitted_at: row.sortAt,
  delivery_address: 'صنعاء',
  delivery_notes: null,
  scale: 2,
  handoverReady: false,
  hold: null,
  sale: null,
  lines: [],
  events: [],
  fulfillment: {
    id: 'f',
    status: 'ready',
    deliveryMethod: 'delivery',
    courierUserId: null,
    courierName: null,
  },
};
it('separates review from preparation and checks matching fulfillment state', () => {
  expect(available({ ...order, status: 'under_review' }, { ...rights, review: false })).toEqual([]);
  expect(available({ ...order, status: 'under_review' }, { ...rights, dispatch: false })).toEqual([
    'accept',
    'reject',
  ]);
  expect(available({ ...order, status: 'accepted' }, rights)).toEqual([]);
  expect(available(order, { ...rights, dispatch: false })).toEqual([]);
  expect(available(order, rights)).toEqual(['assign-courier']);
});
it('offers sale conversion only to authorized staff on unsettled ready orders', () => {
  const sales = { ...rights, sales: true };
  expect(available(order, sales)).toEqual(['convert-to-sale', 'assign-courier']);
  expect(available(order, rights)).toEqual(['assign-courier']);
  const dispatched = {
    ...order,
    handoverReady: true,
    fulfillment: { ...order.fulfillment!, courierUserId: 'u' },
  };
  expect(available(dispatched, sales)).toEqual(['dispatch', 'assign-courier']);
  const converted = {
    ...order,
    sale: {
      id: 's',
      saleNumber: 'SAL-1',
      saleStatus: 'posted',
      invoiceId: null,
      invoiceStatus: null,
      settlementStatus: null,
    },
  };
  expect(available(converted, sales)).toEqual(['assign-courier']);
  expect(command('convert-to-sale', { ...row, id: 'o' }, order, '', '').path).toBe(
    '/orders/o/convert-to-sale',
  );
});
it('requires settlement and assignment for dispatch, but no courier for collection', () => {
  const assigned = { ...order, fulfillment: { ...order.fulfillment!, courierUserId: 'u' } };
  expect(available(assigned, rights)).not.toContain('dispatch');
  expect(available({ ...assigned, handoverReady: true }, rights)).toContain('dispatch');
  const pickup: Order = {
    ...order,
    delivery_method: 'pickup',
    fulfillment: { ...order.fulfillment!, deliveryMethod: 'pickup' },
  };
  expect(available(pickup, rights)).toEqual([]);
  expect(available({ ...pickup, handoverReady: true }, rights)).toEqual(['collect']);
});
it('rejects stale branches, wrong resources and malformed rows', async () => {
  request
    .mockResolvedValueOnce(queue)
    .mockResolvedValueOnce({ order })
    .mockResolvedValueOnce({ ...queue, rows: [{}] });
  const f = { method: '', status: '', search: '', page: 1 };
  await expect(readQueue('other', true, f)).rejects.toThrow(/الفرع/);
  await expect(readOrder('B', 'wrong')).rejects.toThrow();
  await expect(readQueue('B', true, f)).rejects.toThrow();
});
it('uses the correct resource, validates reasons and keeps fractional quantities exact', () => {
  expect(command('prepare', { ...row, id: 'o' }, order, '', '').path).toBe('/fulfillments/f/prepare');
  expect(command('reject', { ...row, id: 'o' }, order, ' مكرر ', '').body).toEqual({ reason: 'مكرر' });
  expect(() => command('fail', row, undefined, '  س ', '')).toThrow();
  expect(() => command('assign-courier', row, order, '', '')).toThrow();
  expect(quantity('9007199254740993', '7')).toBe('9007199254740993/7');
});
it('shows waiting assignments without delivery actions or staff requests', async () => {
  request.mockResolvedValue({ ...queue, rows: [{ ...row, status: 'ready' }], counts: { ready: 1 } });
  render(<Dispatch mode="courier" branchId="B" branchName="الفرع" />);
  await screen.findByText('ORD-001');
  expect(screen.queryByText('تأكيد التسليم')).toBeNull();
  expect(request.mock.calls[0][0]).toMatch(/^\/courier\/assignments/);
  expect(request).toHaveBeenCalledTimes(1);
});
it('confirms failure explicitly, retrying the same action with one key', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  request
    .mockResolvedValueOnce(queue)
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValue({ ...queue, rows: [], total: 0, counts: {} });
  const user = userEvent.setup();
  render(<Dispatch mode="courier" branchId="B" branchName="الفرع" />);
  await user.click(await screen.findByText('تعذّر التسليم'));
  await user.type(screen.getByRole('textbox'), 'العنوان غير صحيح');
  expect(request).toHaveBeenCalledTimes(1);
  await user.click(screen.getByText('تأكيد العملية'));
  await screen.findByRole('alert');
  await user.click(screen.getByText('تأكيد العملية'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  expect(request.mock.calls[1]).toEqual(request.mock.calls[2]);
  expect(request.mock.calls[1][0]).toBe('/fulfillments/f/fail');
  expect(request.mock.calls[1][1].body).toEqual({ reason: 'العنوان غير صحيح', expectedBranchId: 'B' });
});

it('surfaces accept/reject quick actions, prescription flag and partner return badge on staff queue rows', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const manual = {
    ...row,
    id: 'o1',
    status: 'under_review',
    deliveryMethod: 'pickup' as const,
    rxPending: true,
    approvalRequired: true,
    canDecide: true,
    partnerReturnBadge: 'حوّل من شريك رفض' as const,
  };
  const pharmacistRx = {
    ...row,
    id: 'o2',
    status: 'under_review',
    deliveryMethod: 'pickup' as const,
    rxPending: true,
    approvalRequired: false,
    canDecide: false,
  };
  request
    .mockResolvedValueOnce({
      ...queue,
      rows: [manual, pharmacistRx],
      total: 2,
      counts: { under_review: 2 },
      review: true,
      approve: true,
      dispatch: true,
    })
    .mockResolvedValueOnce({ result: {} })
    .mockResolvedValue({ ...queue, rows: [], total: 0, counts: {} });
  const user = userEvent.setup();
  render(<Dispatch viewerId="u" mode="orders" branchId="B" branchName="الفرع" permissions={[]} />);
  await screen.findAllByText('وصفة بانتظار الاعتماد');
  expect(screen.getByText('حوّل من شريك رفض')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'مراجعة' })).toBeNull();
  const acceptButtons = screen.getAllByRole('button', { name: 'قبول' });
  expect(acceptButtons).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'رفض' })).toHaveLength(1);
  await user.click(acceptButtons[0]!);
  await user.click(await screen.findByText('تأكيد العملية'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[1][0]).toBe('/orders/o1/accept');
});

it('distinguishes an empty branch queue from empty filtered results and can reset filters', async () => {
  request.mockResolvedValue({ ...queue, rows: [], total: 0, counts: {} });
  const user = userEvent.setup();
  render(<Dispatch viewerId="u" mode="orders" branchId="B" branchName="الفرع" />);
  await screen.findByText('لا توجد طلبات في هذا الفرع حاليًا.');
  expect(screen.queryByRole('button', { name: 'إعادة ضبط التصفية' })).toBeNull();

  await user.type(screen.getByRole('searchbox', { name: 'بحث في الطلبات' }), 'دواء غير موجود');
  await screen.findByText('لا توجد طلبات تطابق البحث أو التصفية الحالية.');
  await user.click(screen.getByRole('button', { name: 'إعادة ضبط التصفية' }));
  await screen.findByText('لا توجد طلبات في هذا الفرع حاليًا.');
});

it('explains why courier assignment is disabled and enables confirmation only after a choice', async () => {
  const { OrderDialog } = await import('../src/dispatch/OrderDialog');
  const show = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  request.mockImplementation(async (path) => path.startsWith('/orders/')
    ? { order }
    : { branchId: 'B', couriers: [{ id: 'courier-1', displayName: 'مندوب', phone: null }] });
  try {
    const user = userEvent.setup();
    render(<OrderDialog selection={{ row: { ...row, id: 'o' }, action: undefined }} branchId="B" branchName="الفرع" rights={rights} canOpenPos={false} close={() => {}} refresh={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'إسناد المندوب' }));
    const select = await screen.findByRole('combobox', { name: 'المندوب' });
    const confirm = screen.getByRole('button', { name: 'تأكيد العملية' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText('اختر مندوبًا لتفعيل تأكيد العملية.')).toBeTruthy();
    await user.selectOptions(select, 'courier-1');
    expect(confirm.disabled).toBe(false);
    expect(screen.queryByText('اختر مندوبًا لتفعيل تأكيد العملية.')).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = show;
    HTMLDialogElement.prototype.close = close;
  }
});
it('shows which item is short when an order cannot be reserved', () => {
  const conflict = (text: string) => ({ status: 409, code: 'INSUFFICIENT_STOCK', message: text, details: null });
  expect(message(conflict('المخزون غير كافٍ من «دواء»: المتاح 2 علبة والمطلوب 5 علبة.'))).toMatch(/«دواء»: المتاح 2/);
  expect(message(conflict('Insufficient eligible stock'))).toBe('لا يتوفر مخزون صالح يكفي لحجز الطلب.');
});

it('highlights waiting orders exceeding two hours with the overdue badge class', async () => {
  const overdueRow = {
    ...row,
    id: 'o-late',
    status: 'submitted',
    waitingSince: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
  };
  request.mockResolvedValueOnce({
    ...queue,
    rows: [overdueRow],
    total: 1,
    counts: { submitted: 1 },
    review: true,
    approve: false,
    dispatch: false,
  });
  render(<Dispatch viewerId="u" mode="orders" branchId="B" branchName="الفرع" permissions={[]} />);
  await screen.findByText('ORD-001');
  const badge = document.querySelector('.dispatch-waiting-badge.is-overdue');
  expect(badge).toBeTruthy();
  expect(badge?.textContent).toMatch(/منذ/);
});
