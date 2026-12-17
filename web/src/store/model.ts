import { z } from 'zod';
import { api } from '../dashboard';
import { invalidateSummaryCache } from '../summary-cache';
import { convertToBase } from '../lib/quantity';
import { authPath, sessionUser, destinationFor } from '../lib/session';
import { isApiError, isRecord } from '../lib/errors';
import type { PlatformRequestOptions } from '../lib/api-client';
const text = z.string(),
  id = text.min(1).max(128),
  flag = z.boolean(),
  amount = text.regex(/^\d{1,21}$/),
  scale = z.int().min(0).max(6);
const branch = z.object({
  id,
  name: text,
  pharmacyDisplayName: text,
  pharmacyPhone: text,
  whatsappUrl: text,
  whatsappPhone: text,
  allowDelivery: flag,
  allowPickup: flag,
  currencyCode: text,
  minorUnitScale: scale,
  showDemoBanner: flag,
});
const settings = z.object({
  pharmacyName: text,
  announcement: text.nullable(),
  workingHours: text,
  contactPhone: text,
  ordersEnabled: flag,
  maintenanceMode: flag,
});
const unit = z.object({
  productUnitId: id,
  name: text,
  precisionPolicy: z.enum(['integer', 'decimal']),
  conversionNumerator: amount,
  conversionDenominator: amount,
  price: z.object({ amountMinor: amount, currencyCode: text }),
  isAvailable: flag,
});
const product = z.object({
  id,
  name: text,
  genericName: text.nullable(),
  categoryName: text.nullable(),
  requiresPrescription: flag,
  units: z.array(unit).min(1),
});
export type Branch = z.infer<typeof branch>;
export type Product = z.infer<typeof product>;
export type Unit = z.infer<typeof unit>;
export type Customer = { viewerId: string; id: string; displayName: string; canOrder: boolean };
export const login = authPath('/app/login', '/app/store#cart');
export const register = authPath('/app/register', '/app/store#cart');
export async function start() {
  const [list, pub, user] = await Promise.all([
    api.request('/storefront/branches'),
    api.request('/storefront/public-settings'),
    sessionUser(api),
  ]);
  let customer: Customer | null = null;
  if (user) {
    if (
      user.entity ||
      !user.roles.includes('customer') ||
      user.roles.some((r: string) => r !== 'customer') ||
      !user.permissions.includes('customer.self.read')
    ) {
      location.replace(destinationFor(user));
      throw Error();
    }
    const me = z
      .object({
        viewerId: z.literal(user.id),
        canOrder: flag,
        customer: z.object({ id, displayName: text }),
      })
      .parse(await api.request('/customer/me?workspace=1'));
    customer = { ...me.customer, viewerId: me.viewerId, canOrder: me.canOrder };
  }
  return {
    branches: z.array(branch).parse(isRecord(list) ? list.branches : undefined),
    settings: settings.parse(isRecord(pub) ? pub.settings : undefined),
    customer,
  };
}
export type Shop = Awaited<ReturnType<typeof start>>;
export async function catalog(
  b: Branch,
  search: string,
  categoryId: string,
  cursor: string,
  signal: AbortSignal,
) {
  const q = new URLSearchParams({ workspace: '1', search, limit: '20' });
  if (categoryId) q.set('categoryId', categoryId);
  if (cursor) q.set('afterSku', cursor);
  const options: PlatformRequestOptions = { method: 'GET', signal };
  const data = z
    .object({
      branch,
      products: z.array(product),
      categories: z.array(z.object({ id, name: text })),
      nextCursor: text.nullable(),
    })
    .parse(await api.request(`/storefront/branches/${encodeURIComponent(b.id)}/products?${q}`, options));
  if (
    data.branch.id !== b.id ||
    data.branch.currencyCode !== b.currencyCode ||
    data.branch.minorUnitScale !== b.minorUnitScale ||
    data.products.some((p) => p.units.some((u) => u.price.currencyCode !== b.currencyCode))
  )
    throw Error();
  return data;
}
export function money(value: string, scale: number, code: string) {
  const padded = value.padStart(scale + 1, '0');
  return (
    BigInt(scale ? padded.slice(0, -scale) : padded).toLocaleString('en-US') +
    (scale && !/^0+$/.test(padded.slice(-scale)) ? '.' + padded.slice(-scale) : '') +
    ' ' +
    (code === 'YER' ? 'ر.ي' : code)
  );
}

