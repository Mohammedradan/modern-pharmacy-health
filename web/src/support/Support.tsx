import { useEffect, useState, useMemo, useRef } from 'react';
import { z } from 'zod';
import { isApiError } from '../lib/errors';
import { api, type Workspace } from '../dashboard';
import { authPath, sessionUser } from '../lib/session';
import { client, date, orders, type Orders } from '../care/model';
import { Button, Icon, SearchField, Notice } from '../ui/controls';
import {
  categories,
  statuses,
  actions,
  changes,
  needsReply,
  problem,
  connection,
  type Inbox,
  type Context,
  type Detail,
  type Ticket,
} from './model';
import './support.css';

export default function Support({ staff }: { staff?: Workspace }) {
  const [ctx, set] = useState<Context>(),
    [error, fail] = useState('');
  useEffect(() => {
    let live = true;
    async function start() {
      if (staff) {
        if (!staff.activeBranchId) throw Error();
        return { viewer: staff.viewerId, branch: staff.activeBranchId, permissions: staff.permissions ?? [] };
      }
      const user = await sessionUser(api);
      if (!user) return location.replace(authPath('/app/login', '/app/help' + location.hash));
      if (!user.permissions?.includes('customer.self.read'))
        return location.replace('/app/store');
      return { viewer: z.string().min(1).parse(user.id), branch: null, permissions: [] };
    }
    start()
      .then((value) => {
        if (live && value) set(value);
      })
      .catch((e) => {
        if (live) fail(problem(e));
      });
    return () => {
      live = false;
    };
  }, [staff]);
  return (
    <div className={'desk ' + (!staff ? 'desk-patient' : '')}>
      <div className="desk-head">
        <div>
          <small>
            {staff ? staff.branches.find((b) => b.id === staff.activeBranchId)?.name : 'الصيدلية الحديثة'}
          </small>
          <h1>{staff ? 'صندوق الدعم' : 'الدعم والمحادثات'}</h1>
        </div>
        {!staff && <a href="/app/store">العودة للمتجر ←</a>}
      </div>
      {error ? (
        <Notice kind="error">
          {error} <a href={location.pathname}>إعادة التحميل</a>
        </Notice>
      ) : ctx ? (
        <Board ctx={ctx} />
      ) : (
        <Notice kind="loading">جارٍ التحقق من الحساب…</Notice>
      )}
    </div>
  );
}

