import { z } from 'zod';
import { api } from '../dashboard';
import { PlatformApiError } from '../../../server/public/platform-api.js';
export const types = {
  medicine_name: 'طلب دواء بالاسم',
  symptom_consultation: 'استشارة صيدلانية',
  prescription_image: 'صورة وصفة أو عبوة',
};
export const ages = { child: 'طفل', teen: 'مراهق', adult: 'بالغ', elderly: 'كبير السن' };
export const statuses: Record<string, string> = {
  pending_review: 'بانتظار المراجعة',
  in_review: 'قيد المراجعة',
  approved: 'تمت الموافقة',
  rejected: 'مرفوض',
  submitted: 'تم الإرسال',
  under_review: 'قيد الدراسة',
  needs_info: 'مطلوب توضيح',
  quoted: 'التسعيرة جاهزة',
  converted_to_order: 'تحوّل إلى طلب شراء',
  cancelled: 'ملغى',
};
const text = z.string(),
  id = text.min(1),
  optional = text.nullish(),
  integer = text.regex(/^\d+$/);
const line = z.object({
  name: id,
  quantityNumerator: integer,
  quantityDenominator: text.regex(/^[1-9]\d*$/),
  requiresPrescription: z.boolean(),
});
const common = z.object({
  id,
  branchId: id,
  customerName: optional,
  orderId: id.nullable(),
  customer: z.object({ name: id }).optional(),
  history: z
    .array(z.object({ actorName: text, eventType: text, note: optional, occurredAt: text }))
    .optional(),
});
export const prescription = common.extend({
  submittedAt: id,
  reviewedAt: optional,
  status: z.enum(['pending_review', 'in_review', 'approved', 'rejected']),
  order: z.object({ orderNumber: id, lines: z.array(line) }).nullish(),
});
export const treatment = common.extend({
  createdAt: id,
  requestType: z.enum(typesKeys()),
  status: z.enum([
    'submitted',
    'under_review',
    'needs_info',
    'quoted',
    'approved',
    'converted_to_order',
    'rejected',
    'cancelled',
  ]),
  ageGroup: z.enum(['child', 'teen', 'adult', 'elderly']).nullish(),
  branchName: optional,
  medicineName: optional,
  dosageQuantity: optional,
  symptomsDescription: optional,
  symptomDuration: optional,
  allergies: optional,
  chronicConditions: optional,
  patientNote: optional,
  attachment: z.object({ mimeType: id }).nullish(),
  pharmacistNotes: optional,
  usageInstructions: optional,
  rejectionReason: optional,
  unreadCount: z.int().optional(),
  unreadStaffMessages: z.int().optional(),
  quotedTotalMinor: integer.nullish(),
  currencyCode: optional,
  quoteVersion: z.int(),
  items: z
    .array(
      line.extend({
        scale: z.int().min(0).max(6),
        lineTotalMinor: integer,
        isAlternative: z.boolean(),
        dosageNote: optional,
      }),
    )
    .optional(),
});
function typesKeys() {
  return Object.keys(types) as (keyof typeof types)[];
}
export type Entry = z.infer<typeof prescription> | z.infer<typeof treatment>;
export const messages = z.object({
  messages: z.array(
    z.object({
      id,
      senderRole: z.enum(['system', 'patient', 'pharmacist']),
      body: optional,
      createdAt: id,
      attachment: z.object({ mimeType: id }).nullish(),
    }),
  ),
});
export const orders = z.array(z.object({ id, orderNumber: id, branchName: text }));
export type Orders = z.infer<typeof orders>;
export function errorText(e: unknown) {
  return e instanceof PlatformApiError && /[ء-ي]/.test(e.message)
    ? e.message
    : 'تعذّر إتمام العملية. حدّث السجل للتحقق قبل إعادة المحاولة.';
}
export function client(viewer: string, branch?: string) {
  if (!viewer) throw Error();
  return async (path: string, body?: object, key?: string, blob = false) => {
    const opts = {
      method: body ? 'POST' : 'GET',
      expectedViewer: viewer,
      expectedBranch: branch,
      idempotencyKey: key,
      responseType: blob ? 'blob' : 'json',
      ...(body instanceof File ? { rawBody: body, contentType: body.type } : { body }),
    };
    try {
      return await api.request(path, opts);
    } catch (e) {
      if (e instanceof PlatformApiError && (e.status === 401 || e.code === 'CONTEXT_CHANGED'))
        location.reload();
      throw e;
    }
  };
}
export type Client = ReturnType<typeof client>;
export function retryKey() {
  let last = '',
    key = '';
  let file: File | undefined;
  return (payload: string, attachment?: File) => {
    if (!key || last !== payload || file !== attachment) {
      file = attachment;
      last = payload;
      key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('');
    }
    return key;
  };
}
export function valid(file: File, rx: boolean) {
  return (
    file.size > 0 &&
    file.size <= 5242880 &&
    (rx
      ? ['image/jpeg', 'image/png']
      : ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
    ).includes(file.type)
  );
}
export function inline(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}
export function date(s: string) {
  return new Date(s).toLocaleString('ar-YE', { dateStyle: 'medium', timeStyle: 'short' });
}
