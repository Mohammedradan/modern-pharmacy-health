import { z } from 'zod';
import { api, login } from '../dashboard';
import { getErrorMessage, isApiError } from '../lib/errors';
import { formatCurrency, formatDate as sharedFormatDate } from '../lib/formatters';
const text = z.string(),
  optional = text.nullable(),
  money = text.regex(/^\d+$/),
  scale = z.int().min(0).max(6);
export const labels = {
  active: 'نشط',
  pending: 'بانتظار التفعيل',
  suspended: 'موقوف',
  unlinked: 'غير مرتبط',
};
const customer = z.object({
  id: text,
  displayName: text,
  phone: optional,
  email: optional,
  createdAt: text,
  orderCount: z.int(),
  lastOrderAt: optional,
  lastLoginAt: optional,
  status: z.enum(['active', 'pending', 'suspended', 'unlinked']),
});
const customers = z.object({
  customers: z.array(
    customer.extend({ branchId: text, accountLinked: z.boolean(), needsActivation: z.boolean() }),
  ),
  nextCursor: optional,
  stats: z.object({
    total: z.int(),
    active: z.int(),
    pending: z.int(),
    suspended: z.int(),
    newLast30Days: z.int(),
  }),
});
const branches = z.object({
  branches: z.array(
    z.object({ id: text, name: text, canCreate: z.boolean(), canManageAccounts: z.boolean() }),
  ),
});
const details = z.object({
  customer,
  addresses: z.array(
    z.object({ id: text, label: optional, addressText: text, city: optional, deliveryNotes: optional }),
  ),
  orders: z.array(
    z.object({ id: text, orderNumber: text, status: text, submittedAt: text, deliveryMethod: text }),
  ),
  accounts: z
    .array(
      z.object({
        id: text,
        balance: money,
        creditLimit: money,
        currency: text,
        scale,
        entries: z.array(
          z.object({
            id: text,
            date: text,
            type: z.enum(['invoice_debit', 'payment_credit']),
            amount: money,
          }),
        ),
      }),
    )
    .optional(),
  /** Issued sales invoices for this customer, only with the invoice permission. */
  invoices: z
    .array(
      z.object({
        id: text,
        invoiceNumber: text,
        saleId: text,
        saleNumber: text,
        status: text,
        settlementStatus: text,
        issuedAt: text,
        totalMinor: money,
        paidMinor: money,
        creditMinor: money,
        currencyCode: text,
        scale,
      }),
    )
    .optional(),
});
const supplier = z.object({
  id: text,
  name: text,
  code: text,
  phone: optional,
  email: optional,
  address: optional,
  taxNumber: optional,
  isActive: z.boolean(),
  createdAt: text,
});
const suppliers = z.object({
  branchId: text,
  suppliers: z.array(supplier),
  canManage: z.boolean(),
  canReadInvoices: z.boolean(),
});
export const invoices = z.object({
  branchId: text,
  invoices: z.array(
    z.object({
      id: text,
      supplier_id: text,
      invoice_number: text,
      invoice_date: text,
      currency_code: text,
      currency_minor_scale: scale,
      total_minor: money,
      paid_minor: money,
      returned_minor: money,
      outstanding_minor: money,
    }),
  ),
});
export type Customer = z.infer<typeof customers>['customers'][number];
export type Supplier = z.infer<typeof supplier>;
export type Branch = z.infer<typeof branches>['branches'][number];
export type Details = z.infer<typeof details>;
export type Invoice = z.infer<typeof invoices>['invoices'][number];
export type Mode = 'customers' | 'suppliers';
export type RecordRow = Customer | Supplier;
export const customerPath = (branch: string, id?: string) =>
  `/branches/${encodeURIComponent(branch)}/customers` + (id ? '/' + encodeURIComponent(id) : '');
