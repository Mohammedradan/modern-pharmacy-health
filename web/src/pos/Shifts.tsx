import { useEffect, useState } from 'react';
import { Button, Notice, Icon } from '../ui/controls';
import { toMinor } from '../catalog/model';
import {
  closeShift,
  date,
  format,
  message,
  post,
  readShifts,
  type Box,
  type Context,
  type Shift,
} from './model';
import { Modal, useCommand } from './shared';
import type { Change } from '../command';
export function Shifts({ ctx }: { ctx: Context }) {
  const [data, show] = useState<Awaited<ReturnType<typeof readShifts>>>(),
    [version, reload] = useState(0),
    [error, fail] = useState(''),
    [target, select] = useState<Box | Shift>(),
    [notice, say] = useState('');
  useEffect(() => {
    let live = true;
    fail('');
    show(undefined);
    readShifts(ctx.branch)
      .then((d) => {
        if (live) show(d);
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [ctx.branch, version]);
  return (
    <section className="panel till-shifts">
      <div className="till-head">
        <h2>وردياتي النقدية · {ctx.name}</h2>
        <Button
          className="quiet"
          icon="refresh"
          onClick={() => {
            say('');
            reload((v) => v + 1);
          }}
        >
          تحديث
        </Button>
      </div>
      {notice && <Notice kind="success">{notice}</Notice>}
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : !data ? (
        <Notice kind="loading">تحميل الورديات…</Notice>
      ) : (
        <>
          {!data.shifts.length && <Notice kind="empty">لا توجد وردية مفتوحة باسمك.</Notice>}
          {data.shifts.map((s) => (
            <article className="till-head" key={s.id}>
              <div>
                <strong>{s.name}</strong>
                <small>منذ {date(s.openedAt)}</small>
              </div>
              <div>
                العهدة الافتتاحية <bdi>{format(s, s.opening)}</bdi>
              </div>
              <div>
                المتوقع <bdi>{format(s, s.expected)}</bdi>
              </div>
              {ctx.permissions.includes('cash.shift.close') && (
                <Button onClick={() => select(s)}>إغلاق الوردية</Button>
              )}
            </article>
          ))}
          {ctx.permissions.includes('cash.shift.open') && (
            <>
              <h3>الصناديق المتاحة</h3>
              {data.boxes.length ? (
                data.boxes.map((b) => (
                  <article className="till-head" key={b.id}>
                    <strong>
                      <Icon name="bank" /> {b.name} · {b.currency}
                    </strong>
                    <Button className="quiet" onClick={() => select(b)}>
                      فتح وردية
                    </Button>
                  </article>
                ))
              ) : (
                <small>لا توجد صناديق إضافية نشطة.</small>
              )}
            </>
          )}
        </>
      )}
      {target && (
        <ShiftDialog
          ctx={ctx}
          target={target}
          close={() => select(undefined)}
          saved={(text) => {
            select(undefined);
            say(text);
            reload((v) => v + 1);
          }}
        />
      )}
    </section>
  );
}
function ShiftDialog({
  ctx,
  target,
  close,
  saved,
}: {
  ctx: Context;
  target: Box | Shift;
  close: () => void;
  saved: (s: string) => void;
}) {
  const [input, set] = useState(''),
    [reason, explain] = useState(''),
    [review, show] = useState<{ command: Change; description: string }>();
  const { send, busy, error, fail } = useCommand(ctx.branch);
  const ending = 'expected' in target;
  function prepare() {
    try {
      fail('');
      const n = toMinor(input, target.scale);
      if (ending) {
        const { variance, command } = closeShift(
          target,
          input,
          reason,
          ctx.permissions.includes('cash.shift.close.any'),
        );
        show({
          command,
          description: `المعدود ${format(target, n)} · الفرق ${format(target, variance)} · ${reason.trim()}`,
        });
      } else
        show({
          command: post('/cash-shifts/open', { cashboxId: target.id, openingFloatMinor: n }),
          description: `العهدة الافتتاحية ${format(target, n)}`,
        });
    } catch (e) {
      fail(message(e));
    }
  }
  return (
    <Modal title={ending ? 'إغلاق الوردية' : 'فتح وردية'} close={close} busy={busy}>
      <p>
        {ctx.name} · {target.name} · {target.currency}
      </p>
      {ending && (
        <p>
          الرصيد المتوقع: <bdi>{format(target, target.expected)}</bdi>
        </p>
      )}
      {review ? (
        <>
          <p className="till-alert">{review.description}</p>
          <div className="till-actions">
            <Button
              disabled={busy}
              onClick={() =>
                send(
                  () => review.command,
                  ending ? 'result' : 'shift',
                  () => saved(ending ? 'أُغلقت الوردية.' : 'فُتحت الوردية.'),
                )
              }
            >
              تأكيد العملية
            </Button>
            <Button
              className="quiet"
              disabled={busy}
              onClick={() => {
                show(undefined);
                fail('');
              }}
            >
              رجوع
            </Button>
          </div>
        </>
      ) : (
        <>
          <label>
            {ending ? 'النقد المعدود' : 'العهدة الافتتاحية'}
            <input
              dir="ltr"
              inputMode="decimal"
              maxLength={26}
              value={input}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          {ending && (
            <label>
              سبب الفرق إن وجد
              <input maxLength={500} value={reason} onChange={(e) => explain(e.target.value)} />
            </label>
          )}
          <Button onClick={prepare}>مراجعة العملية</Button>
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </Modal>
  );
}
