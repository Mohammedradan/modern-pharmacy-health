import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
import { TreatmentReviewWorkspace } from '../src/care/TreatmentReviewWorkspace';

const treatment: Record<string, unknown> = {
  id: 'treatment-1', requestType: 'symptom_consultation', status: 'under_review', customerName: 'عميل اختبار',
  createdAt: '2026-12-23T08:00:00.000Z', updatedAt: '2026-12-23T08:00:00.000Z', unreadMessages: 0, quote: null, attachment: null, messages: [],
};
const staff = {
  name: 'صيدلي اختبار', role: 'صيدلي', viewerId: 'viewer-1', activeBranchId: 'branch-1',
  branches: [{ id: 'branch-1', name: 'فرع الاختبار', code: 'T1' }], pages: [], data: null,
  permissions: ['treatment_requests.read', 'treatment_requests.review'],
  canAdjust: false, canAddProduct: false, canPrice: false, canPublish: false,
};
const rejections = () => request.mock.calls.filter(([path]) => String(path).endsWith('/reject'));

let current = treatment;
beforeEach(() => {
  current = treatment;
  request.mockImplementation(async (path: string) =>
    path.includes('/treatment-requests/treatment-1') ? { request: current, messages: [] }
      : path.startsWith('/treatment-requests') ? { requests: [current], summary: { total: 1 } }
        : { items: [], products: [], messages: [] });
});
afterEach(() => {
  cleanup();
  request.mockReset();
});

it('confirms a treatment rejection in the shared destructive dialog that starts on cancel', async () => {
  const user = userEvent.setup();
  render(<TreatmentReviewWorkspace staff={staff} />);
  await user.click((await screen.findAllByText('عميل اختبار'))[0]!);
  const reject = await screen.findByRole('button', { name: 'رفض الطلب' });
  await user.click(reject);
  const reason = screen.getByPlaceholderText<HTMLTextAreaElement>(/سبب الرفض/);
  await user.type(reason, 'الوصفة غير مقروءة');
  await user.click(reject);

  const dialog = await screen.findByRole('alertdialog', { name: 'رفض طلب العلاج' });
  expect(dialog.classList.contains('ui-dialog')).toBe(true);
  const buttons = within(dialog).getAllByRole('button');
  expect(buttons.map((button) => button.textContent)).toEqual(['تأكيد الرفض', 'إلغاء']);
  expect(buttons[0]!.classList.contains('negative')).toBe(true);
  expect(document.activeElement).toBe(buttons[1]);

  // A stray Enter lands on cancel: nothing is sent and the typed reason stays.
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(rejections()).toHaveLength(0);
  expect(reason.value).toBe('الوصفة غير مقروءة');

  await user.click(reject);
  await user.click(await screen.findByRole('button', { name: 'تأكيد الرفض' }));
  await waitFor(() => expect(rejections()).toHaveLength(1));
  expect(rejections()[0]![1]).toMatchObject({ method: 'POST', body: { reason: 'الوصفة غير مقروءة' } });
});

const quoted = {
  ...treatment, currencyCode: 'YER', quotedTotalMinor: '130000', pharmacistNotes: 'بعد الأكل', usageInstructions: null,
  items: [{ productId: 'p1', productUnitId: 'u1', name: 'صنف محفوظ', sku: 'MP-1', unitPriceMinor: '65000', lineTotalMinor: '130000',
    quantityNumerator: '2', quantityDenominator: '1', isAlternative: true, dosageNote: 'حبة يوميًا' }],
};
const actions = /إرسال التسعيرة|طلب توضيح من المريض|رفض الطلب|حذف|يرجى/;

it.each(['rejected', 'cancelled', 'converted_to_order'])('shows a %s request as a read-only record without actions', async (status) => {
  current = { ...quoted, status };
  const user = userEvent.setup();
  const ui = render(<TreatmentReviewWorkspace staff={staff} />);
  await user.click((await screen.findAllByText('عميل اختبار'))[0]!);
  const panel = await waitFor(() => {
    const found = ui.container.querySelector<HTMLElement>('#tr-panel-pricing');
    expect(found).not.toBeNull();
    return found!;
  });
  expect(panel.querySelectorAll('button, input, textarea')).toHaveLength(0);
  expect(screen.queryAllByRole('button', { name: actions, hidden: true })).toHaveLength(0);
  expect(panel.textContent).toContain('صنف محفوظ');
  expect(panel.textContent).toContain('الكمية: 2');
  expect(panel.textContent).toContain('1300.00 ريال يمني');
  expect(panel.textContent).toContain('ملاحظات الصيدلي: بعد الأكل');
});

it('keeps every pricing action on an open request', async () => {
  current = quoted;
  const user = userEvent.setup();
  render(<TreatmentReviewWorkspace staff={staff} />);
  await user.click((await screen.findAllByText('عميل اختبار'))[0]!);
  for (const name of ['إرسال التسعيرة للمريض', 'طلب توضيح من المريض', 'رفض الطلب', 'حذف'])
    expect(await screen.findByRole('button', { name })).toBeTruthy();
});