export async function access(branchId: string) {
  const result = branches.parse(await api.request('/branches')).branches;
  const current = result.find((b) => b.id === branchId);
  if (!current) throw new Error('لا تتوفر صلاحية حسابات العملاء هنا. اختر فرعًا آخر.');
  return { current, branches: result };
}
export async function customerList(
  branchId: string,
  search: string,
  status: string,
  afterId: string,
  limit = 12,
) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (search.trim()) params.set('search', search.trim());
  if (status) params.set('status', status);
  if (afterId) params.set('afterId', afterId);
  const result = customers.parse(await api.request(customerPath(branchId) + '?' + params));
  if (result.customers.some((c) => c.branchId !== branchId))
    throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
  return result;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/**
 * Activates (or suspends) one customer account. The server re-checks
 * `customers.account.link` and the branch before it writes, so the row action is
 * only an affordance; the answer is what updates the list.
 */
export async function setCustomerActive(branchId: string, id: string, isActive: boolean) {
  const response = await api.request(customerPath(branchId, id) + '/status', {
    method: 'PATCH',
    body: { isActive, expectedBranchId: branchId },
  });
  const result = isRecord(response) && isRecord(response.result) ? response.result : {};
  if (result.isActive !== isActive) throw new Error('لم يتأكد تغيير حالة الحساب من الخادم.');
  return result;
}
export async function readDetails(branchId: string, id: string) {
  const result = details.parse(await api.request(customerPath(branchId, id) + '/details?finance=1'));
  if (result.customer.id !== id) throw new Error();
  return result;
}
export async function supplierList(branchId: string) {
  const result = suppliers.parse(await api.request('/suppliers?directory=1'));
  if (result.branchId !== branchId) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
  return result;
}
export async function readInvoices(branchId: string, id: string) {
  const result = invoices.parse(
    await api.request('/purchase-invoices?supplierId=' + encodeURIComponent(id)),
  );
  if (result.branchId !== branchId || result.invoices.some((i) => i.supplier_id !== id))
    throw new Error('تغيّر الفرع أو المورد. أعد تحميل الصفحة.');
  return result.invoices;
}
export const amount = (minor: string, scale: number, currency: string) =>
  formatCurrency(minor, scale, currency);
export function totals(rows: Invoice[]) {
  const sums = new Map<string, bigint>();
  for (const row of rows) {
    const key = row.currency_code + ':' + row.currency_minor_scale;
    sums.set(key, (sums.get(key) ?? 0n) + BigInt(row.outstanding_minor));
  }
  return [...sums].map(([key, v]) => {
    const [currency = '', scale = '0'] = key.split(':');
    return amount(String(v), Number(scale), currency);
  });
}
export const date = (value: string | null) =>
  value ? sharedFormatDate(value) : '—';
export function message(e: unknown) {
  if (isApiError(e)) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING') login();
    if (e.status === 403) return 'لا تتوفر صلاحية هذه العملية في الفرع.';
    if (e.code === 'PHONE_IN_USE') return 'رقم الهاتف مرتبط بحساب آخر.';
    if (e.code === 'BRANCH_CHANGED') return 'تغيّر الفرع. أعد تحميل الصفحة.';
    if (e.status === 409) return 'تعارض مع سجل موجود. تحقق من البيانات وحدّث القائمة.';
    if (e.status === 400) return 'تحقق من صحة الحقول المطلوبة.';
  }
  return getErrorMessage(e, 'تعذّر تأكيد النتيجة. راجع القائمة قبل تكرار العملية.');
}
export function csvCell(value: unknown) {
  const raw = String(value ?? '');
  return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(raw) ? "'" : '') + raw.replaceAll('"', '""') + '"';
}
export async function exportCustomers(
  branch: string,
  search: string,
  status: string,
  signal: AbortSignal,
) {
  const lines = [
    ['الاسم', 'الهاتف', 'البريد الإلكتروني', 'الحالة', 'عدد الطلبات', 'تاريخ التسجيل', 'آخر طلب'].join(
      ',',
    ),
  ];
  let cursor: string | null = '';
  do {
    const result = await customerList(branch, search, status, cursor, 100);
    if (signal.aborted) return;
    for (const c of result.customers)
      lines.push(
        [c.displayName, c.phone, c.email, labels[c.status], c.orderCount, c.createdAt, c.lastOrderAt]
          .map(csvCell)
          .join(','),
      );
    cursor = result.nextCursor;
  } while (cursor);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
  );
  link.download = 'customers.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
