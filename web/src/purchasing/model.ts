import { z } from 'zod';
import { api, login } from '../dashboard';
import { getErrorMessage, isApiError } from '../lib/errors';
import { amount, invoices, supplierList } from '../directory/model';
import { list, toMinor, type Product } from '../catalog/model';
import { convertToBase } from '../../../server/src/platform/catalog/quantity.js';
import type { Change } from '../command';
import { daysLeft, expiryDay, isNearExpiry } from '../lib/expiry';
const text = z.string(),
  optional = text.nullable(),
  digits = text.regex(/^\d+$/),
  scale = z.int().min(0).max(6);
const scoped = z.object({ branchId: text });
const money = z.object({
  id: text,
  supplier_name: text,
  currency_code: text,
  currency_minor_scale: scale,
  status: z.enum(['posted', 'pending']),
});
const bills = scoped.extend({
  invoices: z.array(
    invoices.shape.invoices.element.extend({ supplier_name: text, due_date: optional, status: text }),
  ),
});
const payments = scoped.extend({
  payments: z.array(
    money.extend({
      paid_at: text,
      external_reference: optional,
      payment_method: text,
      amount_minor: digits,
    }),
  ),
});
const returns = scoped.extend({
  returns: z.array(
    money.extend({
      return_number: text,
      invoice_number: text,
      return_date: text,
      reason: text,
      total_minor: digits,
    }),
  ),
});
const line = z.object({
  id: text,
  name: text,
  sku: text,
  location: text,
  batch: optional,
  expiry: optional,
  quantity: digits,
  rejected: digits,
  cost: digits,
});
const receipt = z.object({
  id: text,
  number: text,
  source: text,
  reference: optional,
  receivedAt: text,
  status: z.enum(['draft', 'posted']),
  lines: z.array(line),
});
const named = z.object({ id: text, name: text });
const receiving = scoped.extend({
  locations: z.array(named.extend({ code: text })),
  currency: z.object({ code: text, minorUnitScale: scale }),
  quarantine: z.boolean(),
  expiryAlertDays: z.int().optional(),
  receipts: z.array(receipt),
});
const eligible = scoped.extend({
  currency: z.object({ code: text, scale }),
  receipts: z.array(
    z.object({
      id: text,
      receiptNumber: text,
      receivedAt: text,
      lineCount: z.int(),
      totalMinor: digits,
    }),
  ),
});
const methods = scoped.extend({
  paymentMethods: z.array(
    named.extend({
      method_type: z.enum(['cash', 'bank_transfer']),
      requiresCashShift: z.boolean(),
      requiresExternalReference: z.boolean(),
    }),
  ),
  shifts: z.array(named),
});
const returnable = scoped.extend({
  lines: z.array(
    z.object({
      receipt_line_id: text,
      product_name: text,
      sku: text,
      location_id: text,
      location_code: text,
      batch_number: optional,
      expiry_date: optional,
      original_unit_cost_scaled: digits,
      returnable_quantity_base: digits,
    }),
  ),
});
const unit = named.extend({
  canPurchase: z.int(),
  validFrom: text,
  validTo: optional,
  toBaseNumerator: digits,
  toBaseDenominator: digits,
  precisionPolicy: z.enum(['integer', 'decimal']),
});
const invoiceLine = z.object({
  id: text,
  product_name: text,
  sku: text,
  location_code: text,
  quantity_base: digits,
  rejected_base: digits,
  unit_cost_scaled: digits,
  batch_number: optional,
  expiry_date: optional,
});
const invoiceDetail = z.object({
  invoice: z.object({
    id: text,
    branch_id: text,
    currency_code: text,
    currency_minor_scale: scale,
    lines: z.array(invoiceLine),
  }),
});
export type InvoiceLine = z.infer<typeof invoiceLine>;
export type Unit = z.infer<typeof unit>;
export type Bill = z.infer<typeof bills>['invoices'][number];
export type Receipt = z.infer<typeof receipt>;
export type Receiving = z.infer<typeof receiving>;
export type Payment = z.infer<typeof payments>['payments'][number];
export type Returned = z.infer<typeof returns>['returns'][number];
export type ReturnLine = z.infer<typeof returnable>['lines'][number];
export type Mode = 'receiving' | 'purchasing';
export const sources: Record<string, string> = {
  supplier: 'مورد',
  opening: 'رصيد افتتاحي',
  return: 'مرتجع',
  transfer_in: 'تحويل وارد',
  other: 'أخرى',
};
export const today = () => new Date().toISOString().slice(0, 10);
export const format = (r: Pick<Bill, 'currency_code' | 'currency_minor_scale'>, n: string) =>
  amount(n, r.currency_minor_scale, r.currency_code);
