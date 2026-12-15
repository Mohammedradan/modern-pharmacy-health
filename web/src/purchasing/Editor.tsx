import { useEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { Button, Notice } from '../ui/controls';
import { writer } from '../command';
import { isRecord } from '../lib/errors';
import { amount } from '../directory/model';
import {
  format,
  message,
  post,
  sources,
  today,
  type Plan,
  type Bill,
  type Receipt,
  type Receiving,
} from './model';
import { Entry, FinanceForm, LineForm, Field } from './Forms';
export type Task =
  | { kind: 'new' | 'invoice' }
  | { kind: 'receipt' | 'line'; receipt: Receipt }
  | { kind: 'bill' | 'payment' | 'return'; bill: Bill };
const titles = {
  new: 'سند استلام جديد',
  invoice: 'فاتورة مورد جديدة',
  receipt: 'تفاصيل السند',
  line: 'إضافة بند',
  bill: 'تفاصيل الفاتورة',
  payment: 'سداد للمورد',
  return: 'مرتجع للمورد',
};
type Props = {
  branch: string;
  name: string;
  stock?: Receiving | null | undefined;
  task: Task;
  can: (p: string) => boolean;
  close: () => void;
  saved: (text: string, id?: string | undefined) => void;
};
const resultNames = {
  new: 'receipt',
  line: 'line',
  receipt: 'result',
  payment: 'payment',
  invoice: 'invoice',
  return: 'supplierReturn',
  bill: 'invoice',
};
const verbs = {
  new: 'حُفظت مسودة السند.',
  line: 'أُضيف البند للمسودة دون ترحيل.',
  receipt: 'تم ترحيل السند وتحديث المخزون.',
  payment: 'تم تسجيل الدفعة.',
  invoice: 'تم ترحيل فاتورة المورد.',
  return: 'تم ترحيل المرتجع وتحديث المخزون والذمم.',
  bill: '',
};
export function Editor({ branch, name, stock, task, can, close, saved }: Props) {
  const ref = useRef<HTMLDialogElement>(null),
    [step, choose] = useState(task),
    [plan, review] = useState<Plan>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch));
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    ref.current?.scrollTo?.(0, 0);
  }, [step, plan]);
  const kind = step.kind,
    b = 'bill' in step ? step.bill : null,
    r = 'receipt' in step ? step.receipt : null;
  async function submit() {
    if (!plan || busy) return;
    wait(true);
    fail('');
    try {
      const key = resultNames[kind];
      const schema = z.object({ [key]: z.object({ id: z.string().min(1) }) });
      const result = await write(plan.change, (value) => schema.parse(value));
      const entry = isRecord(result) && isRecord(result[key]) ? result[key] : {};
      const id = z.string().min(1).parse(entry.id);
      saved(verbs[kind], kind === 'new' ? id : kind === 'line' ? r?.id : undefined);
    } catch (e) {
      fail(message(e));
      wait(false);
    }
  }
  let content: ReactNode;
  if (kind === 'new')
    content = (
      <Entry
        review={review}
        build={(f) =>
          post(
            '/inventory/receipts',
            {
              receiptNumber: f.number,
              sourceType: f.source,
              sourceReference: f.reference || null,
              receivedAt: new Date().toISOString(),
            },
            `سند ${f.number} · ${sources[f.source ?? '']} · ${f.reference || 'بلا مرجع'}`,
            'إنشاء مسودة فقط. أضف البنود ثم رحّل المستند بعد المراجعة.',
          )
        }
      >
        <Field name="number" label="رقم السند" max={64} />
        <label>
          مصدر الاستلام
          <select name="source">
            {Object.entries(sources).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Field name="reference" label="مرجع المصدر (اختياري)" optional max={128} />
      </Entry>
    );
  else if (kind === 'receipt' && r && stock) {
    const lines = r.lines.map(
      (l) =>
        `${l.name} · ${l.sku} · ${l.location} · دفعة ${l.batch || '—'} · صلاحية ${l.expiry || '—'} · مقبول ${BigInt(l.quantity) - BigInt(l.rejected)} · مرفوض ${l.rejected} · تكلفة الأساس ${amount(l.cost, 6, stock.currency.code)}`,
    );
    content = (
      <>
        <p>
          {sources[r.source]} · {r.reference || 'بلا مرجع'} · {r.receivedAt.slice(0, 10)}
        </p>
        {lines.length ? (
          lines.map((s, i) => (
            <p className="su-line" key={i}>
              {s}
            </p>
          ))
        ) : (
          <Notice kind="empty">أضف أول بند للسند.</Notice>
        )}
        {r.status === 'draft' && (
          <>
            <small>راجع البنود قبل إضافتها؛ لا يمكن تعديل بند محفوظ هنا.</small>
            <div className="su-actions">
              <Button className="quiet" icon="plus" onClick={() => choose({ kind: 'line', receipt: r })}>
                إضافة بند
              </Button>
              <Button
                disabled={!lines.length}
                onClick={() =>
                  review(
                    post(
                      '/inventory/receipts/' + encodeURIComponent(r.id) + '/post',
                      { expectedLineIds: r.lines.map((l) => l.id) },
                      ...lines,
                      'سيُرحّل المقبول إلى المخزون والمرفوض إلى الحجر. لا يتم إصدار فاتورة تلقائيًا.',
                    ),
                  )
                }
              >
                ترحيل السند
              </Button>
            </div>
          </>
        )}
      </>
    );
  } else if (kind === 'line' && stock && r)
    content = <LineForm branch={branch} stock={stock} receipt={r} review={review} />;
  else if (kind === 'bill' && b)
    content = (
      <>
        <p>
          تاريخ الفاتورة: {b.invoice_date} · الاستحقاق: {b.due_date || 'غير محدد'}
        </p>
        <dl>
          {(
            [
              ['الإجمالي', b.total_minor],
              ['المدفوع', b.paid_minor],
              ['المرتجع', b.returned_minor],
              ['المتبقي', b.outstanding_minor],
            ] as const
          ).map(([label, n]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                <bdi>{format(b, n)}</bdi>
              </dd>
            </div>
          ))}
        </dl>
        {b.status === 'posted' && BigInt(b.outstanding_minor) > 0n && (
          <div className="su-actions">
            {can('purchasing.payment.post') && (
              <Button icon="bank" onClick={() => choose({ kind: 'payment', bill: b })}>
                تسجيل دفعة
              </Button>
            )}
            {can('purchasing.return.read') && can('purchasing.return.post') && (
              <Button className="quiet" onClick={() => choose({ kind: 'return', bill: b })}>
                إرجاع بضاعة
              </Button>
            )}
          </div>
        )}
      </>
    );
  else if (kind === 'invoice' || kind === 'payment' || kind === 'return')
    content = <FinanceForm branch={branch} kind={kind} bill={b} review={review} />;
  return (
    <dialog
      ref={ref}
      aria-labelledby="su-title"
      className="ui-dialog su-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="su-head">
        <h2 id="su-title">{plan ? 'مراجعة العملية' : titles[kind]}</h2>
        <Button disabled={busy} className="quiet" icon="close" aria-label="إغلاق" onClick={close} />
      </div>
      <small>
        {name} · {today()} UTC
      </small>
      {b && (
        <p className="su-chip">
          {b.supplier_name} · <bdi>{b.invoice_number}</bdi> · المتبقي{' '}
          <bdi>{format(b, b.outstanding_minor)}</bdi>
        </p>
      )}
      {r && (
        <p className="su-chip">
          سند <bdi>{r.number}</bdi> · {r.status === 'draft' ? 'مسودة' : 'مرحّل'}
        </p>
      )}
      <div hidden={!!plan}>
        {content}
        {step !== task && (
          <Button className="quiet" onClick={() => choose(task)}>
            رجوع
          </Button>
        )}
      </div>
      {plan && (
        <>
          {plan.summary.map((s, i) => (
            <p key={i} className="su-line">
              {s}
            </p>
          ))}
          {error && <Notice kind="error">{error}</Notice>}
          <div className="su-actions">
            <Button disabled={busy} onClick={submit}>
              {busy ? 'جارٍ التنفيذ…' : error ? 'إعادة المحاولة' : 'تأكيد العملية'}
            </Button>
            <Button
              className="quiet"
              disabled={busy}
              onClick={() => {
                review(undefined);
                fail('');
              }}
            >
              رجوع
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
