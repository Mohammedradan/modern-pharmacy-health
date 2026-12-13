import { z } from 'zod';
import { api, login } from '../dashboard';
import { PlatformApiError } from '../../../server/public/platform-api.js';
import type { Change } from '../command';

const text = z.string();
const quantity = text.regex(/^\d+$/);
const stock = z.object({
  product_id: text,
  sku: text,
  product_name: text,
  batch_number: text.nullable(),
  expiry_date: text.nullable(),
  is_expired: z.boolean(),
  on_hand_base: quantity,
  reserved_base: quantity,
  available_base: quantity,
});
const status = z.enum(['active', 'blocked', 'quarantine', 'expired']);
const balance = stock.extend({
  batch_id: text,
  location_id: text,
  location_name: text,
  location_code: text,
  batch_status: status,
});
const batch = stock.extend({ id: text, status, received_at: text, unit: text });
const overview = z.object({
  branchId: text,
  asOf: text,
  balances: z.array(balance),
  batches: z.array(batch),
  locations: z.array(
    z.object({ id: text, name: text, code: text, type: z.enum(['saleable', 'quarantine']) }),
  ),
  alerts: z.object({
    lowStockBase: z.int(),
    expiryDays: z.int(),
    lowStock: z.int(),
    nearExpiry: z.int(),
    alerts: z.array(
      z.object({
        kind: z.enum(['lowStock', 'nearExpiry']),
        sku: text,
        name: text,
        unit: text,
        quantity,
        expiryDate: text.nullable(),
        batchId: text.nullable(),
      }),
    ),
  }),
});
export type Stock = z.infer<typeof overview>;
export type Balance = z.infer<typeof balance>;
export type Batch = z.infer<typeof batch>;
export const types = {
  receipt: 'استلام',
  transfer: 'تحويل',
  adjustment_gain: 'تسوية زيادة',
  adjustment_loss: 'تسوية نقص',
  issue: 'صرف',
  return_in: 'مرتجع وارد',
  return_out: 'مرتجع صادر',
  reversal: 'عكس حركة',
};
const history = z.object({
  branchId: text,
  hasMore: z.boolean(),
  rows: z.array(
    z.object({
      id: text,
      movementId: text,
      type: z.enum(Object.keys(types) as (keyof typeof types)[]),
      postedAt: text,
      reason: text.nullable(),
      name: text,
      sku: text,
      batchNumber: text.nullable(),
      unit: text,
      origin: text.nullable(),
      destination: text.nullable(),
      quantity,
    }),
  ),
});
export type History = z.infer<typeof history>;
function verify<T extends { branchId: string }>(data: T, branchId: string) {
  if (data.branchId !== branchId) throw new Error('تغيّر الفرع النشط. أعد تحميل الصفحة.');
  return data;
}
export async function readStock(branchId: string) {
  return verify(overview.parse(await api.request('/inventory/overview')), branchId);
}
export async function movements(
  branchId: string,
  search: string,
  location: string,
  type: string,
  page: number,
) {
  const query = new URLSearchParams({
    search: search.trim(),
    location,
    type,
    offset: String((page - 1) * 12),
  });
  return verify(history.parse(await api.request('/inventory/movements?' + query)), branchId);
}
export function message(error: unknown) {
  if (error instanceof PlatformApiError) {
    if (error.status === 401 || error.code === 'CSRF_TOKEN_MISSING') {
      login();
      return 'انتهت الجلسة.';
    }
    if (error.status === 403) return 'ليست لديك صلاحية لتنفيذ هذا الطلب في الفرع.';
    if (error.code === 'IDEMPOTENCY_CONFLICT') return 'تعارض في طلب الحركة. راجع السجل قبل المتابعة.';
  }
  return error instanceof Error && /[ء-ي]/.test(error.message)
    ? error.message
    : 'تعذّر تأكيد النتيجة. تحقق من الاتصال وراجع سجل الفرع.';
}
export const fmt = (v: string) => BigInt(v).toLocaleString('en-US');
export type Operation = 'transfer' | 'gain' | 'loss' | 'block' | 'unblock';
export type Draft = {
  op: Operation;
  batchId: string;
  locationId: string;
  destination: string;
  quantity: string;
  reason: string;
};
export function prepare(data: Stock, draft: Draft): { change: Change; review: string[] } {
  const { op, batchId, locationId, destination } = draft;
  const batch = data.batches.find((b) => b.id === batchId);
  const reason = draft.reason.trim();
  if (!batch || !reason || reason.length > 500) throw new Error('حدّد الدفعة واكتب سبب العملية.');
  const review = [
    batch.product_name + ' · ' + batch.sku,
    'الدفعة: ' + (batch.batch_number ?? 'بلا رقم'),
    'السبب: ' + reason,
  ];
  if (op === 'block' || op === 'unblock') {
    if (op === 'block' && BigInt(batch.reserved_base) > 0n)
      throw new Error('لا يمكن حظر دفعة لها حجوزات نشطة.');
    if (op === 'block' ? batch.status !== 'active' : batch.status !== 'blocked' || batch.is_expired)
      throw new Error('حالة الدفعة لا تسمح بهذا التغيير.');
    return {
      change: {
        method: 'POST',
        path: `/inventory/batches/${encodeURIComponent(batchId)}/status`,
        body: { reason, blocked: op === 'block' },
      },
      review,
    };
  }
  const quantityBase = draft.quantity.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632));
  if (!/^[1-9]\d{0,18}$/.test(quantityBase) || BigInt(quantityBase) > 9223372036854775807n)
    throw new Error('أدخل كمية صحيحة موجبة بالوحدة الأساسية.');
  const qty = BigInt(quantityBase);
  const from = data.locations.find((l) => l.id === locationId);
  const to = data.locations.find((l) => l.id === destination);
  const row = (id: string) => data.balances.find((b) => b.batch_id === batchId && b.location_id === id);
  const source = row(locationId);
  if (!from) throw new Error('اختر موقع التخزين.');
  if (op !== 'gain' && qty > BigInt(source?.available_base ?? '0'))
    throw new Error('الكمية تتجاوز المتاح بعد خصم المحجوز.');
  if (op === 'transfer' && (!to || to === from)) throw new Error('اختر موقعًا آخر للتحويل.');
  if (op === 'transfer' && from.type === 'quarantine' && to?.type === 'saleable')
    throw new Error('يتطلب الخروج من الحجر إفراجًا بعد الفحص.');
  if (
    (op === 'gain' ? from : op === 'transfer' ? to : null)?.type === 'saleable' &&
    (batch.is_expired || batch.status !== 'active')
  )
    throw new Error('لا يمكن إدخال دفعة غير صالحة إلى مخزون البيع.');
  const before = BigInt(source?.on_hand_base ?? '0');
  review.push(
    `الكمية: ${fmt(quantityBase)} ${batch.unit}`,
    `${from.name}: من ${before} إلى ${op === 'gain' ? before + qty : before - qty}`,
  );
  const body = { batchId, productId: batch.product_id, quantityBase, reason };
  if (op === 'transfer' && to) {
    const target = BigInt(row(destination)?.on_hand_base ?? '0');
    review.push(`${to.name}: من ${target} إلى ${target + qty}`);
    return {
      review,
      change: {
        method: 'POST',
        path: '/inventory/transfers',
        body: { ...body, fromLocationId: locationId, toLocationId: destination },
      },
    };
  }
  return {
    review,
    change: {
      method: 'POST',
      path: '/inventory/adjustments',
      body: { ...body, locationId, direction: op },
    },
  };
}
