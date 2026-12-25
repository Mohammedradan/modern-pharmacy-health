import { useEffect, useState } from 'react';
import { Button, Notice, Icon } from '../ui/controls';
import { displayMinor, toMinor } from '../catalog/model';
import { formatNumber } from '../lib/formatters';
import {
  closeShift,
  countCash,
  date,
  denominationsFor,
  format,
  message,
  post,
  readShifts,
  type Box,
  type Context,
  type Shift,
} from './model';
import { DialogActions } from '../ui/dialog';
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
  function finish(text: string) {
    select(undefined);
    say(text);
    reload((v) => v + 1);
  }
  return (
    <section className="panel till-shifts">
      <div className="till-head">
        <h2>وردياتي النقدية · {ctx.name}</h2>
        <Button
          className="quiet refresh-control"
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
              <small className="till-blind">
                <Icon name="lock" /> يُكشف الرصيد المتوقع بعد إدخال العدّ الفعلي
              </small>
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
      {target && 'expected' in target && (
        <CloseShift
          ctx={ctx}
          target={target}
          close={() => select(undefined)}
          saved={finish}
        />
      )}
      {target && !('expected' in target) && (
        <OpenShift
          ctx={ctx}
          target={target}
          close={() => select(undefined)}
          saved={finish}
        />
      )}
    </section>
  );
}
type DialogProps<T> = { ctx: Context; target: T; close: () => void; saved: (s: string) => void };
function OpenShift({ ctx, target, close, saved }: DialogProps<Box>) {
  const [input, set] = useState(''),
    [review, show] = useState<{ command: Change; description: string }>();
  const { send, busy, error, fail } = useCommand(ctx.branch);
  function prepare() {
    try {
      fail('');
      const n = toMinor(input, target.scale);
      show({
        command: post('/cash-shifts/open', { cashboxId: target.id, openingFloatMinor: n }),
        description: `العهدة الافتتاحية ${format(target, n)}`,
      });
    } catch (e) {
      fail(message(e));
    }
  }
  return (
    <Modal
      title="فتح وردية"
      close={close}
      busy={busy}
      footer={
        <DialogActions>
          {review ? (
            <>
              <Button
                disabled={busy}
                onClick={() => send(() => review.command, 'shift', () => saved('فُتحت الوردية.'))}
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
            </>
          ) : (
            <Button disabled={busy} onClick={prepare}>
              مراجعة العملية
            </Button>
          )}
        </DialogActions>
      }
    >
      <p>
        {ctx.name} · {target.name} · {target.currency}
      </p>
      {review ? (
        <p className="till-alert">{review.description}</p>
      ) : (
        <label>
          العهدة الافتتاحية
          <input
            dir="ltr"
            inputMode="decimal"
            maxLength={26}
            value={input}
            onChange={(e) => set(e.target.value)}
          />
        </label>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </Modal>
  );
}
/**
 * Blind close: the drawer is counted first, and only then is the expected
 * balance read again from the server and compared with the count.
 */
function CloseShift({ ctx, target, close, saved }: DialogProps<Shift>) {
  const values = denominationsFor(target.currency);
  const [pieces, fill] = useState<Record<number, string>>({}),
    [other, setOther] = useState(''),
    [reason, explain] = useState(''),
    [accepted, accept] = useState(false),
    [reading, read] = useState(false),
    [result, reveal] = useState<{ counted: string; shift: Shift }>();
  const { send, busy, error, fail } = useCommand(ctx.branch),
    canVary = ctx.permissions.includes('cash.shift.close.any');
  const sum = () =>
    countCash(
      values.map((value) => ({ value, count: pieces[value] ?? '' })),
      other,
      target.scale,
    );
  let running = '';
  try {
    running = sum();
  } catch {
    // Incomplete input: the total appears once every field is readable.
  }
  async function compare() {
    fail('');
    let counted: string;
    try {
      counted = sum();
    } catch (e) {
      fail(message(e));
      return;
    }
    read(true);
    try {
      // Sales may have been collected while the cashier was counting.
      const shift = (await readShifts(ctx.branch)).shifts.find((s) => s.id === target.id);
      if (!shift) throw new Error('لم تعد هذه الوردية مفتوحة. حدّث القائمة.');
      reveal({ counted, shift });
    } catch (e) {
      fail(message(e));
    } finally {
      read(false);
    }
  }
  const variance = result ? BigInt(result.counted) - BigInt(result.shift.expected) : 0n,
    size = String(variance < 0n ? -variance : variance),
    // Both the running total and the action live in the dialog footer so the
    // count can never scroll the total away from the button that commits it.
    countFooter = (
      <DialogActions className="till-count-actions">
        <div className="till-sum" role="status">
          إجمالي المعدود
          <strong>
            <bdi>{running ? format(target, running) : '—'}</bdi>
          </strong>
        </div>
        <Button type="submit" form="pos-shift-count" disabled={reading || busy}>
          {reading ? 'جارٍ المقارنة…' : 'اعتماد العدّ وكشف الفرق'}
        </Button>
      </DialogActions>
    ),
    resultFooter = (
      <DialogActions>
        {(!variance || canVary) && (
          <Button
            disabled={busy || (!!variance && (!accepted || !reason.trim()))}
            onClick={() =>
              send(
                () =>
                  closeShift(
                    result!.shift,
                    displayMinor(result!.counted, target.scale),
                    reason,
                    canVary,
                  ).command,
                'result',
                () => saved('أُغلقت الوردية.'),
              )
            }
          >
            {variance ? 'تأكيد الفرق وإغلاق الوردية' : 'تأكيد إغلاق الوردية'}
          </Button>
        )}
        <Button
          className="quiet"
          disabled={busy}
          onClick={() => {
            reveal(undefined);
            accept(false);
            fail('');
          }}
        >
          إعادة العدّ
        </Button>
      </DialogActions>
    );
  return (
    <Modal
      title="إغلاق الوردية"
      close={close}
      busy={busy || reading}
      footer={result ? resultFooter : countFooter}
    >
      <p>
        {ctx.name} · {target.name} · {target.currency}
      </p>
      {!result ? (
        <form
          id="pos-shift-count"
          onSubmit={(e) => {
            e.preventDefault();
            void compare();
          }}
        >
          <p>عُدّ النقد الموجود في الصندوق الآن. لن يظهر الرصيد المتوقع إلا بعد اعتماد العدّ.</p>
          <fieldset className="till-count" disabled={reading}>
            <legend>{values.length ? 'العدّ بالفئات' : 'العدّ الفعلي'}</legend>
            {values.map((value) => {
              let subtotal = '';
              try {
                subtotal = countCash([{ value, count: pieces[value] ?? '' }], '', target.scale);
              } catch {
                // Empty or invalid rows simply show no subtotal.
              }
              return (
                <label className="till-count-row" key={value}>
                  <bdi>{formatNumber(value)}</bdi>
                  <span aria-hidden="true">×</span>
                  <input
                    aria-label={`عدد فئة ${formatNumber(value)}`}
                    dir="ltr"
                    inputMode="numeric"
                    maxLength={9}
                    placeholder="0"
                    value={pieces[value] ?? ''}
                    onChange={(e) => fill({ ...pieces, [value]: e.target.value })}
                  />
                  <bdi>{subtotal ? format(target, subtotal) : '—'}</bdi>
                </label>
              );
            })}
            <label className="till-count-other">
              {values.length ? 'نقد آخر أو قطع غير مدرجة (مبلغ)' : 'النقد المعدود (مبلغ)'}
              <input
                dir="ltr"
                inputMode="decimal"
                maxLength={26}
                value={other}
                onChange={(e) => setOther(e.target.value)}
              />
            </label>
          </fieldset>
        </form>
      ) : (
        <>
          <dl className="till-variance">
            <div>
              <dt>المعدود فعليًا</dt>
              <dd>
                <bdi>{format(target, result.counted)}</bdi>
              </dd>
            </div>
            <div>
              <dt>الرصيد المتوقع</dt>
              <dd>
                <bdi>{format(target, result.shift.expected)}</bdi>
              </dd>
            </div>
          </dl>
          <p
            role="status"
            className={'till-difference ' + (!variance ? 'match' : variance < 0n ? 'short' : 'over')}
          >
            {!variance ? (
              'العدّ مطابق للرصيد المتوقع.'
            ) : (
              <>
                {variance < 0n ? 'عجز في الصندوق: ' : 'زيادة في الصندوق: '}
                <strong>
                  <bdi>{format(target, size)}</bdi>
                </strong>
              </>
            )}
          </p>
          {!!variance && !canVary && (
            <Notice kind="error">
              لا تملك صلاحية إغلاق وردية بفرق نقدي. أعد العدّ أو اطلب من المسؤول المخوّل مراجعتها.
            </Notice>
          )}
          {!!variance && canVary && (
            <>
              <label>
                سبب الفرق
                <input
                  required
                  maxLength={500}
                  value={reason}
                  disabled={busy}
                  onChange={(e) => explain(e.target.value)}
                />
              </label>
              <label className="till-check">
                <input
                  type="checkbox"
                  checked={accepted}
                  disabled={busy}
                  onChange={(e) => accept(e.target.checked)}
                />
                أؤكد أن العدّ نهائي وأن الفرق سيُسجّل على الوردية
              </label>
            </>
          )}
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </Modal>
  );
}
