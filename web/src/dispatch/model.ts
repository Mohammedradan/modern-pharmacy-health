import { z } from 'zod';
import { api, login } from '../dashboard';
import { getErrorMessage, isApiError, isRecord } from '../lib/errors';
import { formatArabicCount, formatDateTime, formatNumber } from '../lib/formatters';
import {
  courierRosterSchema,
  orderDetailSchema,
  orderQueueSchema,
} from '../contracts/orders';
import type {
  Courier,
  OrderDecisionActor,
  OrderDetail,
  OrderQueueResponse,
  OrderQueueRow,
  OrderResponsibilitySummary,
  OrderResponsiblePerson,
} from '../../../server/contracts/orders.js';
import type { Change } from '../command';

export type Row = OrderQueueRow;
export type Queue = OrderQueueResponse;
export type Order = OrderDetail;
export type { Courier, OrderDecisionActor, OrderResponsibilitySummary, OrderResponsiblePerson };
export type Filter = { search: string; status: string; method: string; page: number };
export const tasks: Record<string, string> = { dispatched: 'في الطريق', ready: 'بانتظار الإطلاق' };

export type StatusCard = { key: string; label: string; icon: string; tone: string };
/** Staff queue counters: `counts` from workspace.js is keyed by order status, pre-filter. */
export const staffCards: StatusCard[] = [
  { key: '', label: 'كل الطلبات', icon: 'orders', tone: 'teal' },
  { key: 'under_review', label: 'قيد المراجعة', icon: 'eye', tone: 'warning' },
  { key: 'needs_revalidation', label: 'يتطلب إعادة تحقق', icon: 'rotate', tone: 'warning' },
  { key: 'ready', label: 'جاهزة', icon: 'check', tone: 'success' },
  { key: 'dispatched', label: 'خرجت للتوصيل', icon: 'courier', tone: 'info' },
  { key: 'delivery_failed', label: 'تعذّر التسليم', icon: 'warning', tone: 'danger' },
];
/** Courier scope exposes only its own assignments, never internal queue counters. */
export const courierCards: StatusCard[] = [
  { key: '', label: 'مهامي', icon: 'courier', tone: 'teal' },
  { key: 'dispatched', label: 'في الطريق', icon: 'courier', tone: 'info' },
  { key: 'ready', label: 'بانتظار الإطلاق', icon: 'clipboard', tone: 'success' },
];
/** Only destructive/sensitive decisions enter the danger zone; revalidation is recovery. */
export const dangerActions: readonly string[] = ['reject', 'fail', 'cancel'];

export const actions = {
  accept: 'قبول وحجز المخزون',
  reject: 'رفض الطلب',
  'convert-to-sale': 'تحويل إلى بيع',
  prepare: 'بدء التجهيز',
  ready: 'تأكيد الجاهزية',
  'assign-courier': 'إسناد المندوب',
  'route-partner': 'تحويل إلى شريك',
  dispatch: 'إطلاق التوصيل',
  collect: 'تأكيد استلام العميل',
  deliver: 'تأكيد التسليم',
  fail: 'تعذّر التسليم',
  revalidate: 'إعادة للمراجعة',
};
export type Action = keyof typeof actions;
export type Rights = {
  review: boolean;
  approve?: boolean | undefined;
  dispatch: boolean;
  sales: boolean;
  routePartner?: boolean | undefined;
  partnerRoutingEnabled?: boolean | undefined;
};
export const date = (value: string) => formatDateTime(value);
export const resultCount = (value: number) => formatArabicCount(value, {
  zero: 'لا توجد نتائج',
  one: 'نتيجة واحدة',
  two: 'نتيجتان',
  few: '{count} نتائج',
  many: '{count} نتيجة',
  other: '{count} نتيجة',
});
export const methodName = (v: string) => (v === 'delivery' ? 'توصيل' : 'استلام من الفرع');
/** Pre-filter operational summary built strictly from the server `counts` map. */
export function operationalSummary(counts: Record<string, number>): string {
  const parts = [
    ['قيد المراجعة', 'under_review'],
    ['يتطلب إعادة تحقق', 'needs_revalidation'],
    ['جاهزة', 'ready'],
  ] as const;
  return parts
    .map(([label, key]) => `${label} ${formatNumber(counts[key] ?? 0)}`)
    .join(' · ');
}
export const quantity = (n: string, d: string) => (d === '1' ? n : n + '/' + d);
export const WAITING_OVERDUE_MINUTES = 120;

