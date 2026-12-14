import { z } from 'zod';
import { api, login } from '../dashboard';
import { PlatformApiError } from '../../../server/public/platform-api.js';
import { statuses } from '../orders';
import type { Change } from '../command';
const text = z.string(),
  optional = text.nullable(),
  integer = text.regex(/^\d+$/),
  method = z.enum(['delivery', 'pickup']);
const status = z.enum(Object.keys(statuses) as [string, ...string[]]);
const row = z.object({
  id: text,
  orderNumber: text,
  status,
  contactName: text,
  contactPhone: optional,
  deliveryMethod: method,
  sortAt: text,
  address: optional.optional(),
  notes: optional.optional(),
});
const queue = z.object({
  branchId: text,
  pageSize: z.int().positive(),
  rows: z.array(row),
  counts: z.record(text, z.int().nonnegative()),
  total: z.int().nonnegative(),
  review: z.boolean(),
  dispatch: z.boolean(),
});
const detail = z.object({
  id: text,
  order_number: text,
  status,
  branch_id: text,
  contact_name: text,
  contact_phone: optional,
  delivery_method: method,
  submitted_at: text,
  delivery_address: optional,
  delivery_notes: optional,
  scale: z.int().min(0).max(6),
  handoverReady: z.boolean(),
  hold: z
    .object({ status: z.enum(['active', 'consumed', 'expired', 'released']), expiresAt: text })
    .nullable(),
  lines: z.array(
    z.object({
      id: text,
      name: text,
      sku: text,
      unit: text,
      enteredQuantityNumerator: integer,
      enteredQuantityDenominator: integer,
      quotedUnitPriceMinor: integer.nullable(),
      currencyCode: text,
      requiresPrescription: z.boolean(),
    }),
  ),
  events: z.array(z.object({ eventType: text, toStatus: optional, reason: optional, occurredAt: text })),
  fulfillment: z
    .object({
      id: text,
      status: text,
      deliveryMethod: method,
      courierUserId: optional,
      courierName: optional,
    })
    .nullable(),
});
const roster = z.object({
  branchId: text,
  couriers: z.array(z.object({ id: text, displayName: text, phone: optional })),
});
export type Row = z.infer<typeof row>;
export type Queue = z.infer<typeof queue>;
export type Order = z.infer<typeof detail>;
export type Courier = z.infer<typeof roster>['couriers'][number];
export type Filter = { search: string; status: string; method: string; page: number };
export const tasks: Record<string, string> = { dispatched: 'في الطريق', ready: 'بانتظار الإطلاق' };
export const actions = {
  review: 'بدء المراجعة',
  accept: 'قبول وحجز المخزون',
  reject: 'رفض الطلب',
  prepare: 'بدء التجهيز',
  ready: 'تأكيد الجاهزية',
  'assign-courier': 'إسناد المندوب',
  dispatch: 'إطلاق التوصيل',
  collect: 'تأكيد استلام العميل',
  deliver: 'تأكيد التسليم',
  fail: 'تعذّر التسليم',
  revalidate: 'إعادة للمراجعة',
};
export type Action = keyof typeof actions;
export const date = (v: string) =>
  new Date(v).toLocaleString('ar-YE', { dateStyle: 'medium', timeStyle: 'short' });
export const methodName = (v: string) => (v === 'delivery' ? 'توصيل' : 'استلام من الفرع');
export const quantity = (n: string, d: string) => (d === '1' ? n : n + '/' + d);
export function message(e: unknown) {
  if (e instanceof PlatformApiError) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING') login();
    if (e.status === 403) return 'ليست لديك الصلاحية في هذا الفرع.';
    if (e.status === 404) return 'لم يعد الطلب أو التكليف متاحًا. حدّث القائمة.';
    if (e.code === 'INSUFFICIENT_STOCK') return 'لا يتوفر مخزون صالح يكفي لحجز الطلب.';
    if (e.code === 'BRANCH_CHANGED') return 'تغيّر الفرع. أعد تحميل الصفحة.';
    if (e.message.includes('pharmacist-approved'))
      return 'يلزم اعتماد الوصفة من الصيدلي قبل قبول الطلب.';
    if (e.status === 409) return 'تعارضت العملية مع حالة الطلب. حدّث البيانات قبل المتابعة.';
    if (e.status === 400) return 'تحقق من البيانات المطلوبة.';
  }
  return e instanceof Error && /^[ء-ي]/.test(e.message)
    ? e.message
    : 'تعذّر تأكيد النتيجة. حدّث القائمة وراجع حالة الطلب.';
}
function verify(actual: string, expected: string) {
  if (expected !== actual) throw new Error('تغيّر الفرع. أعد تحميل الصفحة.');
}
export async function readQueue(branchId: string, courier: boolean, f: Filter) {
  const params = new URLSearchParams({
    workspace: '1',
    search: f.search.trim(),
    status: f.status,
    method: f.method,
    page: String(f.page),
  });
  const data = queue.parse(
    await api.request((courier ? '/courier/assignments' : '/orders') + '?' + params),
  );
  verify(data.branchId, branchId);
  return data;
}
export async function readOrder(branchId: string, id: string) {
  const result = await api.request('/orders/' + encodeURIComponent(id) + '?workspace=1');
  const data = detail.parse(result?.order);
  verify(data.branch_id, branchId);
  if (data.id !== id) throw new Error();
  return data;
}
export async function readRoster(branchId: string) {
  const data = roster.parse(await api.request('/couriers?workspace=1'));
  verify(data.branchId, branchId);
  return data.couriers;
}
export function available(order: Order, rights: Pick<Queue, 'review' | 'dispatch'>): Action[] {
  const f = order.fulfillment;
  if (rights.review) {
    if (order.status === 'submitted') return ['review'];
    if (order.status === 'under_review') return ['accept', 'reject'];
    if (order.status === 'needs_revalidation') return ['revalidate'];
  }
  if (!rights.dispatch || !f || order.delivery_method !== f.deliveryMethod) return [];
  if (order.status === 'accepted' && f.status === 'pending') return ['prepare'];
  if (order.status === 'preparing' && f.status === 'preparing') return ['ready'];
  if (order.status !== 'ready' || f.status !== 'ready') return [];
  if (f.deliveryMethod === 'delivery' && !f.courierUserId) return ['assign-courier'];
  if (f.deliveryMethod === 'delivery')
    return order.handoverReady ? ['dispatch', 'assign-courier'] : ['assign-courier'];
  return order.handoverReady ? ['collect'] : [];
}
export function command(
  action: Action,
  row: Row,
  order: Order | undefined,
  reason: string,
  courierId: string,
): Change {
  const body: Record<string, string> = {};
  if (['reject', 'fail', 'revalidate'].includes(action)) {
    if (reason.trim().length < 3 || reason.trim().length > 500)
      throw new Error('اكتب السبب من 3 إلى 500 حرف.');
    body.reason = reason.trim();
  }
  if (action === 'assign-courier') {
    if (!courierId) throw new Error('اختر المندوب.');
    body.courierUserId = courierId;
  }
  const prefix = ['review', 'accept', 'reject', 'revalidate'].includes(action)
    ? 'orders'
    : 'fulfillments';
  const id =
    prefix === 'orders' || action === 'deliver' || action === 'fail' ? row.id : order?.fulfillment?.id;
  if (!id) throw new Error('السجل غير متاح.');
  return { method: 'POST', path: `/${prefix}/${encodeURIComponent(id)}/${action}`, body };
}
