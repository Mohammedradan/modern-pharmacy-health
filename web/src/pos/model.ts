import type { SaleLineInput } from '../../../server/contracts/sales';
import { z } from 'zod';
import { api, login } from '../dashboard';
import { getErrorMessage, isApiError, isRecord } from '../lib/errors';
import { list, toMinor } from '../catalog/model';
import { formatCurrency, formatDateTime } from '../lib/formatters';
import type { Change } from '../command';
import { markRx, rememberPrice } from './memo';
const text = z.string(),
  digits = text.regex(/^\d+$/),
  scale = z.int().min(0).max(6),
  optional = text.nullable(),
  named = z.object({ id: text, name: text });
const cash = named.extend({ currency: text, scale });
const credit = cash.extend({ available: digits, lastFour: optional });
const shift = cash.extend({ opening: digits, expected: text.regex(/^-?\d+$/), openedAt: text });
const shifts = z.object({ branchId: text, boxes: z.array(cash), shifts: z.array(shift) });
const status = z.enum(['draft', 'posted', 'cancelled']);
export const labels = { draft: 'مسودة', posted: 'مرحّل', cancelled: 'ملغي' };
const journal = z.object({
  branchId: text,
  hasMore: z.boolean(),
  sales: z.array(
    z.object({
      id: text,
      saleNumber: text,
      status,
      sourceType: text,
      createdAt: text,
      totalMinor: digits,
      currencyCode: text,
      scale,
      invoiceNumber: optional,
    }),
  ),
});
const options = z.object({
  branchId: text,
  methods: z.array(
    named.extend({ type: z.enum(['cash', 'bank_transfer']), reference: z.int(), cash: z.int() }),
  ),
  shifts: z.array(named.extend({ currencyCode: text })),
});
const line = z.object({
  id: text,
  /** Server sends it on sale and invoice lines; used only to flag prescriptions. */
  product_id: text.nullish(),
  product_name_snapshot: text,
  sku_snapshot: text,
  entered_quantity_numerator: digits,
  entered_quantity_denominator: digits,
  unit_price_minor: digits,
  line_total_minor: digits,
});
const doc = z.object({
  id: text,
  branch_id: text,
  currency_code: text,
  currency_minor_scale: scale,
  tax_minor: digits,
  delivery_fee_minor: digits,
  total_minor: digits,
  created_at: text,
});
const dispense = z.object({
  today: text,
  expiryAlertDays: z.int(),
  items: z.array(
    z.object({
      productId: text,
      productName: text,
      unitName: text,
      requestedBase: digits,
      availableBase: digits,
      batches: z.array(z.object({ batchNumber: optional, expiryDate: optional, quantityBase: digits })),
    }),
  ),
});
const sale = doc.extend({
  /** What posting this draft would issue now; only sent to staff who may post it. */
  dispense: dispense.optional(),
  sale_number: text,
  status,
  source_type: text,
  source_order_id: optional,
  source_order_number: optional,
  invoiceId: optional.optional(),
  customer_id: optional,
  creditCustomer: credit.nullish(),
  lines: z.array(line.extend({ unit_name: optional })).min(1),
});
const invoice = doc.extend({
  invoice_number: text,
  sale_id: text,
  status: z.literal('issued'),
  issued_at: text,
  paid_minor: digits,
  credit_minor: digits,
  lines: z.array(line.extend({ sale_line_id: text })).min(1),
});
const price = z.object({
  productUnitId: text,
  unitName: text,
  currencyCode: text,
  minorUnitScale: scale,
  amountMinor: digits,
});
const product = z.object({
  branchId: text,
  product: named.extend({ isActive: z.boolean(), requiresPrescription: z.boolean() }),
  prices: z.array(price),
  units: z.array(
    z.object({
      id: text,
      canSell: z.int(),
      validFrom: text,
      validTo: optional,
      toBaseNumerator: digits.optional(),
      toBaseDenominator: digits.optional(),
    }),
  ),
});
export type Customer = z.infer<typeof credit>;
export type Shift = z.infer<typeof shift>;
export type Box = z.infer<typeof cash>;
export type Sale = z.infer<typeof sale>;
export type Invoice = z.infer<typeof invoice>;
export type Dispense = z.infer<typeof dispense>;
export type Options = z.infer<typeof options>;
export type Row = z.infer<typeof price> & {
  productId: string;
  name: string;
  quantity: string;
  /** How many base units one of this unit holds; absent when the server did not say. */
  toBase?: { numerator: string; denominator: string };
};
export type Context = { branch: string; name: string; permissions: string[]; viewerId: string };
export const date = (value: string) => formatDateTime(value);
export const money = (value: string, precision: number, code: string) =>
  formatCurrency(value, precision, code);