export type WaitingInfo = {
  minutes: number;
  label: string;
  text: string;
  overdue: boolean;
};

export function waitingInfo(
  waitingSince: string | null | undefined,
  nowMs: number = Date.now(),
): WaitingInfo | null {
  if (!waitingSince) return null;
  const sinceMs = Date.parse(waitingSince);
  if (!Number.isFinite(sinceMs)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - sinceMs) / 60_000));
  let label: string;
  if (minutes < 1) {
    label = 'الآن';
  } else if (minutes < 60) {
    label = `منذ ${formatNumber(minutes)} د`;
  } else if (minutes < 1440) {
    const hours = Math.floor(minutes / 60);
    const rem = minutes % 60;
    label = rem >= 5 ? `منذ ${formatNumber(hours)} س و${formatNumber(rem)} د` : `منذ ${formatNumber(hours)} س`;
  } else {
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    label = hours > 0 ? `منذ ${formatNumber(days)} ي و${formatNumber(hours)} س` : `منذ ${formatNumber(days)} ي`;
  }
  return {
    minutes,
    label,
    text: minutes < 1 ? 'معلّق للتو' : `معلّق ${label}`,
    overdue: minutes >= WAITING_OVERDUE_MINUTES,
  };
}
export function message(e: unknown) {
  if (isApiError(e)) {
    if (e.status === 401 || e.code === 'CSRF_TOKEN_MISSING') login();
    if (e.status === 403) return 'ليست لديك الصلاحية في هذا الفرع.';
    if (e.status === 404) return 'لم يعد الطلب أو التكليف متاحًا. حدّث القائمة.';
    // The server names the item with its available and requested quantities.
    if (e.code === 'INSUFFICIENT_STOCK')
      return getErrorMessage(e, 'لا يتوفر مخزون صالح يكفي لحجز الطلب.');
    if (e.code === 'SALE_CONFLICT')
      return 'تعذّر تحويل الطلب إلى بيع. تأكد من أن الطلب جاهز وحجزه ساري ثم حدّث البيانات.';
    if (e.code === 'BRANCH_CHANGED') return 'تغيّر الفرع. أعد تحميل الصفحة.';
    if (e.code === 'PARTNER_DECISION_PENDING')
      return 'الطلب موجَّه حاليًا إلى صيدلي شريك بانتظار قراره؛ حدّث البيانات بعد رد الشريك أو انتهاء مهلة الرد.';
    if (e.message.includes('pharmacist-approved'))
      return 'يلزم اعتماد الوصفة من الصيدلي قبل قبول الطلب.';
    if (e.status === 409) return 'تعارضت العملية مع حالة الطلب. حدّث البيانات قبل المتابعة.';
    if (e.status === 400) return 'تحقق من البيانات المطلوبة.';
  }
  return getErrorMessage(e, 'تعذّر تأكيد النتيجة. حدّث القائمة وراجع حالة الطلب.');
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
  const data = orderQueueSchema.parse(
    await api.request((courier ? '/courier/assignments' : '/orders') + '?' + params),
  );
  verify(data.branchId, branchId);
  return data;
}
export async function readOrder(branchId: string, id: string) {
  const result = await api.request('/orders/' + encodeURIComponent(id) + '?workspace=1');
  const data = orderDetailSchema.parse(isRecord(result) ? result.order : undefined);
  verify(data.branch_id, branchId);
  if (data.id !== id) throw new Error();
  return data;
}
export async function readRoster(branchId: string) {
  const data = courierRosterSchema.parse(await api.request('/couriers?workspace=1'));
  verify(data.branchId, branchId);
  return data.couriers;
}
export type PartnerOption = { profileId: string; businessName: string; areaText: string };
/** Approved partner pharmacies eligible for the route-to-partner action. */
export async function readRoutingQueue(): Promise<PartnerOption[]> {
  const data = z
    .object({
      partners: z.array(
        z.object({ profileId: z.string(), businessName: z.string(), areaText: z.string() }),
      ),
    })
    .parse(await api.request('/partner/routing-queue?limit=50'));
  return data.partners;
}
const ROUTABLE_STATUSES = ['submitted', 'under_review', 'needs_revalidation'] as const;
function routePartnerAction(order: Order, rights: Rights): Action | null {
  if (!rights.routePartner || !rights.partnerRoutingEnabled) return null;
  if (!(ROUTABLE_STATUSES as readonly string[]).includes(order.status)) return null;
  // A live pending/accepted partner decision already owns the order.
  const routingStatus = order.partnerRouting?.status;
  if (routingStatus === 'pending' || routingStatus === 'accepted') return null;
  return 'route-partner';
}
export function available(order: Order, rights: Rights): Action[] {
  const actions = baseAvailable(order, rights);
  const route = routePartnerAction(order, rights);
  if (route && !actions.includes(route)) actions.push(route);
  return actions;
}
function baseAvailable(order: Order, rights: Rights): Action[] {
  const f = order.fulfillment;
  const conversion =
    order.status === 'ready' && !order.handoverReady && !order.sale && rights.sales
      ? (['convert-to-sale'] as Action[])
      : [];
  const canDecide =
    order.canDecide !== undefined
      ? order.canDecide
      : order.approvalRequired === true || order.approval_required === 1
        ? Boolean(rights.approve ?? rights.review)
        : rights.review;
  if (order.status === 'under_review' && canDecide) return ['accept', 'reject'];
  if (rights.review && order.status === 'needs_revalidation') return ['revalidate'];
  if (!rights.dispatch || !f || order.delivery_method !== f.deliveryMethod) return conversion;
  if (order.status === 'accepted' && f.status === 'pending') return ['prepare'];
  if (order.status === 'preparing' && f.status === 'preparing') return ['ready'];
  if (order.status !== 'ready' || f.status !== 'ready') return conversion;
  if (f.deliveryMethod === 'delivery' && !f.courierUserId)
    return [...conversion, 'assign-courier'];
  if (f.deliveryMethod === 'delivery')
    return order.handoverReady
      ? [...conversion, 'dispatch', 'assign-courier']
      : [...conversion, 'assign-courier'];
  return order.handoverReady ? [...conversion, 'collect'] : conversion;
}
export function command(
  action: Action,
  row: Row,
  order: Order | undefined,
  reason: string,
  targetId: string,
): Change {
  const body: Record<string, string> = {};
  if (['reject', 'fail', 'revalidate'].includes(action)) {
    if (reason.trim().length < 3 || reason.trim().length > 500)
      throw new Error('اكتب السبب من 3 إلى 500 حرف.');
    body.reason = reason.trim();
  }
  if (action === 'accept') {
    const note = reason.trim();
    if (note.length > 500) throw new Error('ملاحظة القبول يجب ألا تتجاوز 500 حرف.');
    if (note) body.note = note;
  }
  if (action === 'assign-courier') {
    if (!targetId) throw new Error('اختر المندوب.');
    body.courierUserId = targetId;
  }
  if (action === 'route-partner') {
    if (!targetId) throw new Error('اختر الصيدلية الشريكة.');
    body.sourceType = 'customer_order';
    body.sourceId = row.id;
    body.partnerProfileId = targetId;
    return { method: 'POST', path: '/partner/route', body };
  }
  const prefix = ['accept', 'reject', 'revalidate', 'convert-to-sale'].includes(action)
    ? 'orders'
    : 'fulfillments';
  const id =
    prefix === 'orders' || action === 'deliver' || action === 'fail' ? row.id : order?.fulfillment?.id;
  if (!id) throw new Error('السجل غير متاح.');
  return { method: 'POST', path: `/${prefix}/${encodeURIComponent(id)}/${action}`, body };
}

export function formatAcceptSuccessNotice(
  orderNumber: string,
  responsibility?: OrderResponsibilitySummary | null,
): string {
  const base = `تم تنفيذ «قبول وحجز المخزون» للطلب ${orderNumber}`;
  const next = responsibility?.next;
  if (!next) return base;
  const people = next.people?.length
    ? next.people.slice(0, 3).map((p) => p.displayName).join('، ') + (next.people.length > 3 ? ' وآخرون' : '')
    : '';
  return `${base} — المسؤول التالي: ${next.actionLabel}${people ? ` (${people})` : ''}`;
}
