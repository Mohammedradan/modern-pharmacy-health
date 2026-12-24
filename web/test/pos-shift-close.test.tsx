import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Shifts } from '../src/pos/Shifts';
import { countCash, denominationsFor } from '../src/pos/model';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request }, login: vi.fn() }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const shift = (expected: string) => ({
  branchId: 'b', boxes: [],
  shifts: [{ id: 'z', name: 'الصندوق', currency: 'YER', scale: 2, opening: '0', expected, openedAt: '2026-12-23T06:00:00.000Z' }],
});
const ctx = (...extra: string[]) => ({
  viewerId: 'u', branch: 'b', name: 'الفرع', permissions: ['cash.shift.read', 'cash.shift.close', ...extra],
});
const closing = () => request.mock.calls.find(([path]) => path === '/cash-shifts/z/close');

it('adds denominations exactly and rejects an empty or fractional count', () => {
  const pieces = [{ value: 1000, count: '٣' }, { value: 250, count: '2' }, { value: 5, count: '' }];
  expect(countCash(pieces, '1.5', 2)).toBe('350150');
  expect(countCash([{ value: 1000, count: '0' }], '', 2)).toBe('0');
  expect(() => countCash([{ value: 1000, count: '' }], ' ', 2)).toThrow(/العدّ الفعلي/);
  expect(() => countCash([{ value: 1000, count: '1.5' }], '', 2)).toThrow(/فئة 1000/);
  expect(denominationsFor('YER')).toContain(1000);
  expect(denominationsFor('JPY')).toEqual([]);
});
it('hides the expected balance until the drawer is counted, then compares with a fresh balance', async () => {
  const user = userEvent.setup();
  // A sale was collected while the cashier was counting.
  request.mockResolvedValueOnce(shift('200000')).mockResolvedValueOnce(shift('250000'))
    .mockResolvedValueOnce({ result: { id: 'z' } }).mockResolvedValue({ branchId: 'b', boxes: [], shifts: [] });
  const { container } = render(<Shifts ctx={ctx()} />);
  await user.click(await screen.findByRole('button', { name: 'إغلاق الوردية' }));
  expect(container.textContent).not.toMatch(/2,000\.00|2,500\.00/);
  await user.type(screen.getByLabelText('عدد فئة 1,000'), '2');
  await user.type(screen.getByLabelText('عدد فئة 500'), '1');
  expect(screen.getByText('إجمالي المعدود').parentElement?.textContent).toContain('2,500.00');
  expect(screen.queryByText('الرصيد المتوقع')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'اعتماد العدّ وكشف الفرق' }));
  await screen.findByText('العدّ مطابق للرصيد المتوقع.');
  expect(screen.getByText('العدّ مطابق للرصيد المتوقع.').className).toContain('match');
  await user.click(screen.getByRole('button', { name: 'تأكيد إغلاق الوردية' }));
  await screen.findByText('أُغلقت الوردية.');
  expect(closing()?.[1].body).toMatchObject({ countedCashMinor: '250000', expectedCashMinor: '250000', reason: null });
});
it('needs a reason and an explicit acknowledgement for a variance', async () => {
  const user = userEvent.setup();
  request.mockResolvedValueOnce(shift('100000')).mockResolvedValueOnce(shift('100000'))
    .mockResolvedValueOnce({ result: { id: 'z' } }).mockResolvedValue({ branchId: 'b', boxes: [], shifts: [] });
  render(<Shifts ctx={ctx('cash.shift.close.any')} />);
  await user.click(await screen.findByRole('button', { name: 'إغلاق الوردية' }));
  await user.type(screen.getByLabelText('عدد فئة 500'), '1');
  await user.click(screen.getByRole('button', { name: 'اعتماد العدّ وكشف الفرق' }));
  const difference = await screen.findByText(/عجز في الصندوق/);
  expect(difference.textContent).toContain('500.00');
  expect(difference.className).toContain('short');
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'تأكيد الفرق وإغلاق الوردية' });
  await user.type(screen.getByLabelText('سبب الفرق'), 'خطأ صرف');
  expect(confirm.disabled).toBe(true);
  await user.click(screen.getByLabelText(/أؤكد أن العدّ نهائي/));
  await user.click(confirm);
  await waitFor(() => expect(closing()?.[1].body).toMatchObject({ countedCashMinor: '50000', reason: 'خطأ صرف' }));
});
it('does not let a cashier without authority close with a variance', async () => {
  const user = userEvent.setup();
  request.mockResolvedValue(shift('100000'));
  render(<Shifts ctx={ctx()} />);
  await user.click(await screen.findByRole('button', { name: 'إغلاق الوردية' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/نقد آخر/), '1200');
  await user.click(within(dialog).getByRole('button', { name: 'اعتماد العدّ وكشف الفرق' }));
  await screen.findByText(/زيادة في الصندوق/);
  expect(screen.queryByRole('button', { name: /تأكيد/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'إعادة العدّ' }));
  expect(screen.queryByText('الرصيد المتوقع')).toBeNull();
  expect(closing()).toBeUndefined();
});
