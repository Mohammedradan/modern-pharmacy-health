import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Editor } from '../src/purchasing/Editor';
import { Supply } from '../src/purchasing/Supply';
import { draftAge, receiptImpact, type Receipt, type Receiving } from '../src/purchasing/model';

const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});

const line = (id: string, quantity: string, rejected: string, cost: string) => ({
  id, name: 'صنف ' + id, sku: 'SKU-' + id, location: 'MAIN', batch: 'B-' + id,
  expiry: '2027-06-01', quantity, rejected, cost,
});
const draft: Receipt = {
  id: 'r1', number: 'DEMO-PENDING-GR', source: 'supplier', reference: 'PO-77',
  receivedAt: '2026-12-24T08:00:00.000Z', status: 'draft',
  lines: [line('a', '10', '1', '1500000'), line('b', '4', '0', '2500000')],
};
const stock: Receiving = {
  branchId: 'A',
  locations: [{ id: 'loc', name: 'المخزن', code: 'MAIN' }],
  currency: { code: 'YER', minorUnitScale: 2 },
  quarantine: true,
  expiryAlertDays: 90,
  receipts: [draft],
};

it('expresses draft age in days and hours without ever going negative', () => {
  const now = new Date('2026-12-27T20:00:00.000Z');
  expect(draftAge('2026-12-27T19:30:00.000Z', now)).toMatchObject({ hours: 0, days: 0, label: 'أقل من ساعة', stale: false });
  expect(draftAge('2026-12-27T18:00:00.000Z', now).label).toBe('ساعتان');
  expect(draftAge('2026-12-27T16:00:00.000Z', now).label).toBe('4 ساعات');
  expect(draftAge('2026-12-24T08:00:00.000Z', now)).toMatchObject({ days: 3, stale: true });
  expect(draftAge('2026-12-24T08:00:00.000Z', now).label).toBe('3 أيام و12 ساعة');
  expect(draftAge('2026-12-25T20:00:00.000Z', now).label).toBe('يومان');
  expect(draftAge('2026-12-26T20:00:00.000Z', now).label).toBe('يوم واحد');
  expect(draftAge('2026-12-20T20:00:00.000Z', now).label).toBe('7 أيام');
  expect(draftAge('2026-12-10T20:00:00.000Z', now).label).toBe('17 يومًا');
  expect(draftAge('2026-12-10T20:00:00.000Z', now).stale).toBe(true);
  expect(draftAge('not-a-date', now).label).toBe('تاريخ غير معروف');
  // A clock skew must not claim a draft waited a negative number of hours.
  expect(draftAge('2026-12-28T20:00:00.000Z', now)).toMatchObject({ hours: 0, stale: false });
});

it('values a receipt by accepted quantity and reports the stock effect', () => {
  const impact = receiptImpact(draft, 2);
  expect(impact.lines).toBe(2);
  expect(impact.acceptedBase).toBe(13n); // (10 - 1) + 4
  expect(impact.rejectedBase).toBe(1n);
  // unit costs 1500000/1e6 = 1.50 and 2500000/1e6 = 2.50 in minor units
  expect(impact.valueMinor).toBe(9n * 150n + 4n * 250n);
});

it('surfaces pending drafts above the register with their age', async () => {
  const user = userEvent.setup();
  request.mockImplementation((path: string) => {
    if (path === '/inventory/receiving-context?workspace=1') return Promise.resolve(stock);
    if (path === '/purchase-receipts?workspace=1') return Promise.resolve({ branchId: 'A', currency: { code: 'YER', scale: 2 }, receipts: [] });
    return Promise.reject(new Error('unexpected ' + path));
  });
  render(
    <Supply mode="receiving" branchId="A" branchName="الفرع الرئيسي"
      permissions={['inventory.read', 'inventory.receipt.post', 'purchasing.invoice.post']} />,
  );
  const pending = await screen.findByRole('region', { name: 'مسودات الاستلام المعلقة' });
  expect(pending.textContent).toContain('DEMO-PENDING-GR');
  expect(pending.textContent).toContain('عمر المسودة');
  expect(pending.textContent).toMatch(/(أيام|يوم|ساعة|ساعات)/);

  await user.click(within(pending).getByRole('button', { name: 'متابعة السند' }));
  expect(await screen.findByRole('dialog', { name: 'تفاصيل السند' })).toBeTruthy();
});

it('shows the stock and money summary before the post is confirmed', async () => {
  const user = userEvent.setup();
  request.mockResolvedValueOnce({ result: { id: 'r1' } });
  render(
    <Editor branch="A" name="الفرع الرئيسي" stock={stock} task={{ kind: 'receipt', receipt: draft }}
      can={() => true} close={vi.fn()} saved={vi.fn()} />,
  );
  await user.click(screen.getByRole('button', { name: 'ترحيل السند' }));
  const review = await screen.findByRole('dialog', { name: 'مراجعة العملية' });
  const impact = review.querySelector('.su-impact')!;
  expect(impact.getAttribute('aria-label')).toBe('ملخص أثر الترحيل');
  expect(impact.textContent).toContain('عدد الأصناف');
  expect(impact.textContent).toContain('13');
  expect(impact.textContent).toContain('الكمية المرفوضة');
  // 13 accepted units valued at 1.50 and 2.50 minus the rejected unit: 9×1.50 + 4×2.50 = 23.50
  expect(impact.textContent).toContain('23.50');
  expect(request).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'تأكيد العملية' }));
  await waitFor(() => expect(request.mock.calls[0]?.[0]).toBe('/inventory/receipts/r1/post'));
  expect(request.mock.calls[0]?.[1]?.body).toMatchObject({
    expectedBranchId: 'A',
    expectedLineIds: ['a', 'b'],
  });
});