export function totals(
  rows: Bill[],
  field: 'total_minor' | 'paid_minor' | 'returned_minor' | 'outstanding_minor',
) {
  const groups = new Map<string, bigint>();
  for (const r of rows) {
    const k = r.currency_code + ':' + r.currency_minor_scale;
    groups.set(k, (groups.get(k) ?? 0n) + BigInt(r[field]));
  }
  return (
    Array.from(groups, ([key, n]) => {
      const [code = '', s = '0'] = key.split(':');
      return amount(String(n), Number(s), code);
    }).join(' · ') || '—'
  );
}
export function message(e: unknown) {
  if (isApiError(e)) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING') login();
    if (e.code === 'BRANCH_CHANGED') return 'تغيّر الفرع. أعد تحميل الصفحة.';
    if (e.code === 'RECEIPT_CHANGED') return 'تغيّرت بنود السند. حدّث القائمة وراجعها مجددًا.';
    if (e.status === 403) return 'لا تملك الصلاحية في الفرع الحالي.';
    if (e.status === 409)
      return 'تعارضت العملية مع السجلات الحالية. راجع الرقم والرصيد وحالة المستند ثم حدّث القائمة.';
    if (e.status === 400) return 'تحقق من الحقول والتواريخ والوحدة والمرجع.';
  }
  return getErrorMessage(e, 'تعذّر التحقق من النتيجة. راجع السجل قبل إجراء عملية جديدة.');
}
async function read<T extends { branchId: string }>(branch: string, path: string, schema: z.ZodType<T>) {
  const result = schema.parse(await api.request(path + '?workspace=1'));
  if (result.branchId !== branch) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
  return result;
}
export async function load(mode: Mode, branch: string, permissions: string[]) {
  const can = (code: string) => permissions.includes(code);
  const finance = mode === 'purchasing';
  // Receiving also surfaces the posted supplier receipts that still have no
  // invoice. The server gates that workspace on `inventory.read` plus
  // `purchasing.invoice.post`, so the page asks only when both are granted.
  const invoicing = !finance && can('inventory.read') && can('purchasing.invoice.post');
  const [stock, awaiting, i, p, r] = await Promise.all([
    finance ? null : read(branch, '/inventory/receiving-context', receiving),
    invoicing ? read(branch, '/purchase-receipts', eligible) : null,
    finance && can('purchasing.invoice.read') ? read(branch, '/purchase-invoices', bills) : null,
    finance && can('purchasing.payment.read') ? read(branch, '/supplier-payments', payments) : null,
    finance && can('purchasing.return.read') ? read(branch, '/supplier-returns', returns) : null,
  ]);
  return {
    stock,
    ready: awaiting,
    bills: i?.invoices,
    payments: p?.payments,
    returns: r?.returns,
  };
}
export type Data = Awaited<ReturnType<typeof load>>;
export async function invoiceOptions(branch: string) {
  const [result, directory] = await Promise.all([
    read(branch, '/purchase-receipts', eligible),
    supplierList(branch),
  ]);
  return { ...result, suppliers: directory.suppliers.filter((s) => s.isActive) };
}
export const paymentOptions = (branch: string) => read(branch, '/payment-methods', methods);
/** Minor units in the branch currency, for the read-only receiving summary. */
export const moneyText = (currency: { code: string; scale: number }, minor: string) =>
  amount(minor, currency.scale, currency.code);
/** Six-decimal scaled unit cost expressed in the currency's minor units. */
export function baseCost(scaled: string, scale: number) {
  const divisor = 10n ** BigInt(6 - scale);
  return String((BigInt(scaled) + divisor / 2n) / divisor);
}
/** Read-only lines inherited from the posted goods receipt. */
export async function billLines(branch: string, id: string) {
  const result = invoiceDetail.parse(
    await api.request('/purchase-invoices/' + encodeURIComponent(id)),
  );
  if (result.invoice.id !== id || result.invoice.branch_id !== branch)
    throw new Error('تغيّر الفرع أو الفاتورة. أعد تحميل الصفحة.');
  return result.invoice.lines;
}
export const returnOptions = (branch: string, id: string) =>
  read(branch, '/purchase-invoices/' + encodeURIComponent(id) + '/returnable-lines', returnable);
