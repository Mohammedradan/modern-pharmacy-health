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
it('lets the courier print a delivery waybill from the assignments screen without loading staff order detail', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  request.mockResolvedValue(queue);
  const user = userEvent.setup();
  render(<Dispatch mode="courier" branchId="B" branchName="الفرع" />);
  await user.click(await screen.findByRole('button', { name: 'طباعة بوليصة التسليم' }));
  expect(print).toHaveBeenCalled();
  expect(request.mock.calls.every((call) => !String(call[0]).includes('/orders/'))).toBe(true);
  const sheet = document.body.querySelector('.print-root');
  expect(sheet?.textContent).toContain('بوليصة تسليم');
  expect(sheet?.textContent).toContain('ORD-001');
  expect(sheet?.textContent).toContain('صنعاء');
  expect(sheet?.textContent).not.toContain('ملاحظة داخلية');
  print.mockRestore();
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

it('renders responsibility summary in staff queue and order details with acceptance note and actor log', async () => {
  const { OrderDialog } = await import('../src/dispatch/OrderDialog');
  const show = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const acceptedResponsibility = {
    accepted: true,
    awaitingApproval: false,
    rxPending: false,
    prescriptionApprovedBy: null,
    decisionBy: {
      userId: 'u-mgr',
      displayName: 'أحمد محمد',
      roleLabel: 'مدير الفرع',
      occurredAt: '2026-12-13T11:05:00Z',
      note: 'يرجى مراجعة الصيدلي قبل التسليم',
      autoAccepted: false,
    },
    completedBy: null,
    next: {
      stepCode: 'fulfillment_prepare',
      actionLabel: 'بدء تجهيز الطلب',
      roleLabel: 'صيدلي / مدير الفرع',
      permissionCode: 'fulfillment.dispatch',
      requiresApproval: false,
      people: [
        { userId: 'u-ph', displayName: 'خالد صالح', roleLabel: 'صيدلي' },
        { userId: 'u-mgr', displayName: 'أحمد محمد', roleLabel: 'مدير الفرع' },
      ],
      followUp: null,
    },
    afterAccept: null,
    noteSummary:
      'تمت الموافقة والقبول بواسطة: أحمد محمد (مدير الفرع) — المسؤول التالي عن الطلب: بدء تجهيز الطلب (خالد صالح (صيدلي)، أحمد محمد (مدير الفرع)).',
    queueSummary: 'تم القبول: أحمد محمد ← التالي: بدء التجهيز (خالد صالح، أحمد محمد)',
  };
  const acceptedOrder: Order = {
    ...order,
    status: 'accepted',
    delivery_notes: 'الاتصال قبل الوصول',
    responsibility: acceptedResponsibility,
    events: [
      {
        eventType: 'accepted',
        fromStatus: 'under_review',
        toStatus: 'accepted',
        reason: 'يرجى مراجعة الصيدلي قبل التسليم',
        actorName: 'أحمد محمد',
        actorRoleLabel: 'مدير الفرع',
        occurredAt: '2026-12-13T11:05:00Z',
      },
    ],
    fulfillment: {
      id: 'f',
      status: 'pending',
      deliveryMethod: 'delivery',
      courierUserId: null,
      courierName: null,
    },
  };
  try {
    request.mockResolvedValueOnce({
      ...queue,
      rows: [{ ...row, id: 'o', status: 'accepted', responsibility: acceptedResponsibility }],
      counts: { accepted: 1 },
      review: true,
      dispatch: true,
    });
    const user = userEvent.setup();
    const view = render(
      <Dispatch viewerId="u" mode="orders" branchId="B" branchName="الفرع" permissions={[]} />,
    );
    await screen.findByText('تم القبول: أحمد محمد ← التالي: بدء التجهيز (خالد صالح، أحمد محمد)');

    request.mockResolvedValueOnce({ order: acceptedOrder });
    render(
      <OrderDialog
        selection={{
          row: { ...row, id: 'o', status: 'accepted', responsibility: acceptedResponsibility },
          action: undefined,
        }}
        branchId="B"
        branchName="الفرع"
        rights={{ review: true, dispatch: true, sales: false }}
        canOpenPos={false}
        close={() => {}}
        refresh={() => {}}
      />,
    );
    const respCard = await screen.findByTestId('order-responsibility');
    expect(respCard.textContent).toContain('تمت الموافقة والقبول بواسطة');
    expect(respCard.textContent).toContain('أحمد محمد (مدير الفرع)');
    expect(respCard.textContent).toContain('بدء تجهيز الطلب');
    expect(respCard.textContent).toContain('خالد صالح');
    expect(screen.getByTestId('acceptance-note').textContent).toContain('يرجى مراجعة الصيدلي قبل التسليم');

    const noteCard = screen.getByTestId('order-note');
    expect(noteCard.textContent).toContain('المسؤول التالي عن الطلب: بدء تجهيز الطلب');
    expect(noteCard.textContent).toContain('ملاحظة العميل: الاتصال قبل الوصول');

    expect(screen.getAllByText('تمت الموافقة والقبول').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('بواسطة: أحمد محمد (مدير الفرع)')).toBeTruthy();
    view.unmount();
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = show;
    HTMLDialogElement.prototype.close = close;
  }
});

it('previews next responsible staff, submits optional acceptance note and announces next step on accept', async () => {
  const { OrderDialog } = await import('../src/dispatch/OrderDialog');
  const show = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const afterAccept = {
    actionLabel: 'بدء تجهيز الطلب',
    roleLabel: 'صيدلي / مدير الفرع',
    people: [
      { userId: 'u-ph', displayName: 'خالد صالح', roleLabel: 'صيدلي' },
      { userId: 'u-mgr', displayName: 'أحمد محمد', roleLabel: 'مدير الفرع' },
    ],
  };
  const pendingResp = {
    accepted: false,
    awaitingApproval: true,
    rxPending: false,
    prescriptionApprovedBy: null,
    decisionBy: null,
    completedBy: null,
    next: {
      stepCode: 'order_approval',
      actionLabel: 'الموافقة على الطلب وقبوله',
      roleLabel: 'مدير الفرع / المالك',
      permissionCode: 'orders.approve',
      requiresApproval: true,
      people: [{ userId: 'u-mgr', displayName: 'أحمد محمد', roleLabel: 'مدير الفرع' }],
      followUp: null,
    },
    afterAccept,
    noteSummary: 'المسؤول الحالي للموافقة: الموافقة على الطلب وقبوله — مدير الفرع / المالك (أحمد محمد (مدير الفرع)).',
    queueSummary: 'بانتظار الموافقة: أحمد محمد',
  };
  const underReviewOrder: Order = {
    ...order,
    id: 'o2',
    order_number: 'ORD-002',
    status: 'under_review',
    responsibility: pendingResp,
  };
  const acceptedAfter: Order = {
    ...underReviewOrder,
    status: 'accepted',
    responsibility: {
      ...pendingResp,
      accepted: true,
      awaitingApproval: false,
      decisionBy: {
        userId: 'u-mgr',
        displayName: 'أحمد محمد',
        roleLabel: 'مدير الفرع',
        occurredAt: '2026-12-13T11:10:00Z',
        note: 'ملاحظة داخلية',
        autoAccepted: false,
      },
      next: {
        stepCode: 'fulfillment_prepare',
        actionLabel: 'بدء تجهيز الطلب',
        roleLabel: 'صيدلي / مدير الفرع',
        permissionCode: 'fulfillment.dispatch',
        requiresApproval: false,
        people: afterAccept.people,
        followUp: null,
      },
      afterAccept: null,
      noteSummary: 'تمت الموافقة والقبول بواسطة: أحمد محمد (مدير الفرع) — المسؤول التالي عن الطلب: بدء تجهيز الطلب.',
      queueSummary: 'تم القبول: أحمد محمد ← التالي: بدء التجهيز (خالد صالح، أحمد محمد)',
    },
  };
  expect(command('accept', { ...row, id: 'o2' }, undefined, ' ملاحظة داخلية ', '').body).toEqual({
    note: 'ملاحظة داخلية',
  });

  try {
    request
      .mockResolvedValueOnce({ order: underReviewOrder })
      .mockResolvedValueOnce({ result: { status: 'accepted', responsibility: acceptedAfter.responsibility } })
      .mockResolvedValueOnce({ order: acceptedAfter });
    const user = userEvent.setup();
    const refresh = vi.fn();
    render(
      <OrderDialog
        selection={{ row: { ...row, id: 'o2', orderNumber: 'ORD-002', status: 'under_review', responsibility: pendingResp }, action: undefined }}
        branchId="B"
        branchName="الفرع"
        rights={{ review: true, approve: true, dispatch: true, sales: false }}
        canOpenPos={false}
        close={() => {}}
        refresh={refresh}
      />,
    );
    await user.click(await screen.findByRole('button', { name: 'قبول وحجز المخزون' }));
    const preview = await screen.findByTestId('accept-next-preview');
    expect(preview.textContent).toContain('بدء تجهيز الطلب');
    expect(preview.textContent).toContain('خالد صالح');
    expect(preview.textContent).toContain('صيدلي');
    await user.type(screen.getByRole('textbox', { name: 'ملاحظة القبول (اختياري)' }), 'ملاحظة داخلية');
    await user.click(screen.getByRole('button', { name: 'تأكيد العملية' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[1][0]).toBe('/orders/o2/accept');
    expect(request.mock.calls[1][1].body).toEqual({ expectedBranchId: 'B', note: 'ملاحظة داخلية' });
    expect(refresh.mock.calls[0][0]).toContain('المسؤول التالي: بدء تجهيز الطلب (خالد صالح، أحمد محمد)');
  } finally {
    cleanup();
    HTMLDialogElement.prototype.showModal = show;
    HTMLDialogElement.prototype.close = close;
  }
});

it('offers route-to-partner on eligible orders and posts the partner route request', async () => {
  const partnerRow = {
    ...row,
    id: 'o-route',
    status: 'under_review',
    deliveryMethod: 'pickup' as const,
    canDecide: true,
    approvalRequired: true,
    rxPending: false,
  };
  const routedOrder: Order = {
    ...order,
    id: 'o-route',
    order_number: 'ORD-007',
    status: 'under_review',
    approval_required: 1,
    approvalRequired: true,
    canDecide: true,
    partnerRouting: null,
    fulfillment: null,
  };
  const rights = { review: true, approve: true, dispatch: false, sales: false };
  const routable = { ...rights, routePartner: true, partnerRoutingEnabled: true };
  // Eligible only while routable, unclaimed by a live partner decision, and
  // only for viewers holding partner_requests.route on an enabled plan.
  expect(available(routedOrder, routable)).toEqual(['accept', 'reject', 'route-partner']);
  expect(available(routedOrder, rights)).not.toContain('route-partner');
  expect(available(routedOrder, { ...routable, partnerRoutingEnabled: false })).not.toContain('route-partner');
  expect(available({ ...routedOrder, status: 'accepted' }, routable)).not.toContain('route-partner');
  expect(
    available({ ...routedOrder, partnerRouting: { status: 'pending', expiresAt: '2026-12-23T14:00:00.000Z' } }, routable),
  ).not.toContain('route-partner');
  expect(
    available({ ...routedOrder, partnerRouting: { status: 'accepted', expiresAt: '2026-12-23T14:00:00.000Z' } }, routable),
  ).not.toContain('route-partner');
  expect(command('route-partner', partnerRow, routedOrder, '', 'pp-9')).toEqual({
    method: 'POST',
    path: '/partner/route',
    body: { sourceType: 'customer_order', sourceId: 'o-route', partnerProfileId: 'pp-9' },
  });
  expect(() => command('route-partner', partnerRow, routedOrder, '', '')).toThrow(/الشريكة/);

  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  request.mockImplementation(async (path: string) => {
    if (path.startsWith('/partner/routing-queue'))
      return { partners: [{ profileId: 'pp-1', businessName: 'صيدلية الشريك', areaText: 'صنعاء' }] };
    if (path.startsWith('/partner/route')) return { request: {} };
    if (path.startsWith('/orders/o-route')) return { order: routedOrder };
    return {
      ...queue,
      rows: [partnerRow],
      total: 1,
      counts: { under_review: 1 },
      review: true,
      approve: true,
      dispatch: false,
      partnerRoutingEnabled: true,
    };
  });
  const { OrderDialog } = await import('../src/dispatch/OrderDialog');
  const user = userEvent.setup();
  render(
    <OrderDialog
      selection={{ row: partnerRow, action: undefined }}
      branchId="B"
      branchName="الفرع"
      rights={routable}
      canOpenPos={false}
      close={() => {}}
      refresh={() => {}}
    />,
  );
  await user.click(await screen.findByRole('button', { name: 'تحويل إلى شريك' }));
  const select = await screen.findByRole('combobox', { name: 'الصيدلية الشريكة' });
  const confirm = screen.getByRole('button', { name: 'تأكيد العملية' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await user.selectOptions(select, 'pp-1');
  expect(confirm.disabled).toBe(false);
  await user.click(confirm);
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      '/partner/route',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          sourceType: 'customer_order',
          sourceId: 'o-route',
          partnerProfileId: 'pp-1',
        }),
      }),
    ),
  );
});