export const format = (item: Box, value: string) => money(value, item.scale, item.currency);
export function message(e: unknown) {
  if (isApiError(e)) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING') login();
    if (e.code === 'BRANCH_CHANGED') return 'تغيّر الفرع. أعد تحميل الصفحة.';
    // The server names the item with its available and requested quantities.
    if (e.code === 'INSUFFICIENT_STOCK') return getErrorMessage(e, 'لا يتوفر مخزون صالح يكفي لترحيل البيع.');
    if (e.status === 403) return 'لا تملك صلاحية هذا الإجراء في الفرع.';
    if (e.message.includes('credit limit')) return 'يتجاوز المبلغ حد الائتمان. راجع المسؤول.';
    if (e.message.includes('Cash balance changed'))
      return 'تغيّر رصيد الوردية. أعد تحميل البيانات ثم راجع الجرد.';
    if (e.status === 409)
      return 'تعارضت العملية مع السجلات الحالية. حدّث البيانات وتحقق من الحالة والسعر.';
    if (e.status === 400) return 'تحقق من بيانات الطلب والكميات.';
  }
  return getErrorMessage(e, 'تعذّر التحقق من النتيجة. راجع السجل قبل بدء عملية أخرى.');
}
function verify(branch: string, actual: string) {
  if (branch !== actual) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
}
async function read<T extends { branchId: string }>(branch: string, path: string, schema: z.ZodType<T>) {
  const value = schema.parse(await api.request(path));
  verify(branch, value.branchId);
  return value;
}
export const readShifts = (branch: string) => read(branch, '/cash-shifts', shifts);
export const readOptions = (branch: string) =>
  read(branch, '/sales/checkout-options?workspace=1', options);
export const readCustomers = (branch: string, q: string, customerId = '') =>
  read(
    branch,
    '/sales/credit-customers?' +
      new URLSearchParams({
        search: customerId ? '' : q.trim(),
        ...(customerId ? { customerId } : {}),
      }),
    z.object({ branchId: text, customers: z.array(credit) }),
  );
export async function createCustomer(
  branch: string,
  displayName: string,
  phone: string,
  verificationNote: string,
) {
  if (!displayName.trim() || !phone.trim())
    throw new Error('أدخل اسم العميل ورقم هاتفه.');
  if (verificationNote.trim().length < 8)
    throw new Error('اكتب ملاحظة تحقق حضور واضحة (8 أحرف على الأقل).');
  const result = z
    .object({ result: z.object({ customerId: text }) })
    .parse(
      await api.request('/branches/' + encodeURIComponent(branch) + '/customers', {
        method: 'POST',
        body: {
          displayName: displayName.trim(),
          phone: phone.trim(),
          verificationNote: verificationNote.trim(),
          expectedBranchId: branch,
        },
      }),
    );
  return result.result.customerId;
}
export const history = (branch: string, search: string, status: string, page: number) =>
  read(
    branch,
    '/sales?' + new URLSearchParams({ search: search.trim(), status, offset: String(page * 20) }),
    journal,
  );
export const catalog = (branch: string, search: string, afterSku: string) =>
  read(
    branch,
    '/catalog/products?' +
      new URLSearchParams({
        active: '1',
        // 16 cards plus one probe row for the next-page cursor.
        limit: '17',
        search: search.trim(),
        ...(afterSku ? { afterSku } : {}),
      }),
    list,
  );