export async function products(branch: string, search: string) {
  const result = list.parse(
    await api.request(
      '/catalog/products?active=1&limit=100&search=' + encodeURIComponent(search.trim()),
    ),
  );
  if (result.branchId !== branch) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
  return result.products;
}
export async function units(id: string, at: string) {
  const result = z
    .object({ productId: z.literal(id), units: z.array(unit) })
    .parse(await api.request('/catalog/products/' + encodeURIComponent(id) + '/units'));
  return result.units.filter(
    (u) => u.canPurchase && u.validFrom <= at && (!u.validTo || u.validTo > at),
  );
}
export function payment(b: Bill, input: string) {
  const n = toMinor(input, b.currency_minor_scale);
  if (!BigInt(n) || BigInt(n) > BigInt(b.outstanding_minor))
    throw new Error('أدخل مبلغًا موجبًا لا يتجاوز المتبقي.');
  return { amountMinor: n, allocations: [{ invoiceId: b.id, amountMinor: n }] };
}
export function credit(b: Bill, l: ReturnLine, input: string) {
  const quantityBase = toMinor(input, 0),
    n = BigInt(quantityBase);
  if (!n || n > BigInt(l.returnable_quantity_base))
    throw new Error('الكمية تتجاوز المتاح للإرجاع أو تساوي صفرًا.');
  const divisor = 10n ** BigInt(6 - b.currency_minor_scale),
    minor = (2n * n * BigInt(l.original_unit_cost_scaled) + divisor) / (2n * divisor);
  if (!minor || minor > BigInt(b.outstanding_minor))
    throw new Error('قيمة المرتجع يجب أن تكون موجبة ولا تتجاوز المستحق.');
  return {
    minor: String(minor),
    lines: [{ quantityBase, receiptLineId: l.receipt_line_id, locationId: l.location_id }],
  };
}
export function calculateLine(
  p: Product,
  u: Unit,
  stock: Receiving,
  receipt: Receipt,
  f: Record<string, string>,
) {
  const batchNumber = f.batch || null,
    expiryDate = f.expiry || null,
    manufacturedDate = f.manufactured || null;
  if (p.trackingPolicy !== 'not_tracked' && !batchNumber) throw new Error('رقم الدفعة مطلوب.');
  if (p.trackingPolicy === 'batch_expiry_required' && !expiryDate)
    throw new Error('تاريخ انتهاء الصلاحية مطلوب.');
  if (expiryDate && expiryDate <= today()) throw new Error('يجب أن تكون الصلاحية في المستقبل.');
  if (manufacturedDate && manufacturedDate > receipt.receivedAt.slice(0, 10))
    throw new Error('لا يجوز أن يكون الإنتاج بعد الاستلام.');
  const n = BigInt(u.toBaseNumerator),
    d = BigInt(u.toBaseDenominator);
  let q = BigInt(toMinor(f.quantity ?? '', 6)),
    den = 1000000n;
  while (den > 1n && q % 10n === 0n) {
    q /= 10n;
    den /= 10n;
  }
  let base: bigint;
  try {
    base = convertToBase({
      quantityNumerator: String(q),
      quantityDenominator: Number(den),
      conversionNumerator: u.toBaseNumerator,
      conversionDenominator: u.toBaseDenominator,
      precisionPolicy: u.precisionPolicy,
    });
  } catch {
    throw new Error('تحقق من دقة وحدة الشراء. يجب أن تتحول الكمية إلى عدد صحيح موجب بوحدة الأساس.');
  }
  const rejected = BigInt(toMinor(f.rejected || '0', 0));
  if (rejected > base || (!stock.quarantine && rejected))
    throw new Error('تحقق من المرفوض ووجود موقع حجر نشط.');
  const cost = (2n * BigInt(toMinor(f.cost ?? '', 6)) * d + n) / (2n * n);
  if (!cost || base * cost > 9223372036854775807n)
    throw new Error('التكلفة بعد التحويل صفر أو تتجاوز الحد المدعوم.');
  return {
    accepted: String(base - rejected),
    body: {
      productId: p.id,
      productUnitId: u.id,
      locationId: f.location,
      batchNumber,
      expiryDate,
      manufacturedDate,
      quantityNumerator: String(q),
      quantityDenominator: String(den),
      unitCostScaled: String(cost),
      rejectedQuantityBase: String(rejected),
    },
  };
}
export type Plan = {
  change: Change;
  summary: string[];
  /** Shown as a separate confirmation before the review step. */
  warning?: {
    title: string;
    message: string;
    confirmLabel: string;
    /** Cautions such as a short expiry use the shared orange tone, not red. */
    tone?: 'warning';
  };
};
/** Same default as the store setting, for a server that does not send it. */
const EXPIRY_ALERT_DAYS = 90;
export const isShortDated = (expiry: string | null, stock: Receiving) =>
  isNearExpiry(expiry, today(), stock.expiryAlertDays ?? EXPIRY_ALERT_DAYS);
