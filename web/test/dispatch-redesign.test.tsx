import { it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dispatch } from '../src/dispatch/Dispatch';
import { OrderDialog } from '../src/dispatch/OrderDialog';
import { dangerActions, staffCards, courierCards, type Order } from '../src/dispatch/model';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));

afterEach(() => {
  cleanup();
  request.mockReset();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

const baseRow = {
  id: 'o-1',
  orderNumber: 'ORD-100',
  contactName: 'عميل',
  contactPhone: '777123456',
  status: 'needs_revalidation' as const,
  deliveryMethod: 'delivery' as const,
  sortAt: '2026-12-13T11:00:00Z',
  partnerWholesale: true,
  partnerReturnBadge: 'حوّل من شريك رفض' as const,
};

const baseOrder: Order = {
  id: 'o-1',
  order_number: 'ORD-100',
  status: 'needs_revalidation',
  branch_id: 'B',
  contact_name: 'عميل',
  contact_phone: '777123456',
  delivery_method: 'delivery',
  submitted_at: '2026-12-13T11:00:00Z',
  delivery_address: 'صنعاء',
  delivery_notes: null,
  scale: 2,
  handoverReady: false,
  hold: null,
  sale: null,
  lines: [
    {
      id: 'l-1',
      name: 'دواء',
      sku: 'SKU-1',
      unit: 'علبة',
      enteredQuantityNumerator: '2',
      enteredQuantityDenominator: '1',
      quotedUnitPriceMinor: '1500',
      currencyCode: 'YER',
      requiresPrescription: false,
    },
  ],
  events: [
    {
      eventType: 'needs_revalidation',
      toStatus: 'needs_revalidation',
      reason: 'انتهى الحجز',
      occurredAt: '2026-12-13T11:30:00Z',
      actorName: 'أحمد محمد',
      actorRoleLabel: 'مدير الفرع',
    },
  ],
  fulfillment: null,
  partnerReturnBadge: 'حوّل من شريك رفض',
};

it('defines six staff status cards including needs_revalidation, and three isolated courier cards', () => {
  expect(staffCards.map((card) => card.key)).toEqual([
    '', 'under_review', 'needs_revalidation', 'ready', 'dispatched', 'delivery_failed',
  ]);
  expect(courierCards.map((card) => card.key)).toEqual(['', 'dispatched', 'ready']);
  expect(dangerActions).toEqual(['reject', 'fail', 'cancel']);
});

it('surfaces the server needs_revalidation counter as an interactive card and shows partnerWholesale', async () => {
  const user = userEvent.setup();
  request.mockResolvedValue({
    branchId: 'B',
    pageSize: 12,
    rows: [baseRow],
    total: 1,
    counts: { needs_revalidation: 1, under_review: 0, ready: 0, dispatched: 0, delivery_failed: 0 },
    review: true,
    approve: true,
    dispatch: true,
  });
  render(<Dispatch viewerId="u" mode="orders" branchId="B" branchName="الفرع" />);
  const card = await screen.findByRole('button', { name: /يتطلب إعادة تحقق/ });
  expect(card.textContent).toContain('1');
  expect(screen.getByTestId('partner-wholesale-badge').textContent).toContain('جملة شريك');
  expect(screen.getByText('حوّل من شريك رفض')).toBeTruthy();
  await user.click(card);
  await waitFor(() =>
    expect(request.mock.calls.some(([path]) => String(path).includes('status=needs_revalidation'))).toBe(true),
  );
});

it('keeps revalidate outside the danger zone and destructive confirmations inline', async () => {
  const user = userEvent.setup();
  const rights = { review: true, approve: true, dispatch: true, sales: false };
  const props = {
    branchId: 'B',
    branchName: 'الفرع',
    rights,
    canOpenPos: false,
    close: () => {},
    refresh: () => {},
  };

  // Recovery action on needs_revalidation: no danger zone at all.
  request.mockResolvedValueOnce({ order: baseOrder });
  const recovery = render(
    <OrderDialog selection={{ row: baseRow, action: undefined }} {...props} />,
  );
  expect(await screen.findByRole('button', { name: 'إعادة للمراجعة' })).toBeTruthy();
  expect(screen.queryByTestId('danger-zone')).toBeNull();
  recovery.unmount();

  // Destructive action on under_review: danger zone holds only reject/fail.
  request.mockResolvedValueOnce({ order: { ...baseOrder, status: 'under_review' } });
  render(
    <OrderDialog
      selection={{ row: { ...baseRow, status: 'under_review', partnerReturnBadge: null }, action: undefined }}
      {...props}
    />,
  );
  const danger = await screen.findByTestId('danger-zone');
  expect(danger.textContent).toContain('رفض الطلب');
  expect(danger.textContent).not.toContain('إعادة للمراجعة');
  await user.click(screen.getByRole('button', { name: 'رفض الطلب' }));
  expect(screen.getByTestId('danger-zone').textContent).toContain('السبب');
  const cancel = screen.getByRole('button', { name: 'إلغاء' });
  expect(document.activeElement).toBe(cancel);
  // Inline confirmation only: no second modal dialog is opened.
  expect(document.querySelectorAll('dialog[open]')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'تأكيد العملية' })).toBeTruthy();
});

it('shows partnerWholesale and the visual timeline inside OrderDialog details', async () => {
  request.mockResolvedValue({ order: baseOrder });
  render(
    <OrderDialog
      selection={{ row: baseRow, action: undefined }}
      branchId="B"
      branchName="الفرع"
      rights={{ review: true, dispatch: false, sales: false }}
      canOpenPos={false}
      close={() => {}}
      refresh={() => {}}
    />,
  );
  expect(await screen.findByTestId('partner-wholesale-badge')).toBeTruthy();
  expect(screen.getByText('جملة شريك: طُلب عبر كتالوج الصيدلية الشريكة.')).toBeTruthy();
  expect(screen.getAllByText('15.00 ر.ي').length).toBeGreaterThan(0);
  expect(screen.getByText('بواسطة: أحمد محمد (مدير الفرع)')).toBeTruthy();
  expect(document.querySelector('.dispatch-timeline-list')).toBeTruthy();
});

it('does not leak staff status cards or counters into courier assignments', async () => {
  request.mockResolvedValue({
    branchId: 'B',
    pageSize: 12,
    rows: [{ ...baseRow, status: 'dispatched' }],
    total: 1,
    counts: { dispatched: 1 },
    review: false,
    dispatch: false,
  });
  render(<Dispatch mode="courier" branchId="B" branchName="الفرع" />);
  await screen.findByText('ORD-100');
  expect(screen.getByRole('button', { name: /مهامي/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /يتطلب إعادة تحقق/ })).toBeNull();
  expect(screen.queryByText(/قيد المراجعة/)).toBeNull();
});
