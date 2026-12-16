import { z } from 'zod';
import { invalidateSummaryCache } from '../summary-cache';
import { api } from '../dashboard';
import { isApiError } from '../lib/errors';
import type { PlatformRequestOptions } from '../lib/api-client';
import { errorText, retryKey } from '../care/model';

export const categories = {
  delivery: 'التوصيل',
  complaint: 'شكوى',
  account: 'الحساب أو التطبيق',
  clinical: 'سؤال دوائي أو وصفة',
  other: 'أخرى',
};
export const statuses = {
  open: 'مفتوحة',
  in_progress: 'قيد المتابعة',
  waiting_customer: 'بانتظار العميل',
  resolved: 'تمت المعالجة',
  closed: 'مغلقة',
};
const id = z.string().min(1);
const summary = z.object({
  id,
  branchId: id,
  category: z.enum(['delivery', 'complaint', 'account', 'clinical', 'other']),
  subject: id,
  status: z.enum(['open', 'in_progress', 'waiting_customer', 'resolved', 'closed']),
  updatedAt: id,
  orderNumber: id.nullable(),
  customerName: id.optional(),
  revision: id,
});
const detail = summary.extend({
  messages: z.array(
    z.object({
      id,
      authorName: id,
      authorUserId: id,
      audience: z.enum(['customer', 'staff']),
      body: id,
      createdAt: id,
    }),
  ),
});
const inbox = z.object({
  viewerId: id,
  branchId: id.nullable(),
  tickets: z.array(summary),
  detail: detail.nullable(),
  treatmentUnread: z.int().nonnegative().nullable(),
});
export type Inbox = z.infer<typeof inbox>;
export type Ticket = z.infer<typeof summary>;
export type Detail = z.infer<typeof detail>;
export type Context = { viewer: string; branch: string | null; permissions: string[] };
export function base(ctx: Context, clinical = false) {
  if (!ctx.branch) return '/customer/support/tickets';
  return clinical || !ctx.permissions.includes('support.manage')
    ? '/support/clinical-tickets'
    : '/support/tickets';
}
export function parseInbox(value: unknown, ctx: Context, selected: string) {
  const data = inbox.parse(value);
  if (
    data.viewerId !== ctx.viewer ||
    data.branchId !== ctx.branch ||
    (data.detail && data.detail.id !== selected)
  )
    throw Error();
  if (ctx.branch) {
    for (const t of [...data.tickets, ...(data.detail ? [data.detail] : [])]) {
      if (
        t.branchId !== ctx.branch ||
        !ctx.permissions.includes(t.category === 'clinical' ? 'prescriptions.read' : 'support.manage')
      )
        throw Error();
    }
  }
  if (
    (!ctx.branch || !ctx.permissions.includes('prescriptions.read')) &&
    data.detail?.messages.some((m) => m.audience === 'staff')
  )
    throw Error();
  return data;
}
export function actions(ctx: Context, t: Ticket) {
  const staff = !!ctx.branch,
    clinical = t.category === 'clinical';
  const change = staff && ctx.permissions.includes(clinical ? 'prescriptions.review' : 'support.manage');
  const reply =
    t.status !== 'closed' &&
    t.status !== 'resolved' &&
    (!staff || ctx.permissions.includes(clinical ? 'prescriptions.review' : 'support.reply'));
  return { reply, change };
}
export function needsReply(t: Ticket, staff: boolean) {
  return t.status === (staff ? 'open' : 'waiting_customer');
}
export function changes(before: Inbox, after: Inbox) {
  const known = new Map(before.tickets.map((t) => [t.id, t.revision]));
  return after.tickets.filter((t) => known.get(t.id) !== t.revision).map((t) => t.id);
}
export function problem(e: unknown) {
  if (isApiError(e)) {
    if (e.code === 'TICKET_CHANGED' || e.code === 'TICKET_CLOSED')
      return 'تغيّرت التذكرة. حدّث المحادثة وراجع آخر رد قبل المتابعة.';
    if (e.code === 'CUSTOMER_PROFILE_NOT_FOUND') return 'يلزم ربط الحساب بملف عميل أولًا.';
    if (e.status === 400) return 'تحقق من طول النص بعد إزالة الفراغات.';
  }
  return errorText(e);
}
export function connection(ctx: Context) {
  const expected = { expectedViewer: ctx.viewer, expectedBranch: ctx.branch ?? undefined };
  let key = retryKey();
  async function request(
    path: string,
    options: {
      method: 'GET' | 'POST' | 'PATCH';
      body?: object | undefined;
      idempotencyKey?: string | undefined;
    },
  ) {
    const opts: PlatformRequestOptions = { ...options, ...expected };
    if (options.method !== 'GET') invalidateSummaryCache();
    try {
      return await api.request(path, opts);
    } catch (e) {
      if (
        isApiError(e) &&
        (e.status === 401 || e.code === 'CONTEXT_CHANGED' || (e.status === 403 && options.method === 'GET'))
      )
        location.reload();
      throw e;
    }
  }
  return {
    async read(selected: string, watch = false) {
      const query = new URLSearchParams({ workspace: '1' });
      if (selected) query.set('selected', selected);
      if (watch) query.set('watch', '1');
      return parseInbox(await request(base(ctx) + '?' + query, { method: 'GET' }), ctx, selected);
    },
    async create(body: object) {
      const result = await request(base(ctx), {
        method: 'POST',
        body,
        idempotencyKey: key(JSON.stringify(body)),
      });
      const created = z.object({ ticket: z.object({ id }) }).parse(result);
      key = retryKey();
      return created.ticket.id;
    },
    async update(t: Detail, action: 'reply' | 'status', value: string) {
      const reply = action === 'reply';
      const url =
        base(ctx, t.category === 'clinical') + '/' + encodeURIComponent(t.id) + (reply ? '/messages' : '');
      const body = { expectedRevision: t.revision, ...(reply ? { message: value } : { status: value }) };
      z.object({ ok: z.literal(true) }).parse(await request(url, { method: reply ? 'POST' : 'PATCH', body }));
    },
  };
}