/** Goods are accepted with a short expiry only after an explicit decision. */
export function shortExpiryWarning(name: string, batch: string | null, expiry: string | null, stock: Receiving) {
  if (!expiry || !isShortDated(expiry, stock)) return undefined;
  return {
    title: 'صلاحية قصيرة',
    message:
      `تنتهي صلاحية «${name}»${batch ? ` (الدفعة ${batch})` : ''} في ${expiryDay(expiry)}، والمتبقي ${daysLeft(expiry, today())}. ` +
      `هذا ضمن حد التنبيه المعتمد (${stock.expiryAlertDays ?? EXPIRY_ALERT_DAYS} يومًا). تحقق من التاريخ على العبوة قبل قبول الدفعة.`,
    confirmLabel: 'قبول الصلاحية القصيرة',
    tone: 'warning' as const,
  };
}
/** Arabic agreement for a counted noun without singular/dual/plural guesswork. */
function arabicCount(value: number, forms: [string, string, string, string]): string {
  if (value === 1) return forms[0];
  if (value === 2) return forms[1];
  if (value >= 3 && value <= 10) return `${value} ${forms[2]}`;
  return `${value} ${forms[3]}`;
}

export type DraftAge = {
  hours: number;
  days: number;
  /** Human sentence such as "3 أيام و4 ساعات" or "أقل من ساعة". */
  label: string;
  /** True once a draft has waited a full day without posting. */
  stale: boolean;
};

/** How long a receipt draft has waited since it was created (UTC, never negative). */
export function draftAge(receivedAt: string, now: Date = new Date()): DraftAge {
  const created = Date.parse(receivedAt);
  if (!Number.isFinite(created)) return { hours: 0, days: 0, label: 'تاريخ غير معروف', stale: false };
  const hours = Math.max(0, Math.floor((now.getTime() - created) / 3_600_000));
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const dayText = arabicCount(days, ['يوم واحد', 'يومان', 'أيام', 'يومًا']);
  const hourText = arabicCount(rest, ['ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة']);
  const label = hours < 1
    ? 'أقل من ساعة'
    : days === 0
      ? hourText
      : rest === 0
        ? dayText
        : `${dayText} و${hourText}`;
  return { hours, days, label, stale: hours >= 24 };
}

export type ReceiptImpact = {
  lines: number;
  acceptedBase: bigint;
  rejectedBase: bigint;
  /** Accepted quantity valued at each line's unit cost, in currency minor units. */
  valueMinor: bigint;
};

/**
 * Stock and money effect of posting a receipt: accepted base units enter stock,
 * rejected units go to quarantine, and the receipt value is the accepted
 * quantity times the line's scaled unit cost (rounded per line like the UI).
 */
export function receiptImpact(
  receipt: Pick<Receipt, 'lines'>,
  minorUnitScale: number,
): ReceiptImpact {
  const divisor = 10n ** BigInt(6 - minorUnitScale);
  let acceptedBase = 0n, rejectedBase = 0n, valueMinor = 0n;
  for (const line of receipt.lines) {
    const quantity = BigInt(line.quantity);
    const rejected = BigInt(line.rejected);
    const accepted = quantity > rejected ? quantity - rejected : 0n;
    acceptedBase += accepted;
    rejectedBase += rejected;
    const unitMinor = (BigInt(line.cost) + divisor / 2n) / divisor;
    valueMinor += accepted * unitMinor;
  }
  return { lines: receipt.lines.length, acceptedBase, rejectedBase, valueMinor };
}

export const post = (path: string, body: Change['body'], ...summary: string[]): Plan => ({
  change: { path, body, method: 'POST' },
  summary,
});
