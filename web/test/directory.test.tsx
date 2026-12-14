import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Directory } from '../src/directory/Directory';
import {
  csvCell,
  customerList,
  readInvoices,
  supplierList,
  totals,
  type Invoice,
} from '../src/directory/model';
const request = vi.hoisted(() => vi.fn());
vi.mock('../src/dashboard', () => ({ api: { request } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
const supplier = {
  id: 's',
  code: 'AA',
  name: 'شركة الاختبار',
  phone: null,
  email: null,
  address: null,
  taxNumber: null,
  isActive: true,
  createdAt: '2026-01-01',
};
const result = { branchId: 'a', canManage: false, canReadInvoices: false, suppliers: [supplier] };
const invoice: Invoice = {
  id: 'i',
  supplier_id: 's',
  invoice_date: '2026-01-01',
  invoice_number: 'I',
  currency_code: 'YER',
  currency_minor_scale: 2,
  total_minor: '9007199254740993',
  paid_minor: '0',
  returned_minor: '0',
  outstanding_minor: '9007199254740993',
};
it('adds only server outstanding amounts with identical currency and scale', () => {
  expect(
    totals([
      invoice,
      { ...invoice, outstanding_minor: '8' },
      { ...invoice, currency_code: 'USD', outstanding_minor: '7' },
      { ...invoice, currency_minor_scale: 0, outstanding_minor: '1' },
    ]),
  ).toEqual(['90071992547410.01 YER', '0.07 USD', '1 YER']);
});
it('rejects stale branches and unrelated supplier invoices', async () => {
  request
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({ branchId: 'a', invoices: [invoice] })
    .mockResolvedValueOnce({ branchId: 'b', invoices: [] });
  await expect(supplierList('b')).rejects.toThrow(/الفرع/);
  await expect(readInvoices('a', 'z')).rejects.toThrow(/المورد/);
  await expect(readInvoices('a', 's')).rejects.toThrow(/الفرع/);
});
it('does not request financial records or offer changes to a directory-only reader', async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  request.mockResolvedValueOnce(result);
  render(<Directory mode="suppliers" branchId="a" branchName="الفرع" purchasing={false} />);
  await userEvent.click(await screen.findByRole('button', { name: 'التفاصيل' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /تعديل|تعطيل|إضافة/ })).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});
it('keeps customer search and cursor in the selected branch', async () => {
  request.mockResolvedValueOnce({
    customers: [],
    stats: { total: 1, active: 0, suspended: 0, pending: 1, newLast30Days: 1 },
    nextCursor: null,
  });
  await customerList('a', ' A&B ', 'pending', 'z+');
  expect(request).toHaveBeenCalledWith(
    '/branches/a/customers?limit=12&search=A%26B&status=pending&afterId=z%2B',
  );
});
it('quotes exported text and neutralizes spreadsheet formulas', () => {
  expect(csvCell('a,"b"')).toBe('"a,""b"""');
  for (const v of ['+967', ' =1', '@A', '-9', '\ttext']) expect(csvCell(v)).toBe(`"'${v}"`);
});