export function formatDate(value: string) {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('ar-YE-u-nu-latn', { dateStyle: 'medium' }).format(parsed);
}
const item = z.object({
  productId: id,
  productName: text,
  category: text,
  requiresPrescription: flag,
  unit,
  quantity: text.max(26),
});
export type Item = z.infer<typeof item>;
export function digits(s: string) {
  return s
    .trim()
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) % 16))
    .replace('٫', '.');
}
export function rational(value: string) {
  const s = digits(value);
  if (!/^\d{1,19}(?:\.\d{1,6})?$/.test(s)) throw Error();
  const [whole, f = ''] = s.split('.');
  const n = BigInt(whole + f),
    d = 10n ** BigInt(f.length);
  if (!n) throw Error();
  let a = n,
    b = d;
  while (b) [a, b] = [b, a % b];
  return { quantityNumerator: String(n / a), quantityDenominator: String(d / a) };
}
export function step(value: string, direction: number) {
  const s = digits(value);
  rational(s);
  const [whole = '0', f = ''] = s.split('.');
  const n = BigInt(whole) + BigInt(direction);
  if (n < 0n || (!n && !BigInt(f))) return String(BigInt(whole)) + (f ? '.' + f : '');
  return String(n) + (f ? '.' + f : '');
}
export function lines(items: Item[]) {
  if (!items.length || items.length > 50) throw Error();
  return items.map(({ productId, unit, quantity }) => {
    const q = rational(quantity);
    convertToBase({ ...unit, ...q, quantityDenominator: Number(q.quantityDenominator) });
    return { productId, productUnitId: unit.productUnitId, ...q };
  });
}
export function add(items: Item[], p: Product, u: Unit) {
  if (!u.isAvailable) throw Error();
  const old = items.find((i) => i.unit.productUnitId === u.productUnitId);
  if (!old && items.length >= 50) throw Error();
  const next = {
    productId: p.id,
    productName: p.name,
    category: p.categoryName ?? '',
    requiresPrescription: p.requiresPrescription,
    unit: u,
    quantity: old ? step(old.quantity, 1) : '1',
  };
  return old ? items.map((i) => (i === old ? next : i)) : [...items, next];
}
// This tab only. Never store a quote, address, note, order or customer profile.
const cartKey = 'store.cart.v1';
export function save(branchId: string | undefined, items: Item[], owner: string | null) {
  try {
    sessionStorage.setItem(cartKey, JSON.stringify({ branchId, items, owner }));
    return true;
  } catch {
    return false;
  }
}
export function restore(shop: Shop) {
  const first = { branchId: shop.branches[0]?.id, items: [] as Item[] };
  try {
    const data = z
      .object({ branchId: id, owner: id.nullable(), items: z.array(item).max(50) })
      .parse(JSON.parse(sessionStorage.getItem(cartKey) ?? 'null'));
    if (
      (data.owner !== null && data.owner !== shop.customer?.id) ||
      !shop.branches.some((b) => b.id === data.branchId) ||
      new Set(data.items.map((i) => i.unit.productUnitId)).size !== data.items.length
    )
      return first;
    return { branchId: data.branchId, items: data.items };
  } catch {
    return first;
  }
}
export const clear = () => {
  try {
    sessionStorage.removeItem(cartKey);
  } catch {}
};
const quoted = z.object({
  productId: id,
  productUnitId: id,
  productName: text,
  unitName: text,
  requiresPrescription: flag,
  quantityNumerator: amount,
  quantityDenominator: amount,
  requestedBaseQuantity: amount,
  unitPriceMinor: amount,
  lineTotalMinor: amount,
  available: flag,
  currencyCode: text,
});
const quote = z.object({
  branchId: id,
  currencyCode: text,
  minorUnitScale: scale,
  lines: z.array(quoted),
  totalMinor: amount,
  deliveryFeeMinor: amount,
  taxMinor: amount,
  minimumOrderMinor: amount,
  allAvailable: flag,
  maintenanceMode: flag,
  ordersEnabled: flag,
});
export type Quote = z.infer<typeof quote>;
export async function price(b: Branch, items: Item[], viewerId: string) {
  const requested = lines(items);
  const options: PlatformRequestOptions = { method: 'POST', body: { branchId: b.id, lines: requested } };
  const result = await api.request('/storefront/quote?workspace=1', options);
  const { quote: q } = z.object({ viewerId: z.literal(viewerId), quote }).parse(result);
  if (
    q.branchId !== b.id ||
    q.currencyCode !== b.currencyCode ||
    q.minorUnitScale !== b.minorUnitScale ||
    q.lines.length !== requested.length ||
    q.lines.some((l, i) => {
      const r = requested[i];
      return (
        !r ||
        l.currencyCode !== q.currencyCode ||
        r.productId !== l.productId ||
        r.productUnitId !== l.productUnitId ||
        r.quantityNumerator !== l.quantityNumerator ||
        r.quantityDenominator !== l.quantityDenominator ||
        BigInt(l.lineTotalMinor) !==
          (BigInt(l.unitPriceMinor) * BigInt(r.quantityNumerator) + BigInt(r.quantityDenominator) / 2n) /
            BigInt(r.quantityDenominator)
      );
    }) ||
    q.lines.reduce((sum, l) => sum + BigInt(l.lineTotalMinor), 0n) !== BigInt(q.totalMinor)
  )
    throw Error();
  return q;
}
export function blocked(q: Quote) {
  if (q.maintenanceMode || !q.ordersEnabled) return 'استقبال الطلبات متوقف مؤقتًا.';
  if (!q.allAvailable || q.lines.some((l) => !l.available)) return 'بعض الكميات غير متوفرة. عدّل السلة.';
  if (BigInt(q.totalMinor) < BigInt(q.minimumOrderMinor))
    return 'الحد الأدنى للطلب ' + money(q.minimumOrderMinor, q.minorUnitScale, q.currencyCode);
  return '';
}
export function total(q: Quote, delivery: boolean) {
  return String(
    BigInt(q.totalMinor) + BigInt(q.taxMinor) + (delivery ? BigInt(q.deliveryFeeMinor) : 0n),
  );
}
export function orderBody(
  b: Branch,
  c: Customer,
  q: Quote,
  delivery: boolean,
  address: string[],
  notes: string,
) {
  const parts = address.map((s) => s.trim());
  const deliveryAddress = delivery ? parts.join('، ') : null;
  if (
    !c.canOrder ||
    blocked(q) ||
    q.branchId !== b.id ||
    (delivery ? !b.allowDelivery : !b.allowPickup) ||
    (delivery && (parts.length !== 3 || parts.some((s) => !s) || deliveryAddress!.length > 1000)) ||
    notes.length > 500
  )
    throw Error();
  return {
    branchId: b.id,
    deliveryMethod: delivery ? 'delivery' : 'pickup',
    deliveryAddress,
    deliveryNotes: notes.trim() || null,
    lines: q.lines.map(({ productId, productUnitId, quantityNumerator, quantityDenominator }) => ({
      productId,
      productUnitId,
      quantityNumerator,
      quantityDenominator,
    })),
    expectedReview: {
      customerId: c.id,
      currencyCode: q.currencyCode,
      minorUnitScale: q.minorUnitScale,
      taxMinor: q.taxMinor,
      deliveryFeeMinor: delivery ? q.deliveryFeeMinor : '0',
      lines: q.lines.map((l) => ({
        productId: l.productId,
        productUnitId: l.productUnitId,
        baseQuantity: l.requestedBaseQuantity,
        quotedUnitPriceMinor: l.unitPriceMinor,
        requiresPrescription: l.requiresPrescription,
      })),
    },
  };
}
export function checkout() {
  let last = '',
    key = '';
  return async (body: ReturnType<typeof orderBody>) => {
    const signature = JSON.stringify(body);
    if (signature !== last) {
      key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('');
      last = signature;
    }
    const options: PlatformRequestOptions = { method: 'POST', body, idempotencyKey: key };
    invalidateSummaryCache();
    const result = await api.request('/storefront/orders', options);
    const order = z
      .object({
        id,
        orderNumber: id,
        branchId: z.literal(body.branchId),
        status: z.literal('submitted'),
        deliveryMethod: z.literal(body.deliveryMethod),
      })
      .parse(isRecord(result) ? result.order : undefined);
    last = '';
    return order.orderNumber;
  };
}
export function problem(e: unknown) {
  if (isApiError(e)) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING')
      return 'انتهت الجلسة. أعد تحميل الصفحة وسجّل الدخول.';
    if (e.status === 403) return 'هذا الحساب غير مخوّل لهذا الإجراء.';
    if (e.status === 409 || e.status === 404)
      return 'تغيّر الحساب أو السعر أو التوفر. حدّث الصفحة وراجع الطلب.';
    if (e.status === 400) return 'تحقق من الكميات والوحدات والعنوان.';
  }
  return 'تعذّر التحقق من البيانات. تحقق من الاتصال وحاول مجددًا.';
}
