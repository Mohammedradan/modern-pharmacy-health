import type { OrderStatus } from '../../../server/contracts/orders.js';
import type { TreatmentRequestStatus } from '../../../server/contracts/treatment-requests.js';
import type { EntityProfile, Offer } from '../management/model';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger';
export type StatusPresentation = { labelAr: string; tone: StatusTone; icon: string };
const neutral = (labelAr: string): StatusPresentation => ({ labelAr, tone: 'neutral', icon: 'info' });
const success = (labelAr: string): StatusPresentation => ({ labelAr, tone: 'success', icon: 'check' });
const warning = (labelAr: string): StatusPresentation => ({ labelAr, tone: 'warning', icon: 'clock' });
const danger = (labelAr: string): StatusPresentation => ({ labelAr, tone: 'danger', icon: 'alert' });
export const offerStatuses = {
  draft: neutral('مسودة'), pending_review: warning('بانتظار المراجعة'), published: success('منشور'),
  paused: warning('متوقف مؤقتاً'), rejected: danger('مرفوض'),
} satisfies Record<Offer['status'], StatusPresentation>;
export const entityStatuses = {
  pending: warning('بانتظار الاعتماد'), approved: success('حساب معتمد'),
  suspended: danger('حساب موقوف'), rejected: danger('مرفوض'),
} satisfies Record<EntityProfile['status'], StatusPresentation>;
export const activeStatuses = {
  active: success('نشط'),
  inactive: danger('موقوف'),
} satisfies Record<'active' | 'inactive', StatusPresentation>;
export const orderStatuses = {
  submitted: neutral('جديد'), under_review: warning('قيد المراجعة'), accepted: success('مقبول'),
  preparing: warning('قيد التجهيز'), ready: success('جاهز'), dispatched: warning('خرج للتوصيل'),
  delivered: success('تم التسليم'), rejected: danger('مرفوض'), cancelled: danger('ملغي'),
  delivery_failed: danger('تعذر التسليم'), needs_revalidation: warning('يتطلب إعادة تحقق'),
} satisfies Record<OrderStatus, StatusPresentation>;
export type TicketStatus = 'open' | 'in_progress' | 'waiting_customer' | 'resolved' | 'closed';
export const ticketStatuses = {
  open: neutral('مفتوحة'), in_progress: warning('قيد المتابعة'), waiting_customer: warning('بانتظار العميل'),
  resolved: success('تمت المعالجة'), closed: neutral('مغلقة'),
} satisfies Record<TicketStatus, StatusPresentation>;
export type CareStatus = TreatmentRequestStatus | 'pending_review' | 'in_review';
export const careStatuses = {
  pending_review: warning('بانتظار المراجعة'), in_review: warning('قيد المراجعة'),
  approved: success('تمت الموافقة'), rejected: danger('مرفوض'), submitted: neutral('تم الإرسال'),
  under_review: warning('قيد الدراسة'), needs_info: warning('مطلوب توضيح'), quoted: success('التسعيرة جاهزة'),
  converted_to_order: success('تحوّل إلى طلب شراء'), cancelled: danger('ملغى'),
} satisfies Record<CareStatus, StatusPresentation>;
export function statusPresentation(map: Record<string, StatusPresentation>, value: string): StatusPresentation {
  return Object.hasOwn(map, value) ? map[value]! : neutral('حالة غير معروفة');
}
export function statusLabel(map: Record<string, StatusPresentation>, value: string): string {
  return statusPresentation(map, value).labelAr;
}
export function statusLabels(map: Record<string, StatusPresentation>): Record<string, string> {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, value.labelAr]));
}