function useInbox(ctx: Context) {
  const service = useMemo(() => connection(ctx), [ctx]);
  const [data, set] = useState<Inbox>(),
    [selected, open] = useState(''),
    [version, bump] = useState(0),
    [readError, readFailed] = useState(''),
    [writeError, writeFailed] = useState(''),
    [loaded, loadedId] = useState(''),
    [busy, wait] = useState(false),
    [notice, notify] = useState(''),
    [updates, mark] = useState<string[]>([]);
  const previous = useRef<Inbox | undefined>(undefined);
  useEffect(() => {
    if (busy) return;
    let live = true,
      pending = false;
    async function read(watch: boolean) {
      if (pending || (watch && document.hidden)) return;
      pending = true;
      try {
        const next = await service.read(selected, watch);
        if (!live) return;
        const diff = previous.current ? changes(previous.current, next) : [];
        if (watch && diff.length) {
          mark((old) =>
            [...new Set([...old, ...diff])].filter((id) => next.tickets.some((t) => t.id === id)),
          );
          notify('وصل تحديث في محادثات الدعم.');
        }
        previous.current = next;
        set(next);
        loadedId(selected);
        readFailed('');
      } catch (e) {
        if (live) {
          readFailed(problem(e));
          if (
            isApiError(e) &&
            (e.status === 403 || e.status === 401 || e.code === 'CUSTOMER_PROFILE_NOT_FOUND')
          )
            set(undefined);
        }
      } finally {
        pending = false;
      }
    }
    void read(false);
    const poll = () => void read(true);
    const timer = window.setInterval(poll, 20000);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('focus', poll);
    window.addEventListener('pageshow', poll);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('focus', poll);
      window.removeEventListener('pageshow', poll);
    };
  }, [selected, version, busy, service]);
  function select(id: string) {
    open(id);
    mark((old) => old.filter((t) => t !== id));
    notify('');
    writeFailed('');
    readFailed('');
    bump((v) => v + 1);
  }
  async function write(work: () => Promise<string>, message: string) {
    if (busy) return;
    wait(true);
    notify('');
    writeFailed('');
    try {
      const id = await work();
      select(id);
      notify(message);
      return true;
    } catch (e) {
      writeFailed(problem(e));
      return false;
    } finally {
      wait(false);
    }
  }
  return {
    data,
    selected,
    select,
    loaded,
    error: writeError || readError,
    busy,
    notice,
    updates,
    write,
    service,
  };
}
function Board({ ctx }: { ctx: Context }) {
  const { data, selected, select, loaded, error, busy, notice, updates, write, service } = useInbox(ctx);
  const staff = !!ctx.branch;
  const [search, find] = useState(''),
    [filter, choose] = useState(''),
    [category, group] = useState(''),
    [creating, setCreating] = useState(false);
  const detail = data?.detail?.id === selected ? data.detail : null;
  const panel = useRef<HTMLDivElement>(null),
    queue = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (detail) panel.current?.focus();
  }, [detail?.id]);
  function reset() {
    find('');
    choose('');
    group('');
  }
  const tickets = data?.tickets ?? [],
    waiting = tickets.filter((t) => needsReply(t, staff));
  const list = tickets.filter(
    (t) =>
      (!category || t.category === category) &&
      (!filter || t.status === filter) &&
      [t.subject, t.customerName, t.orderNumber].some((value) =>
        value?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  return (
    <>
      <div className="desk-bar">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            reset();
            choose(staff ? 'open' : 'waiting_customer');
            queue.current?.focus();
          }}
        >
          <Icon name="inbox" />
          {staff ? 'تذاكر مفتوحة' : 'بانتظار ردّك'}
          <b>{waiting.length}</b>
        </button>
        {data && data.treatmentUnread !== null && (
          <a href={(staff ? '/app/review' : '/app/care') + '#treatment'}>
            <Icon name="bell" />
            رسائل العلاج غير المقروءة<b>{data.treatmentUnread}</b>
          </a>
        )}
        <Button className="quiet" disabled={busy} icon="refresh" onClick={() => select(selected)}>
          تحديث
        </Button>
        {!staff && (
          <Button
            icon="plus"
            disabled={busy}
            onClick={() => {
              select('');
              setCreating(value => !value);
            }}
          >
            {creating ? 'إغلاق النموذج' : 'تذكرة جديدة'}
          </Button>
        )}
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        !error && <Notice kind="loading">تحميل المحادثات…</Notice>
      ) : (
        <div className="desk-grid">
          <div className="desk-card desk-list" ref={queue} tabIndex={-1}>
            <h2>
              {staff ? 'تذاكر الفرع' : 'محادثاتي'} · {list.length}
            </h2>
            <SearchField
              label="بحث في التذاكر"
              placeholder="ابحث بالعنوان أو رقم الطلب"
              value={search}
              onChange={find}
            />
            <div className="desk-filters">
              <select aria-label="الحالة" value={filter} onChange={(e) => choose(e.target.value)}>
                <option value="">كل الحالات</option>
                <Options labels={statuses} />
              </select>
              <select aria-label="التصنيف" value={category} onChange={(e) => group(e.target.value)}>
                <option value="">كل الأنواع</option>
                <Options labels={categories} />
              </select>
            </div>
            {!list.length && <Notice kind="empty">لا توجد محادثات مطابقة.</Notice>}
            {(search || filter || category) && (
              <Button className="quiet" onClick={reset}>
                مسح الفلاتر
              </Button>
            )}
            {list.map((t) => (
              <button
                disabled={busy}
                type="button"
                key={t.id}
                className="desk-row"
                aria-pressed={selected === t.id}
                onClick={() => {
                  setCreating(false);
                  select(t.id);
                  if (selected === t.id) panel.current?.focus();
                }}
              >
                <div className="desk-line">
                  <small>{categories[t.category]}</small>
                  <Badge ticket={t} />
                </div>
                <strong>
                  {updates.includes(t.id) && <em>تحديث</em>}
                  {t.subject}
                </strong>
                <small>
                  {t.customerName && t.customerName + ' · '}
                  {t.orderNumber && (
                    <>
                      <bdi>{t.orderNumber}</bdi> ·{' '}
                    </>
                  )}
                  {date(t.updatedAt)}
                </small>
              </button>
            ))}
            <small>آخر 100 تذكرة كحد أقصى · تحديث تلقائي كل 20 ثانية</small>
          </div>
          <div className="desk-card desk-panel" tabIndex={-1} ref={panel}>
            {selected ? (
              <>
                {detail ? (
                  <Thread
                    key={detail.id}
                    ctx={ctx}
                    ticket={detail}
                    busy={busy}
                    submit={(kind, value) =>
                      write(
                        async () => {
                          await service.update(detail, kind, value);
                          return detail.id;
                        },
                        kind === 'reply' ? 'أُرسل الرد.' : 'تم تحديث الحالة.',
                      )
                    }
                  />
                ) : loaded === selected ? (
                  <Notice kind="empty">التذكرة غير متاحة.</Notice>
                ) : (
                  <Notice kind="loading">تحميل المحادثة…</Notice>
                )}
                <Button
                  disabled={busy}
                  className="quiet"
                  onClick={() => {
                    select('');
                    queue.current?.focus();
                  }}
                >
                  العودة للقائمة
                </Button>
              </>
            ) : staff ? (
              <div className="desk-empty">
                <Icon name="chat" />
                <h2>اختر تذكرة لعرض المحادثة</h2>
                <p>تظهر الرسائل بعد اختيار التذكرة فقط.</p>
              </div>
            ) : creating ? (
              <NewTicket
                ctx={ctx}
                busy={busy}
                create={(body) =>
                  write(async () => {
                    const id = await service.create(body);
                    reset();
                    setCreating(false);
                    return id;
                  }, 'تم إنشاء التذكرة.')
                }
              />
            ) : <div className="desk-empty"><h2>اختر محادثة أو أنشئ تذكرة جديدة</h2></div>}
          </div>
        </div>
      )}
    </>
  );
}
function Options({ labels }: { labels: Record<string, string> }) {
  return (
    <>
      {Object.entries(labels).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </>
  );
}
function Badge({ ticket }: { ticket: Ticket }) {
  return <span className={'desk-badge ' + ticket.status}>{statuses[ticket.status]}</span>;
}
function NewTicket({
  ctx,
  busy,
  create,
}: {
  ctx: Context;
  busy: boolean;
  create: (data: object) => Promise<boolean | undefined>;
}) {
  const [owned, set] = useState<Orders>(),
    [error, fail] = useState(''),
    [kind, change] = useState('delivery');
  useEffect(() => {
    let live = true;
    client(ctx.viewer)('/customer/orders?workspace=1')
      .then((result) => {
        if (live) set(z.object({ viewerId: z.literal(ctx.viewer), orders }).parse(result).orders);
      })
      .catch((e) => {
        if (live) fail(problem(e));
      });
    return () => {
      live = false;
    };
  }, [ctx]);
  const initial = owned?.find((o) => location.hash === '#order/' + encodeURIComponent(o.id));
  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        void create({
          category: kind,
          subject: values.get('subject'),
          message: values.get('message'),
          orderId: values.get('orderId') || null,
        });
      }}
    >
      <fieldset disabled={busy || (!owned && !error)}>
        <h2>إنشاء تذكرة دعم</h2>
        <p>صف المشكلة لفريق الصيدلية دون مشاركة كلمة المرور أو رموز التحقق.</p>
        <label>
          نوع التذكرة
          <select name="category" value={kind} onChange={(e) => change(e.target.value)}>
            <Options labels={categories} />
          </select>
        </label>
        {kind === 'clinical' && (
          <p>
            لرفع وصفة أو طلب استشارة، استخدم <a href="/app/care#treatment">خدمات العلاج</a>. في الحالات
            الطارئة توجّه للطوارئ فورًا.
          </p>
        )}
        {error ? (
          <Notice kind="error">تعذّر جلب الطلبات. يمكنك الإرسال بدون ربط.</Notice>
        ) : (
          owned && (
            <label>
              الطلب المرتبط (اختياري)
              <select name="orderId" defaultValue={initial?.id ?? ''}>
                <option value="">بدون طلب مرتبط</option>
                {owned.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.orderNumber} · {o.branchName}
                  </option>
                ))}
              </select>
            </label>
          )
        )}
        <label>
          عنوان التذكرة
          <input
            name="subject"
            minLength={3}
            maxLength={120}
            required
            placeholder="مثل: تغيير موعد التوصيل"
          />
        </label>
        <label>
          تفاصيل الطلب
          <textarea
            name="message"
            minLength={5}
            maxLength={2000}
            required
            rows={4}
            placeholder="اكتب التفاصيل التي تساعدنا على الرد…"
          />
        </label>
        <Button type="submit" className="send-rtl" icon="send">
          {busy ? 'جارٍ الإرسال…' : 'إرسال التذكرة'}
        </Button>
      </fieldset>
    </form>
  );
}
export function Thread({
  ctx,
  ticket: t,
  busy,
  submit,
}: {
  ctx: Context;
  ticket: Detail;
  busy: boolean;
  submit: (kind: 'reply' | 'status', value: string) => Promise<boolean | undefined>;
}) {
  const { reply, change } = actions(ctx, t);
  const [draft, type] = useState(''),
    [seen, ack] = useState(t.revision);
  const fresh = seen !== t.revision;
  const stream = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, [t.revision]);
  return (
    <>
      <div className="desk-line">
        <h2>{t.subject}</h2>
        <Badge ticket={t} />
      </div>
      <small>
        {categories[t.category]}
        {t.customerName && ' · ' + t.customerName}
        {t.orderNumber && (
          <>
            {' '}
            · <bdi>{t.orderNumber}</bdi>
          </>
        )}
      </small>
      <div className="desk-stream" ref={stream} role="log" aria-label="المحادثة" tabIndex={0}>
        {t.messages.map((m) => (
          <div className={'desk-bubble ' + (m.authorUserId === ctx.viewer ? 'mine' : '')} key={m.id}>
            <strong>
              {m.authorUserId === ctx.viewer ? 'أنت' : m.authorName}
              {m.audience === 'staff' && ' · داخلي'}
            </strong>
            <p>{m.body}</p>
            <small>{date(m.createdAt)}</small>
          </div>
        ))}
      </div>
      {reply && fresh && draft && (
        <Button className="quiet" onClick={() => ack(t.revision)}>
          راجعت التحديث، متابعة كتابة الرد
        </Button>
      )}
      {reply ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (fresh || busy || !draft.trim()) return;
            if (await submit('reply', draft.trim())) type('');
          }}
        >
          <label>
            ردّك
            <textarea
              rows={3}
              required
              value={draft}
              maxLength={2000}
              disabled={busy}
              onChange={(e) => {
                if (!draft) ack(t.revision);
                type(e.target.value);
              }}
              placeholder="اكتب ردًا…"
            />
          </label>
          <Button type="submit" className="send-rtl" icon="send" disabled={busy || !draft.trim() || fresh}>
            إرسال الرد
          </Button>
        </form>
      ) : (
        <>
          <p>المحادثة للقراءة فقط.{draft && ' مسودتك لم تُرسل.'}</p>
          {draft && (
            <>
              <textarea readOnly value={draft} aria-label="مسودة غير مرسلة" />
              <Button className="quiet" onClick={() => type('')}>
                حذف المسودة
              </Button>
            </>
          )}
        </>
      )}
      {change && (
        <form
          key={t.revision}
          className="desk-status"
          onSubmit={(e) => {
            e.preventDefault();
            const status = String(new FormData(e.currentTarget).get('status'));
            if (status !== t.status) void submit('status', status);
          }}
        >
          <label>
            حالة التذكرة
            <select name="status" defaultValue={t.status} disabled={busy}>
              <Options labels={statuses} />
            </select>
          </label>
          <Button type="submit" disabled={busy || !!draft} className="quiet">
            حفظ الحالة
          </Button>
        </form>
      )}
    </>
  );
}
