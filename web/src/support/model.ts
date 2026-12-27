import { useEffect, useState } from 'react';
import { ticketStatuses, statusLabels } from '../lib/statuses';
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
export const statuses = statusLabels(ticketStatuses);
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
  // Optional so the contract stays backward compatible for the customer view,
  // which never receives the phone number.
  customerPhone: id.nullable().optional(),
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
  pagination: z.object({ page: z.int().positive(), pageSize: z.int().positive(), total: z.int().nonnegative(), pages: z.int().positive() })
    .default({ page: 1, pageSize: 25, total: 0, pages: 1 }),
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
/**
 * Quick filters read only the payload already in memory, so the counters never
 * cost a request. `fresh` is session-derived from the revision diff: the
 * support contract has no persistent per-ticket read marker, so the honest
 * label is "new updates" for this session, not a permanent unread count.
 */
export const quickFilters = {
  needs: 'بحاجة لردّي',
  in_progress: 'قيد المتابعة',
  waiting_customer: 'بانتظار العميل',
  done: 'منتهية',
  fresh: 'تحديثات جديدة',
} as const;
export type Quick = keyof typeof quickFilters;
export function matchesQuick(t: Ticket, quick: string, staff: boolean, fresh: string[]) {
  switch (quick) {
    case 'needs':
      return needsReply(t, staff);
    case 'in_progress':
      return t.status === 'in_progress';
    case 'waiting_customer':
      return t.status === 'waiting_customer';
    case 'done':
      return t.status === 'resolved' || t.status === 'closed';
    case 'fresh':
      return fresh.includes(t.id);
    default:
      return true;
  }
}
export function quickCounts(tickets: Ticket[], staff: boolean, fresh: string[]) {
  const counts: Record<string, number> = { all: tickets.length };
  for (const quick of Object.keys(quickFilters) as Quick[])
    counts[quick] = tickets.filter((t) => matchesQuick(t, quick, staff, fresh)).length;
  return counts;
}
export function changes(before: Inbox, after: Inbox) {
  const known = new Map(before.tickets.map((t) => [t.id, t.revision]));
  return after.tickets.filter((t) => known.get(t.id) !== t.revision).map((t) => t.id);
}
export function problem(e: unknown) {
  if (e instanceof DOMException && e.name === 'AbortError')
    return 'انتهت مهلة تحميل الدعم الفني. تحقق من الاتصال ثم أعد المحاولة.';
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
    const timeout = new AbortController();
    const timer = window.setTimeout(() => timeout.abort(), 15000);
    const opts: PlatformRequestOptions = { ...options, ...expected, signal: timeout.signal };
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
    } finally {
      window.clearTimeout(timer);
    }
  }
  return {
    async read(selected: string, watch = false, page = 1) {
      const query = new URLSearchParams({ workspace: '1', page: String(page), pageSize: '25' });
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

/**
 * One layout per viewport: the media query result is mirrored into state so the
 * board mounts either the two-pane desktop layout or a single pane, never both.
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