export async function barcode(term: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(term)) return null;
  try {
    return z
      .object({
        barcode: z.object({ product: z.object({ id: text }), productUnit: z.object({ id: text }) }),
      })
      .parse(await api.request('/catalog/barcodes/' + encodeURIComponent(term))).barcode;
  } catch (e) {
    if (isApiError(e) && [400, 404].includes(e.status)) return null;
    throw e;
  }
}
export async function choose(branch: string, id: string, scanned?: string) {
  const data = await read(branch, '/catalog/products/' + encodeURIComponent(id), product);
  // Remember before rejecting so the grid can flag the prescription item.
  if (data.product.requiresPrescription) markRx(id);
  if (data.product.id !== id || !data.product.isActive || data.product.requiresPrescription)
    throw new Error('الصنف غير متاح للبيع المباشر.');
  const now = new Date().toISOString();
  const rows = data.prices.filter(
    (p) =>
      p.currencyCode === 'YER' &&
      (!scanned || p.productUnitId === scanned) &&
      data.units.some(
        (u) =>
          u.id === p.productUnitId && u.canSell && u.validFrom <= now && (!u.validTo || u.validTo > now),
      ),
  );
  if (!rows.length) throw new Error('لا توجد وحدة بيع بسعر ساري بالريال اليمني.');
  // The price is now known from an existing request, so the card may show it.
  const first = rows[0];
  if (first)
    rememberPrice(id, {
      amountMinor: first.amountMinor,
      minorUnitScale: first.minorUnitScale,
      currencyCode: first.currencyCode,
    });
  return rows.map((p): Row => {
    const unit = data.units.find((u) => u.id === p.productUnitId);
    return {
      ...p,
      name: data.product.name,
      productId: id,
      quantity: '1',
      ...(unit?.toBaseNumerator && unit.toBaseDenominator
        ? { toBase: { numerator: unit.toBaseNumerator, denominator: unit.toBaseDenominator } }
        : {}),
    };
  });
}
export async function readDoc(branch: string, id: string) {
  const doc = await api.request('/sales/' + encodeURIComponent(id) + '?workspace=1');
  const s = sale.parse(isRecord(doc) ? doc.sale : undefined);
  verify(branch, s.branch_id);
  if (s.id !== id || (s.creditCustomer && s.creditCustomer.id !== s.customer_id))
    throw new Error('بيانات البيع غير متطابقة.');
  let i: Invoice | null = null;
  if (s.invoiceId) {
    const record = await api.request('/invoices/' + encodeURIComponent(s.invoiceId));
    i = invoice.parse(isRecord(record) ? record.invoice : undefined);
    verify(branch, i.branch_id);
    if (
      i.sale_id !== id ||
      i.id !== s.invoiceId ||
      i.total_minor !== s.total_minor ||
      i.currency_code !== s.currency_code ||
      i.currency_minor_scale !== s.currency_minor_scale
    )
      throw new Error('الفاتورة لا تطابق البيع.');
  }
  // Prices already on screen become known prices for the grid; no extra request.
  for (const line of s.lines)
    if (line.product_id)
      rememberPrice(line.product_id, {
        amountMinor: line.unit_price_minor,
        minorUnitScale: s.currency_minor_scale,
        currencyCode: s.currency_code,
      });
  return { sale: s, invoice: i };
}
const rxFlag = z.object({ product: z.object({ requiresPrescription: z.boolean() }) });
/**
 * Which of these products need a prescription? Only used by the dispense review,
 * one silent request per unique product, aborted when the document changes.
 */
