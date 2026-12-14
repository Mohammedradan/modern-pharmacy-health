import { useEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { writer, type Change } from '../command';
import { Button, Notice } from '../ui/controls';
import { details, formatter, problem, type Period } from './model';
function Dialog({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="ui-dialog books-dialog"
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="books-head">
        <h2>{title}</h2>
        <Button className="quiet" aria-label="إغلاق" icon="close" disabled={busy} onClick={close} />
      </div>
      {children}
    </dialog>
  );
}
export function Journal({ branch, id, close }: { branch: string; id: string; close: () => void }) {
  const [data, set] = useState<Awaited<ReturnType<typeof details>>>(),
    [error, fail] = useState('');
  useEffect(() => {
    let live = true;
    details(branch, id).then(
      (d) => {
        if (live) set(d);
      },
      (e) => {
        if (live) fail(problem(e));
      },
    );
    return () => {
      live = false;
    };
  }, [branch, id]);
  const j = data?.journal;
  return (
    <Dialog title="تفاصيل القيد" close={close}>
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : data && j ? (
        <>
          <p>
            {j.journal_number} · {j.posting_date} · {data.base.code}
          </p>
          <p>{j.description}</p>
          {j.lines.map((l, i) => (
            <div key={i} className="books-line">
              <strong>
                {l.account_code} · {l.account_name}
              </strong>
              <p>{l.memo}</p>مدين <bdi>{formatter(data.base)(l.debit_base_minor)}</bdi> · دائن{' '}
              <bdi>{formatter(data.base)(l.credit_base_minor)}</bdi>
            </div>
          ))}
        </>
      ) : (
        <Notice kind="loading">تحميل القيد…</Notice>
      )}
    </Dialog>
  );
}
export function periodCommand(
  p: Period | null,
  code: string,
  start: string,
  end: string,
  reason: string,
): Change {
  if (!p) {
    if (
      !code.trim() ||
      !z.iso.date().safeParse(start).success ||
      !z.iso.date().safeParse(end).success ||
      start > end
    )
      throw Error();
    return {
      path: '/accounting/periods',
      method: 'POST',
      body: { periodCode: code.trim(), startsOn: start, endsOn: end },
    };
  }
  if (!reason.trim()) throw Error();
  return {
    path: `/accounting/periods/${encodeURIComponent(p.id)}/${p.status === 'open' ? 'close' : 'reopen'}`,
    method: 'POST',
    body: { reason: reason.trim(), expectedUpdatedAt: p.updated_at },
  };
}
export function ChangePeriod({
  branch,
  name,
  period: p,
  close,
  done,
}: {
  branch: string;
  name: string;
  period: Period | null;
  close: () => void;
  done: () => void;
}) {
  const [code, setCode] = useState(''),
    [start, setStart] = useState(''),
    [end, setEnd] = useState(''),
    [reason, setReason] = useState(''),
    [review, setReview] = useState<Change>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch));
  const title = !p ? 'إنشاء فترة' : p.status === 'open' ? 'إقفال الفترة' : 'إعادة فتح الفترة';
  async function confirm() {
    if (!review || busy) return;
    wait(true);
    fail('');
    try {
      await write(review, (v) => {
        if (p)
          z.object({
            result: z.object({
              periodId: z.literal(p.id),
              status: z.literal(p.status === 'open' ? 'closed' : 'open'),
            }),
          }).parse(v);
        else
          z.object({
            period: z.object({
              id: z.string().min(1),
              startsOn: z.literal(start),
              endsOn: z.literal(end),
              status: z.literal('open'),
            }),
          }).parse(v);
      });
      done();
    } catch (e) {
      fail(problem(e));
      wait(false);
    }
  }
  return (
    <Dialog title={title} close={close} busy={busy}>
      <p>{name}</p>
      {p && (
        <>
          <strong>
            {p.period_code} · {p.starts_on} — {p.ends_on}
          </strong>
          <p>
            {p.status === 'open'
              ? 'يمنع الإقفال الترحيل داخل الفترة. يتحقق الخادم من المطابقة ومن عدم وجود قيود مسودة.'
              : 'ستصبح الفترة متاحة للترحيل مجددًا.'}
          </p>
        </>
      )}
      {review ? (
        <>
          <p>{p ? reason : code + ' · ' + start + ' — ' + end}</p>
          <div className="books-head">
            <Button disabled={busy} onClick={confirm}>
              تأكيد {title}
            </Button>
            <Button
              className="quiet"
              disabled={busy}
              onClick={() => {
                setReview(undefined);
                fail('');
              }}
            >
              تعديل
            </Button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            fail('');
            try {
              setReview(periodCommand(p, code, start, end, reason));
            } catch {
              fail('تحقق من الحقول وترتيب التاريخين.');
            }
          }}
        >
          {p ? (
            <label>
              سبب العملية
              <input
                value={reason}
                maxLength={500}
                required
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          ) : (
            <>
              <label>
                رمز الفترة
                <input value={code} required maxLength={32} onChange={(e) => setCode(e.target.value)} />
              </label>
              <label>
                بداية الفترة
                <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
              <label>
                نهاية الفترة
                <input
                  type="date"
                  required
                  min={start}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
            </>
          )}
          <Button type="submit">مراجعة العملية</Button>
        </form>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </Dialog>
  );
}
