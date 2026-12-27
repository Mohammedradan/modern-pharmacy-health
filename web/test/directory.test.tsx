import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Directory } from '../src/directory/Directory';
import { RecordDialog } from '../src/directory/RecordDialog';
import { hasUnsavedChanges } from '../src/ui/unsaved';
import type { Customer } from '../src/directory/model';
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
  ).toEqual(['90,071,992,547,410.01 ر.ي', '0.07 USD', '1 ر.ي']);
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
  render(<Directory mode="suppliers" branchId="a" branchName="الفرع" purchasing={false} canResetPassword={false} />);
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
it('issues a one-time password reset link through the authorized customer endpoint', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const customer: Customer = {
    id: 'customer-a', displayName: 'عميل نشط', phone: '+967770000000', email: null,
    createdAt: '2026-01-01T00:00:00.000Z', orderCount: 0, lastOrderAt: null,
    lastLoginAt: null, status: 'active',
  };
  request.mockResolvedValueOnce({ customer, addresses: [], orders: [] }).mockResolvedValueOnce({
    result: { enrollmentIssued: true, enrollmentToken: 'x'.repeat(40), expiresAt: '2026-12-20T12:00:00.000Z' },
  });
  render(<RecordDialog mode="customers" row={customer} branchId="branch-a" branchName="الفرع" branches={[]} manage canLink canResetPassword invoices={false} close={vi.fn()} refresh={vi.fn()} />);
  await userEvent.click(await screen.findByRole('button', { name: 'إصدار رابط إعادة تعيين كلمة المرور' }));
  // Issuing the link ends the customer's sessions, so it asks first and starts on cancel.
  const confirm = await screen.findByRole('alertdialog');
  expect(request).toHaveBeenCalledTimes(1);
  expect(document.activeElement?.textContent).toBe('إلغاء');
  await userEvent.click(within(confirm).getByRole('button', { name: 'إصدار الرابط' }));
  expect(request).toHaveBeenLastCalledWith('/branches/branch-a/customers/customer-a/password', { method: 'POST', body: {} });
  expect((await screen.findByLabelText('رابط التفعيل لمرة واحدة')).getAttribute('value')).toContain('/app/enroll#identifier=%2B967770000000');
});
it('copies the one-time link and never closes its window without asking', async () => {
  const user = userEvent.setup(), refresh = vi.fn();
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  request.mockResolvedValueOnce({
    result: { userId: 'u1', enrollmentToken: 'y'.repeat(40), expiresAt: '2026-12-20T12:00:00.000Z' },
  });
  render(<RecordDialog mode="customers" branchId="branch-a" branchName="الفرع" branches={[]} manage canLink canResetPassword invoices={false} close={vi.fn()} refresh={refresh} />);
  await user.type(screen.getByLabelText('الاسم الكامل'), 'عميل جديد');
  await user.type(screen.getByLabelText('رقم الهاتف'), '777000111');
  await user.type(screen.getByLabelText('ملاحظة التحقق الحضوري'), 'هوية شخصية');
  await user.click(screen.getByRole('button', { name: 'حفظ' }));
  const link = await screen.findByLabelText<HTMLInputElement>('رابط التفعيل لمرة واحدة');
  // Every way out warns while the link has not been copied.
  for (const leave of ['تم', 'إغلاق']) {
    await user.click(screen.getByRole('button', { name: leave }));
    const warning = await screen.findByRole('alertdialog', { name: 'لم تنسخ الرابط بعد' });
    expect(document.activeElement?.textContent).toBe('العودة للرابط');
    await user.click(within(warning).getByRole('button', { name: 'العودة للرابط' }));
  }
  // Escape is the same exit path and asks the same question.
  await user.keyboard('{Escape}');
  const escapeWarning = await screen.findByRole('alertdialog', { name: 'لم تنسخ الرابط بعد' });
  await user.click(within(escapeWarning).getByRole('button', { name: 'العودة للرابط' }));
  expect(screen.getByLabelText('رابط التفعيل لمرة واحدة')).toBeTruthy();
  expect(refresh).not.toHaveBeenCalled();
  expect(hasUnsavedChanges()).toBe(true);
  // A denied clipboard falls back to a clear manual instruction.
  write.mockRejectedValueOnce(new Error('denied'));
  await user.click(screen.getByRole('button', { name: 'نسخ الرابط' }));
  await screen.findByText(/تعذّر النسخ التلقائي/);
  await user.click(screen.getByRole('button', { name: 'نسخ الرابط' }));
  await screen.findByText(/نُسخ الرابط\./);
  expect(write).toHaveBeenLastCalledWith(link.value);
  await user.click(screen.getByRole('button', { name: 'تم' }));
  const confirm = await screen.findByRole('alertdialog', { name: 'إغلاق نافذة الرابط؟' });
  await user.click(within(confirm).getByRole('button', { name: 'إغلاق النافذة' }));
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
});
it('quotes exported text and neutralizes spreadsheet formulas', () => {
  expect(csvCell('a,"b"')).toBe('"a,""b"""');
  for (const v of ['+967', ' =1', '@A', '-9', '\ttext']) expect(csvCell(v)).toBe(`"'${v}"`);
});

it('lists the customer invoices inside the directory record, not only orders', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const customer: Customer = {
    id: 'customer-b', displayName: 'عميل فواتير', phone: '+967770000000', email: null,
    createdAt: '2026-01-01T00:00:00.000Z', orderCount: 0, lastOrderAt: null,
    lastLoginAt: null, status: 'active',
  };
  request.mockResolvedValueOnce({
    customer, addresses: [], orders: [],
    invoices: [{
      id: 'inv', invoiceNumber: 'INV-9', saleId: 'sale-9', saleNumber: 'SAL-9',
      status: 'issued', settlementStatus: 'paid', issuedAt: '2026-12-20T10:00:00.000Z',
      totalMinor: '12500', paidMinor: '12500', creditMinor: '0', currencyCode: 'YER', scale: 2,
    }],
  });
  render(<RecordDialog mode="customers" row={customer} branchId="branch-a" branchName="الفرع" branches={[]} manage canLink canResetPassword={false} invoices={false} close={vi.fn()} refresh={vi.fn()} />);
  expect(await screen.findByText(/آخر الفواتير/)).toBeTruthy();
  expect(screen.getByText('INV-9')).toBeTruthy();
  expect(screen.getByText('SAL-9')).toBeTruthy();
  expect(screen.getAllByText(/125\.00/).length).toBeGreaterThan(0);
  expect(screen.getByText(/صادرة/)).toBeTruthy();
  expect(screen.getByText(/مسدّدة/)).toBeTruthy();
});
