import { z } from 'zod';
import { api } from '../dashboard';
import { PlatformApiError } from '../../../server/public/platform-api.js';

export const policies = {
  batch_expiry_required: 'دفعة وصلاحية',
  batch_required_only: 'تتبّع الدفعة',
  not_tracked: 'دون تتبّع',
};
const policy = z.enum(['batch_expiry_required', 'batch_required_only', 'not_tracked']);
const bit = z.union([z.literal(0), z.literal(1)]).transform(Boolean);
const text = z.string();
const item = z.object({ id: text, name: text, code: text, isActive: bit });
const category = item.extend({ parentId: text.nullable(), trackingPolicy: policy });
const unit = item.extend({ symbol: text.nullable(), precisionPolicy: z.enum(['integer', 'decimal']) });
export const product = z.object({
  id: text,
  name: text,
  sku: text,
  genericName: text.nullable(),
  categoryId: text.nullable(),
  baseUnitId: text,
  trackingPolicy: policy,
  isSplittable: z.boolean(),
  isActive: z.boolean(),
  requiresPrescription: z.boolean(),
});
export const list = z.object({ branchId: text, products: z.array(product) });
const detail = z.object({
  branchId: text,
  product: product.extend({
    isSplittable: bit,
    canManageLifecycle: z.boolean(),
    hasInventoryHistory: z.boolean(),
  }),
  units: z.array(
    z.object({
      id: text,
      name: text,
      unitId: text,
      versionNo: z.int(),
      toBaseNumerator: text,
      toBaseDenominator: text,
      canPurchase: bit,
      canSell: bit,
      validTo: text.nullable(),
    }),
  ),
  barcodes: z.array(z.object({ id: text, code: text, productUnitId: text, isPrimary: bit })),
  prices: z.array(
    z.object({
      unitName: text,
      currencyCode: text,
      minorUnitScale: z.int(),
      amountMinor: text,
      source: z.enum(['branch', 'global']),
    }),
  ),
  currencies: z.array(z.object({ code: text, name: text, minorUnitScale: z.int() })),
});
export type Detail = z.infer<typeof detail>;
export type Product = z.infer<typeof product>;
export type Category = z.infer<typeof category>;
export type Unit = z.infer<typeof unit>;
export type Taxonomy = { categories: Category[]; units: Unit[] };
export type Section = 'products' | 'categories' | 'units';
export type Access = { manage: boolean; price: boolean; branchId: string; branchName: string };
export const pathFor = (kind: Section, id?: string) =>
  '/catalog/' + kind + (id ? '/' + encodeURIComponent(id) : '');
async function readOptions<T extends { code: string }>(
  kind: 'categories' | 'units',
  schema: z.ZodType<T>,
) {
  const result: T[] = [];
  let afterCode = '';
  for (;;) {
    const q = new URLSearchParams({ includeInactive: 'true' });
    if (afterCode) q.set('afterCode', afterCode);
    const data = await api.request('/catalog/' + kind + '?' + q);
    const page = z.array(schema).parse(data[kind]);
    result.push(...page);
    if (page.length < 100) return result;
    const next = page[page.length - 1].code;
    if (next === afterCode) throw new Error('تعذّر متابعة تحميل بيانات الدليل.');
    afterCode = next;
  }
}
export async function taxonomy(): Promise<Taxonomy> {
  const [categories, units] = await Promise.all([
    readOptions('categories', category),
    readOptions('units', unit),
  ]);
  return { categories, units };
}
export async function readProduct(id: string, branchId: string) {
  const result = detail.parse(await api.request(pathFor('products', id)));
  if (result.branchId !== branchId || result.product.id !== id)
    throw new Error('تغيّر سياق العرض. أعد تحميل الدليل.');
  return result;
}
export function message(error: unknown) {
  if (error instanceof PlatformApiError) {
    if (error.status === 401 || error.code === 'CSRF_TOKEN_MISSING') {
      location.replace('/login.html?returnTo=%2Fapp%2Fcatalog');
      return 'انتهت الجلسة.';
    }
    if (error.code === 'BARCODE_NOT_FOUND') return 'لا يوجد صنف نشط بهذا الباركود.';
    if (error.status === 403) return 'ليست لديك صلاحية لهذا الإجراء في الفرع.';
    if (error.message.includes('on-hand')) return 'لا يمكن أرشفة صنف له رصيد أو حجز.';
    if (error.message.includes('weaken')) return 'لا يمكن تخفيف سياسة التتبع المحددة في التصنيف.';
    if (error.status === 409 && !/[ء-ي]/.test(error.message))
      return 'التغيير يتعارض مع سجل مرتبط أو بيانات موجودة.';
  }
  return error instanceof Error && /[ء-ي]/.test(error.message)
    ? error.message
    : 'تعذّر إتمام الطلب. تحقق من الاتصال والبيانات ثم أعد المحاولة.';
}
export function toMinor(input: string, scale: number) {
  const value = input
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace('٫', '.');
  const [whole, fraction = ''] = value.split('.');
  if (!/^\d+(\.\d+)?$/.test(value) || fraction.length > scale)
    throw new Error(`أدخل مبلغًا موجبًا أو صفرًا بدقة لا تتجاوز ${scale} منازل عشرية.`);
  const amount = BigInt(whole + fraction.padEnd(scale, '0'));
  if (amount > 9223372036854775807n) throw new Error('المبلغ أكبر من الحد المسموح.');
  return String(amount);
}
export function displayMinor(value: string, scale: number) {
  const digits = value.padStart(scale + 1, '0');
  return scale ? digits.slice(0, -scale) + '.' + digits.slice(-scale) : digits;
}
export type Change = {
  path: string;
  method: 'POST' | 'PATCH';
  body: Record<string, unknown>;
  timed?: boolean;
};
// Retain both timestamp and key for explicit retries of the same operation.
export function writer(branchId: string) {
  let last: string | undefined;
  let options: { method: string; body: Record<string, unknown>; idempotencyKey: string };
  return async (change: Change) => {
    const signature = JSON.stringify(change);
    if (last !== signature) {
      const idempotencyKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
        v.toString(16).padStart(2, '0'),
      ).join('');
      options = {
        method: change.method,
        idempotencyKey,
        body: {
          ...change.body,
          expectedBranchId: branchId,
          ...(change.timed ? { effectiveAt: new Date().toISOString() } : {}),
        },
      };
      last = signature;
    }
    const response = await api.request(change.path, options);
    last = undefined;
    return response;
  };
}
