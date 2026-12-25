import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api, login } from '../dashboard';
import { getErrorMessage, isApiError } from '../lib/errors';
import { formatNumber } from '../lib/formatters';
import {
  inventoryOverviewSchema,
  stockBatchSchema,
  stockMovementHistorySchema,
  storageLocationType,
} from '../contracts/inventory';
import { digits } from '../contracts/shared';
import type {
  BatchStatus,
  InventoryOverview,
  StockBalance,
  StockBatch,
  StockMovementHistory,
  StockMovementType,
} from '../../../server/contracts/inventory.js';
import type { Change } from '../command';

export type Stock = InventoryOverview;
export type Balance = StockBalance;
export type Batch = StockBatch;
export type History = StockMovementHistory;
export const types: Record<StockMovementType, string> = {
  receipt: 'استلام',
  transfer: 'تحويل',
  adjustment_gain: 'تسوية زيادة',
  adjustment_loss: 'تسوية نقص',
  issue: 'صرف',
  return_in: 'مرتجع وارد',
  return_out: 'مرتجع صادر',
  reversal: 'عكس حركة',
};
function verify<T extends { branchId: string }>(data: T, branchId: string) {
  if (data.branchId !== branchId) throw new Error('تغيّر الفرع النشط. أعد تحميل الصفحة.');
  return data;
}
export async function readStock(branchId: string) {
  return verify(inventoryOverviewSchema.parse(await api.request('/inventory/overview')), branchId);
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
  return verify(
    stockMovementHistorySchema.parse(await api.request('/inventory/movements?' + query)),
    branchId,
  );
}
export function message(error: unknown) {
  if (isApiError(error)) {
    if (error.status === 401 || error.code === 'CSRF_TOKEN_MISSING') {
      login();
      return 'انتهت الجلسة.';
    }
    if (error.status === 403) return 'ليست لديك صلاحية لتنفيذ هذا الطلب في الفرع.';
    if (error.code === 'IDEMPOTENCY_CONFLICT') return 'تعارض في طلب الحركة. راجع السجل قبل المتابعة.';
  }
  return getErrorMessage(error, 'تعذّر تأكيد النتيجة. تحقق من الاتصال وراجع سجل الفرع.');
}
export const fmt = (value: string) => formatNumber(BigInt(value));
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
  const quantityBase = draft.quantity.trim().replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) % 16));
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

/**
 * One layout per viewport: the media query result is mirrored into state so a
 * screen mounts either the table or the card list — never both. Mirrors the
 * reports workspace hook so every page switches at the same 820px step.
 */
export function useNarrow(query = '(max-width: 820px)') {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return narrow;
}

/** The two stock location kinds the platform contract accepts. */
export const locationKinds = { saleable: 'مخزون بيع', quarantine: 'موقع حجر' } as const;
export type LocationKind = keyof typeof locationKinds;

/** `POST /inventory/locations` returns the created row with a camel-case kind. */
export const createdLocationSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  code: z.string(),
  name: z.string(),
  locationType: storageLocationType,
});
export const createdLocationResponse = z.object({ location: createdLocationSchema });
export type CreatedLocation = z.infer<typeof createdLocationSchema>;

/**
 * Local plan for the one write this page adds: the server accepts `inventory.adjust`
 * and an idempotency key, normalises the code to upper case, and audits the creation.
 */
export function locationPlan(kind: string, code: string, name: string) {
  const normalizedCode = code.trim().toUpperCase();
  const displayName = name.trim();
  if (!normalizedCode || normalizedCode.length > 64)
    throw new Error('أدخل رمزًا للموقع لا يقل عن حرف ولا يتجاوز 64 حرفًا.');
  if (!displayName || displayName.length > 128)
    throw new Error('أدخل اسمًا للموقع لا يتجاوز 128 حرفًا.');
  if (!Object.hasOwn(locationKinds, kind)) throw new Error('اختر نوع الموقع المخزني.');
  return {
    change: {
      method: 'POST' as const,
      path: '/inventory/locations',
      body: { code: normalizedCode, name: displayName, locationType: kind },
    },
    review: [
      `${displayName} · ${normalizedCode}`,
      `النوع: ${locationKinds[kind as LocationKind]}`,
      normalizedCode === code.trim()
        ? 'سيُسجَّل الموقع في سجل الفرع ويظهر فورًا في القوائم.'
        : `سيُسجَّل الرمز بحروف كبيرة: ${normalizedCode}`,
    ],
  };
}

/** `GET /inventory/batches?productId=` also carries the batch purchase cost. */
export const productBatchSchema = stockBatchSchema.extend({
  original_unit_cost_scaled: digits,
});
export const productBatchesSchema = z.object({ batches: z.array(productBatchSchema) });
export type ProductBatch = z.infer<typeof productBatchSchema>;

/** One request per opened product, never one per table row. */
export async function batchesFor(productId: string) {
  const result = productBatchesSchema.parse(
    await api.request('/inventory/batches?productId=' + encodeURIComponent(productId)),
  );
  if (result.batches.some((batch) => batch.product_id !== productId))
    throw new Error('تغيّر الصنف المعروض. أعد تحميل الصفحة.');
  return result.batches;
}

/** Six-decimal scaled unit cost shown without inventing a currency for the branch. */
export function scaledCost(value: string) {
  const scaled = BigInt(value);
  const whole = scaled / 1000000n;
  const fraction = (scaled % 1000000n)
    .toString()
    .padStart(6, '0')
    .replace(/0+$/, '');
  return fraction ? `${formatNumber(whole)}.${fraction}` : formatNumber(whole);
}