export async function readRx(ids: string[], signal?: AbortSignal): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const found = new Set<string>();
  await Promise.all(
    unique.map(async (id) => {
      try {
        const value = rxFlag.parse(
          await api.request('/catalog/products/' + encodeURIComponent(id), { signal }),
        );
        if (value.product.requiresPrescription) found.add(id);
      } catch {
        // A badge is decoration; failing to learn it never changes the document.
      }
    }),
  );
  return found;
}
export const post = (path: string, body: Change['body'] = {}): Change => ({
  path,
  method: 'POST',
  body,
});
export const quantity = (q: string) => toMinor(q, 0);
export function cartTotal(rows: Row[]) {
  let total = 0n;
  const first = rows[0];
  for (const r of rows) {
    const n = BigInt(quantity(r.quantity));
    if (
      !n ||
      n > BigInt(Number.MAX_SAFE_INTEGER) ||
      r.minorUnitScale !== first?.minorUnitScale ||
      r.currencyCode !== 'YER'
    )
      throw new Error('تحقق من الكميات والعملة.');
    total += n * BigInt(r.amountMinor);
  }
  if (total > 9223372036854775807n) throw new Error('المبلغ يتجاوز الحد المسموح.');
  return String(total);
}
export function draft(rows: Row[], customer: Customer | null) {
  if (!rows.length || rows.length > 100 || !BigInt(cartTotal(rows)))
    throw new Error('تحقق من قيمة السلة وعدد البنود.');
  return post('/sales', {
    currencyCode: 'YER',
    customerId: customer?.id ?? null,
    lines: rows.map((r): SaleLineInput => ({
      productId: r.productId,
      productUnitId: r.productUnitId,
      quantityNumerator: Number(quantity(r.quantity)),
    })),
  });
}
export type Choice = { id: string; name: string; reference: boolean; shift?: string };
export function choices(s: Sale, o: Options): Choice[] {
  return o.methods.flatMap((m): Choice[] => {
    const item = { id: m.id, name: m.name, reference: !!m.reference || m.type === 'bank_transfer' };
    return m.cash
      ? o.shifts
          .filter((h) => h.currencyCode === s.currency_code)
          .map((h) => ({ ...item, name: m.name + ' · ' + h.name, shift: h.id }))
      : [item];
  });
}
export function issue(
  s: Sale,
  choice: Choice | null,
  reference: string,
  confirmed: boolean,
  received?: string,
) {
  if (!confirmed) throw new Error('أكد التحصيل أو البيع الآجل أولًا.');
  // The API never accepts more than the total, so cash received is checked
  // here and the change is handed back at the till.
  if (choice?.shift && received !== undefined) {
    if (!received.trim()) throw new Error('أدخل المبلغ النقدي المستلم.');
    if (BigInt(toMinor(received, s.currency_minor_scale)) < BigInt(s.total_minor))
      throw new Error('المبلغ المستلم أقل من إجمالي البيع.');
  }
  if (
    !choice &&
    (!s.creditCustomer ||
      s.creditCustomer.currency !== s.currency_code ||
      BigInt(s.creditCustomer.available) < BigInt(s.total_minor))
  )
    throw new Error('الرصيد الائتماني المتاح غير كافٍ.');
  if (choice?.reference && !reference.trim()) throw new Error('أدخل مرجع العملية.');
  return post('/sales/' + encodeURIComponent(s.id) + '/invoice', {
    payments: choice
      ? [
          {
            paymentMethodId: choice.id,
            amountMinor: s.total_minor,
            cashShiftId: choice.shift ?? null,
            externalReference: choice.reference ? reference.trim() : null,
          },
        ]
      : [],
  });
}
/** Notes and coins in circulation; other currencies are counted as one total. */
const denominations: Record<string, number[]> = {
  YER: [1000, 500, 250, 200, 100, 50, 20, 10, 5],
  SAR: [500, 200, 100, 50, 20, 10, 5, 1],
  USD: [100, 50, 20, 10, 5, 1],
};
export const denominationsFor = (currency: string) => denominations[currency] ?? [];
/** Minor units for a drawer count: pieces per denomination plus one loose amount. */
export function countCash(pieces: { value: number; count: string }[], other: string, precision: number) {
  if (!other.trim() && pieces.every((p) => !p.count.trim()))
    throw new Error('أدخل العدّ الفعلي أولًا. اكتب 0 إذا كان الصندوق فارغًا.');
  let total = other.trim() ? BigInt(toMinor(other, precision)) : 0n;
  for (const { value, count } of pieces) {
    if (!count.trim()) continue;
    let n: bigint;
    try {
      n = BigInt(toMinor(count, 0));
    } catch {
      throw new Error(`أدخل عددًا صحيحًا لفئة ${value}.`);
    }
    total += n * BigInt(value) * 10n ** BigInt(precision);
  }
  if (total > 9223372036854775807n) throw new Error('المبلغ أكبر من الحد المسموح.');
  return String(total);
}
export function closeShift(s: Shift, input: string, reason: string, canVary: boolean) {
  const countedCashMinor = toMinor(input, s.scale),
    variance = BigInt(countedCashMinor) - BigInt(s.expected);
  if (variance && !canVary) throw new Error('يوجد فرق نقدي. راجع المسؤول المخوّل.');
  if (variance && !reason.trim()) throw new Error('اذكر سبب الفرق النقدي.');
  return {
    variance: String(variance),
    command: post('/cash-shifts/' + encodeURIComponent(s.id) + '/close', {
      countedCashMinor,
      expectedCashMinor: s.expected,
      reason: reason.trim() || null,
    }),
  };
}
