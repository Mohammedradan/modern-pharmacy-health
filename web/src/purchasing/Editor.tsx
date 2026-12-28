import { useEffect, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { Button, Notice } from '../ui/controls';
import { DialogActions, DialogFrame } from '../ui/dialog';
import { useUnsavedGuard } from '../ui/unsaved';
import { writer } from '../command';
import { isRecord } from '../lib/errors';
import { amount } from '../directory/model';
import {
  format,
  isShortDated,
  message,
  post,
  receiptImpact,
  sources,
  today,
  billLines,
  baseCost,
  type InvoiceLine,
  type Plan,
  type Bill,
  type Receipt,
  type Receiving,
} from './model';
import { formatNumber } from '../lib/formatters';
import { Entry, FinanceForm, LineForm, Field } from './Forms';
import { GoodsReceipt, PurchaseInvoice, printFilename, usePrintJob } from '../print';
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
  const [step, choose] = useState(task),
    [plan, review] = useState<Plan>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [write] = useState(() => writer(branch)),
    [lines, setLines] = useState<InvoiceLine[]>(),
    [linesError, failLines] = useState(''),
    guard = useUnsavedGuard();
  const receiptPrint = usePrintJob();
  const billPrint = usePrintJob();
  const kind = step.kind,
    b = 'bill' in step ? step.bill : null,
    r = 'receipt' in step ? step.receipt : null;
  useEffect(() => {
    if (kind !== 'bill' || !b) return;
    let live = true;
    setLines(undefined);
    failLines('');
    billLines(branch, b.id)
      .then((result) => {
        if (live) setLines(result);
      })
      .catch((e) => {
        if (live) failLines(message(e));
      });
    return () => {
      live = false;
    };
    // `b` is replaced only when another bill is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, b?.id, branch]);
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
              {r.status === 'draft' && isShortDated(r.lines[i]?.expiry ?? null, stock) && (
                <strong className="su-short">صلاحية قصيرة</strong>
              )}
            </p>
          ))
        ) : (
          <Notice kind="empty">أضف أول بند للسند.</Notice>
        )}
        {r.status === 'draft' && (
          <>
            <small>
              راجع البنود قبل إضافتها؛ لا يمكن تعديل بند محفوظ هنا. لا يدعم الخادم حاليًا إلغاء
              مسودة السند أو حذف بنودها، لذا تحقق جيدًا قبل الحفظ.
            </small>
            <div className="su-actions">
              <Button className="quiet" icon="plus" onClick={() => choose({ kind: 'line', receipt: r })}>
                إضافة بند
              </Button>
              <Button
                disabled={!lines.length}
                onClick={() => {
                  const impact = receiptImpact(r, stock.currency.minorUnitScale);
                  review(
                    post(
                      '/inventory/receipts/' + encodeURIComponent(r.id) + '/post',
                      { expectedLineIds: r.lines.map((l) => l.id) },
                      `الأثر المخزني: ${impact.lines === 1 ? 'صنف واحد' : impact.lines + ' أصناف'} · صافي المقبول ${formatNumber(impact.acceptedBase)}${
                        impact.rejectedBase > 0n ? ' · المرفوض للحجر ' + formatNumber(impact.rejectedBase) : ''
                      } وحدة أساس.`,
                      `الأثر المالي: إجمالي قيمة السند ${amount(String(impact.valueMinor), stock.currency.minorUnitScale, stock.currency.code)}.`,
                      ...lines,
                      'سيُرحّل المقبول إلى المخزون والمرفوض إلى الحجر. لا يتم إصدار فاتورة تلقائيًا.',
                    ),
                  );
                }}
              >
                ترحيل السند
              </Button>
            </div>
          </>
        )}
      </>
    );
  } else if (kind === 'line' && stock && r)
    content = <LineForm branch={branch} stock={stock} receipt={r} review={review} can={can} />;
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
        <h3>بنود الفاتورة</h3>
        {linesError ? (
          <Notice kind="error">{linesError}</Notice>
        ) : !lines ? (
          <Notice kind="loading">تحميل البنود…</Notice>
        ) : !lines.length ? (
          <Notice kind="empty">لا توجد بنود مرتبطة بالسند.</Notice>
        ) : (
          lines.map((l) => (
            <div className="su-line" key={l.id}>
              <strong>{l.product_name}</strong> · <bdi>{l.sku}</bdi> · {l.location_code} · دفعة{' '}
              <bdi>{l.batch_number || '—'}</bdi> · صلاحية {l.expiry_date || '—'} · مقبول{' '}
              <bdi>{String(BigInt(l.quantity_base) - BigInt(l.rejected_base))}</bdi> أساس ·{' '}
              {l.rejected_base !== '0' && <>مرفوض <bdi>{l.rejected_base}</bdi> · </>}
              تكلفة الأساس {format(b, baseCost(l.unit_cost_scaled, b.currency_minor_scale))}
            </div>
          ))
        )}
        <small>البنود موروثة من سند الاستلام للعرض فقط ولا تُعدّل من الفاتورة.</small>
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
    content = <FinanceForm branch={branch} kind={kind} bill={b} review={review} can={can} />;
  // Review actions live in the frame footer so they stay visible while the
  // summary scrolls; a confirmation never opens a second dialog.
  return (
    <DialogFrame
      title={plan ? 'مراجعة العملية' : titles[kind]}
      className="su-dialog"
      busy={busy}
      dismissible={(kind === 'bill' || kind === 'receipt') && !plan}
      guard={guard}
      scrollKey={plan ?? step}
      footer={
        plan ? (
          <DialogActions>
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
          </DialogActions>
        ) : kind === 'receipt' && r ? (
          <DialogActions>
            <Button
              icon="print"
              onClick={() => receiptPrint.print(printFilename('سند-استلام', r.number, name))}
            >
              طباعة السند
            </Button>
          </DialogActions>
        ) : kind === 'bill' && b && lines ? (
          <DialogActions>
            <Button
              icon="print"
              onClick={() => billPrint.print(printFilename('فاتورة-مشتريات', b.invoice_number, name))}
            >
              طباعة الفاتورة
            </Button>
          </DialogActions>
        ) : undefined
      }
      onClose={close}
    >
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
      {kind === 'receipt' && r && stock ? (
        <GoodsReceipt
          ref={receiptPrint.ref}
          identity={{ branchName: name }}
          number={r.number}
          status={r.status === 'draft' ? 'مسودة' : 'مرحّل'}
          date={r.receivedAt.slice(0, 10)}
          source={sources[r.source] ?? r.source}
          reference={r.reference}
          draft={r.status === 'draft'}
          lines={r.lines.map((l) => {
            const accepted =
              BigInt(l.quantity) > BigInt(l.rejected)
                ? String(BigInt(l.quantity) - BigInt(l.rejected))
                : '0';
            const unit = baseCost(l.cost, stock.currency.minorUnitScale);
            return {
              id: l.id,
              name: l.name,
              sku: l.sku,
              batch: l.batch,
              expiry: l.expiry,
              accepted,
              rejected: l.rejected,
              cost: unit,
              total: String(BigInt(accepted) * BigInt(unit)),
            };
          })}
          scale={stock.currency.minorUnitScale}
          currency={stock.currency.code}
          total={String(receiptImpact(r, stock.currency.minorUnitScale).valueMinor)}
        />
      ) : null}
      {kind === 'bill' && b && lines ? (
        <PurchaseInvoice
          ref={billPrint.ref}
          identity={{ branchName: name }}
          number={b.invoice_number}
          status={b.status === 'posted' ? 'مرحّلة' : b.status}
          date={b.invoice_date}
          due={b.due_date}
          supplier={b.supplier_name}
          lines={lines.map((l) => ({
            id: l.id,
            name: l.product_name,
            sku: l.sku,
            batch: l.batch_number,
            expiry: l.expiry_date,
            accepted: String(BigInt(l.quantity_base) - BigInt(l.rejected_base)),
            rejected: l.rejected_base,
            cost: baseCost(l.unit_cost_scaled, b.currency_minor_scale),
          }))}
          scale={b.currency_minor_scale}
          currency={b.currency_code}
          total={b.total_minor}
          paid={b.paid_minor}
          returned={b.returned_minor}
          outstanding={b.outstanding_minor}
        />
      ) : null}
      <div hidden={!!plan}>
        {content}
        {step !== task && (
          <Button
            className="quiet"
            onClick={async () => {
              if (await guard.leave()) choose(task);
            }}
          >
            رجوع
          </Button>
        )}
      </div>
      {plan && kind === 'receipt' && r && stock && (
        <section className="su-impact" aria-label="ملخص أثر الترحيل">
          <h3>ملخص أثر الترحيل</h3>
          {(() => {
            const impact = receiptImpact(r, stock.currency.minorUnitScale);
            return (
              <dl>
                <div>
                  <dt>عدد الأصناف</dt>
                  <dd>{impact.lines}</dd>
                </div>
                <div>
                  <dt>الكمية المقبولة (تدخل المخزون)</dt>
                  <dd>{formatNumber(impact.acceptedBase)} وحدة أساس</dd>
                </div>
                {impact.rejectedBase > 0n && (
                  <div>
                    <dt>الكمية المرفوضة (إلى الحجر)</dt>
                    <dd>{formatNumber(impact.rejectedBase)} وحدة أساس</dd>
                  </div>
                )}
                <div>
                  <dt>إجمالي قيمة السند</dt>
                  <dd>
                    <bdi>{amount(String(impact.valueMinor), stock.currency.minorUnitScale, stock.currency.code)}</bdi>
                  </dd>
                </div>
              </dl>
            );
          })()}
          <small>
            القيمة تقديرية بضرب الكمية المقبولة في تكلفة الوحدة المسجلة لكل بند؛ ويعتمدها الخادم
            عند الترحيل.
          </small>
        </section>
      )}
      {plan && (
        <>
          {plan.warning && (
            <p className="su-line su-short" role="alert">
              {plan.warning.title}: {plan.warning.message}
            </p>
          )}
          {plan.summary.map((s, i) => (
            <p key={i} className="su-line">
              {s}
            </p>
          ))}
          {error && <Notice kind="error">{error}</Notice>}
        </>
      )}
    </DialogFrame>
  );
}
