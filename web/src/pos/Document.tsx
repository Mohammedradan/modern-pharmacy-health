import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Notice, SelectField } from '../ui/controls';
import { DialogActions } from '../ui/dialog';
import { isNearExpiry } from '../lib/expiry';
import { toMinor } from '../catalog/model';
import { Modal, useCommand } from './shared';
import { BatchLine, RxBadge, StockAlert } from './StockInfo';
import { count } from './stock';
import {
  choices,
  date,
  format,
  issue,
  labels,
  message,
  money,
  post,
  readDoc,
  readOptions,
  readRx,
  type Context,
  type Dispense,
  type Sale,
  type Invoice,
  type Choice,
} from './model';
type SnapshotProps = {
  sale: Sale;
  invoice: Invoice | null;
  branch: string;
  /** Product ids the server says need a prescription; empty until known. */
  rx: ReadonlySet<string>;
};
/**
 * The paper invoice printed through the `.till-print` portal (window.print or
 * F9): a structured RTL document — pharmacy header, bordered line-item table
 * and a financial summary box — styled by the `@media print` block of
 * pos.css. It is separate from the on-screen Snapshot, whose flex rows are
 * tuned for the dialog rather than for A4 paper.
 */
function PrintInvoice({ sale, invoice, branch }: { sale: Sale; invoice: Invoice; branch: string }) {
  const amount = (v: string) => money(v, invoice.currency_minor_scale, invoice.currency_code);
  return (
    <div className="till-print">
      <header className="till-print-head">
        <div className="till-print-brand">
          <strong>الصيدلية الحديثة</strong>
          <small>{branch}</small>
        </div>
        <div className="till-print-meta">
          <h2>
            فاتورة <bdi dir="ltr">{invoice.invoice_number}</bdi>
          </h2>
          <small>
            {date(invoice.issued_at)} · {labels[sale.status]}
          </small>
        </div>
      </header>
      {sale.creditCustomer && (
        <p className="till-print-customer">
          العميل: {sale.creditCustomer.name}
          {sale.creditCustomer.lastFour && (
            <>
              {' '}
              · <bdi dir="ltr">{sale.creditCustomer.lastFour}</bdi>
            </>
          )}
        </p>
      )}
      <table className="till-print-lines">
        <thead>
          <tr>
            <th scope="col">الصنف والرمز</th>
            <th scope="col">الكمية والوحدة</th>
            <th scope="col">سعر الوحدة</th>
            <th scope="col">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((l) => {
            const unit = sale.lines.find((s) => s.id === l.sale_line_id)?.unit_name;
            return (
              <tr key={l.id}>
                <th scope="row">
                  {l.product_name_snapshot}
                  <small>
                    <bdi dir="ltr">{l.sku_snapshot}</bdi>
                  </small>
                </th>
                <td>
                  <bdi dir="ltr">
                    {l.entered_quantity_numerator}
                    {l.entered_quantity_denominator !== '1' && '/' + l.entered_quantity_denominator}
                  </bdi>{' '}
                  {unit}
                </td>
                <td>
                  <bdi>{amount(l.unit_price_minor)}</bdi>
                </td>
                <td>
                  <bdi>{amount(l.line_total_minor)}</bdi>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="till-print-totals">
        {BigInt(invoice.tax_minor) > 0n && (
          <div className="till-print-line">
            <span>الضريبة</span>
            <bdi>{amount(invoice.tax_minor)}</bdi>
          </div>
        )}
        {BigInt(invoice.delivery_fee_minor) > 0n && (
          <div className="till-print-line">
            <span>رسوم التوصيل</span>
            <bdi>{amount(invoice.delivery_fee_minor)}</bdi>
          </div>
        )}
        <div className="till-print-line till-print-total">
          <span>الإجمالي</span>
          <strong>
            <bdi>{amount(invoice.total_minor)}</bdi>
          </strong>
        </div>
        <div className="till-print-line">
          <span>المدفوع</span>
          <bdi>{amount(invoice.paid_minor)}</bdi>
        </div>
        <div className="till-print-line">
          <span>الآجل</span>
          <bdi>{amount(invoice.credit_minor)}</bdi>
        </div>
        <div className="till-print-line">
          <span>رقم عملية البيع المرجعي</span>
          <bdi dir="ltr">{sale.sale_number}</bdi>
        </div>
      </div>
      <footer className="till-print-foot">
        <small>الصيدلية الحديثة · {branch} — شكرًا لثقتكم</small>
      </footer>
    </div>
  );
}
function Snapshot({ sale, invoice, branch, rx }: SnapshotProps) {
  const doc = invoice ?? sale,
    amount = (v: string) => money(v, doc.currency_minor_scale, doc.currency_code);
  return (
    <div className="till-snapshot">
      <h2>
        {invoice ? 'فاتورة' : 'بيع'} <bdi>{invoice?.invoice_number ?? sale.sale_number}</bdi>
      </h2>
      <small>
        {branch} · {date(invoice?.issued_at ?? sale.created_at)} · {labels[sale.status]}
      </small>
      {sale.creditCustomer && (
        <p>
          العميل: {sale.creditCustomer.name} · {sale.creditCustomer.lastFour}
        </p>
      )}
      {doc.lines.map((l) => {
        const unit = sale.lines.find(
          (s) => s.id === ('sale_line_id' in l ? l.sale_line_id : l.id),
        )?.unit_name;
        return (
          <article key={l.id}>
            <div>
              <strong>{l.product_name_snapshot}</strong>
              {l.product_id && rx.has(l.product_id) && <RxBadge />}
              <small>
                <bdi>{l.sku_snapshot}</bdi> ·{' '}
                <bdi>
                  {l.entered_quantity_numerator}
                  {l.entered_quantity_denominator !== '1' && '/' + l.entered_quantity_denominator}
                </bdi>{' '}
                {unit} × <bdi>{amount(l.unit_price_minor)}</bdi>
              </small>
            </div>
            <bdi>{amount(l.line_total_minor)}</bdi>
          </article>
        );
      })}
      {BigInt(doc.tax_minor) > 0n && (
        <div className="till-sum till-charge">
          الضريبة <bdi>{amount(doc.tax_minor)}</bdi>
        </div>
      )}
      {BigInt(doc.delivery_fee_minor) > 0n && (
        <div className="till-sum till-charge">
          رسوم التوصيل <bdi>{amount(doc.delivery_fee_minor)}</bdi>
        </div>
      )}
      <div className="till-sum">
        الإجمالي{' '}
        <strong>
          <bdi>{amount(doc.total_minor)}</bdi>
        </strong>
      </div>
      {invoice && (
        <p>
          البيع <bdi>{sale.sale_number}</bdi> · المدفوع <bdi>{amount(invoice.paid_minor)}</bdi> · الآجل{' '}
          <bdi>{amount(invoice.credit_minor)}</bdi>
        </p>
      )}
    </div>
  );
}
/** Everything the payment form and its footer button both need to agree on. */
type PayState = {
  items: Choice[] | undefined;
  error: string;
  method: string;
  reference: string;
  received: string;
  confirmed: boolean;
};
const freshPay = (): PayState => ({
  items: undefined,
  error: '',
  method: '',
  reference: '',
  received: '',
  confirmed: false,
});
function payView(sale: Sale, state: PayState) {
  const credit = sale.creditCustomer,
    eligible =
      !!credit &&
      credit.currency === sale.currency_code &&
      BigInt(credit.available) >= BigInt(sale.total_minor),
    item =
      state.method && state.method !== 'credit'
        ? (state.items?.[Number(state.method)] ?? null)
        : null,
    cash = !!item?.shift,
    total = BigInt(sale.total_minor);
  let change: bigint | null = null;
  if (cash && state.received.trim()) {
    try {
      const paid = BigInt(toMinor(state.received, sale.currency_minor_scale));
      if (paid >= total) change = paid - total;
    } catch {
      // The field stays marked invalid until a readable amount is typed.
    }
  }
  return {
    credit,
    eligible,
    item,
    cash,
    total,
    change,
    blocked: !state.confirmed || (!item && state.method !== 'credit') || (cash && change === null),
    label: state.method === 'credit' ? 'إصدار فاتورة آجلة' : 'تسجيل التحصيل وإصدار الفاتورة',
    render: (n: bigint) => money(String(n), sale.currency_minor_scale, sale.currency_code),
  };
}
function Payment({
  sale,
  busy,
  state,
  update,
}: {
  sale: Sale;
  busy: boolean;
  state: PayState;
  update: (patch: Partial<PayState>) => void;
}) {
  const { credit, eligible, item, cash, change, total, render } = payView(sale, state);
  if (state.error) return <Notice kind="error">{state.error}</Notice>;
  if (!state.items) return <Notice kind="loading">تحميل وسائل التحصيل…</Notice>;
  const items = state.items;
  return (
    <fieldset disabled={busy} className="till-pay">
      <legend>إصدار الفاتورة</legend>
      {credit && (
        <small>
          الائتمان المتاح: <bdi>{format(credit, credit.available)}</bdi>
          {!eligible && ' · لا يكفي للبيع الآجل'}
        </small>
      )}
      {!items.some((i) => i.shift) && (
        <small>يتطلب النقد وسيلة نقدية ووردية مفتوحة باسمك بعملة البيع.</small>
      )}
      <SelectField
        label="طريقة التحصيل"
        value={state.method}
        onChange={(v) =>
          update({ method: v, reference: '', received: '', confirmed: false })
        }
        options={[
          { value: '', label: 'اختر طريقة التحصيل' },
          ...items.map((i, n) => ({ value: String(n), label: i.name })),
          ...(eligible ? [{ value: 'credit', label: 'آجل · على حساب العميل' }] : []),
        ]}
      />
      {cash && (
        <>
          <label>
            المبلغ النقدي المستلم
            <input
              inputMode="decimal"
              dir="ltr"
              maxLength={30}
              value={state.received}
              onChange={(e) => update({ received: e.target.value, confirmed: false })}
            />
          </label>
          <div className={change === null ? 'till-sum till-charge' : 'till-sum'}>
            الباقي للعميل
            <strong>
              <bdi>{change === null ? 'أدخل مبلغًا يغطي الإجمالي' : render(change)}</bdi>
            </strong>
          </div>
          <small>
            الإجمالي <bdi>{render(total)}</bdi> · يُسجَّل في الفاتورة المبلغ المستحق فقط.
          </small>
        </>
      )}
      {item?.reference && (
        <label>
          مرجع العملية
          <input
            maxLength={120}
            dir="auto"
            value={state.reference}
            onChange={(e) => update({ reference: e.target.value, confirmed: false })}
          />
        </label>
      )}
      {state.method && (
        <label className="till-check">
          <input
            type="checkbox"
            checked={state.confirmed}
            onChange={(e) => update({ confirmed: e.target.checked })}
          />
          {state.method === 'credit'
            ? 'أؤكد تحميل المبلغ كاملًا على حساب العميل دون تحصيل'
            : 'أؤكد استلام كامل المبلغ بهذه الطريقة'}
        </label>
      )}
    </fieldset>
  );
}
/** Batches this draft will take from stock, before the cashier confirms it. */
function Dispensing({ plan }: { plan: Dispense }) {
  return (
    <section className="till-dispense" aria-label="الدفعات التي ستُصرف">
      <h3>الدفعات التي ستُصرف</h3>
      {plan.items.map((item) => (
        <div key={item.productId}>
          <strong>{item.productName}</strong>
          {item.batches.map((b, i) => (
            <BatchLine
              key={i}
              batch={b}
              today={plan.today}
              alertDays={plan.expiryAlertDays}
              quantity={count(b.quantityBase, item.unitName)}
            />
          ))}
          {BigInt(item.requestedBase) > BigInt(item.availableBase) && (
            <small className="till-stock out">
              غير كافٍ: المتاح {count(item.availableBase, item.unitName)} والمطلوب{' '}
              {count(item.requestedBase, item.unitName)}
            </small>
          )}
        </div>
      ))}
    </section>
  );
}
export function Document({ id, ctx, close }: { id: string; ctx: Context; close: () => void }) {
  const [data, show] = useState<Awaited<ReturnType<typeof readDoc>>>(),
    [version, reload] = useState(0),
    [step, select] = useState<'cancel' | 'post' | ''>(''),
    [reason, explain] = useState(''),
    [problem, warn] = useState(''),
    [reviewed, accept] = useState(false),
    [short, explainShort] = useState(false),
    [pay, setPay] = useState<PayState>(freshPay),
    [rx, flag] = useState<ReadonlySet<string>>(() => new Set());
  const { busy, send, error, fail, shortage } = useCommand(ctx.branch);
  useEffect(() => explainShort(!!shortage), [shortage]);
  // F9 prints the document that is already on screen; the same control is
  // exposed to screen readers through the print button's text.
  useEffect(() => {
    function onPrint(event: KeyboardEvent) {
      if (event.key !== 'F9' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      window.print();
    }
    window.addEventListener('keydown', onPrint);
    return () => window.removeEventListener('keydown', onPrint);
  }, []);
  useEffect(() => {
    let live = true;
    readDoc(ctx.branch, id)
      .then((result) => {
        if (live) show(result);
      })
      .catch((e) => {
        if (live) warn(message(e));
      });
    return () => {
      live = false;
    };
  }, [id, ctx.branch, version]);
  function refresh() {
    show(undefined);
    select('');
    accept(false);
    warn('');
    fail('');
    reload((v) => v + 1);
  }
  const sale = data?.sale,
    invoice = data?.invoice,
    can = (p: string) => ctx.permissions.includes(p),
    payable =
      !!sale && sale.status === 'posted' && sale.invoiceId === null && can('finance.invoice.issue'),
    path = '/sales/' + encodeURIComponent(id);
  /**
   * The prescription flag is server knowledge the till does not carry, so it is
   * read for order sales only, once per unique product, and abandoned with the
   * document. A failure leaves the review exactly as it was.
   */
  useEffect(() => {
    if (sale?.source_type !== 'order') return;
    const ids = sale.lines.flatMap((l) => (l.product_id ? [l.product_id] : []));
    if (!ids.length) return;
    const controller = new AbortController();
    void readRx(ids, controller.signal).then((found) => {
      if (!controller.signal.aborted && found.size) flag(found);
    });
    return () => controller.abort();
  }, [sale]);
  useEffect(() => {
    if (!sale || !payable) return;
    let live = true;
    setPay(freshPay());
    readOptions(sale.branch_id)
      .then((options) => {
        if (live) setPay((current) => ({ ...current, items: choices(sale, options) }));
      })
      .catch((e) => {
        if (live) setPay((current) => ({ ...current, error: message(e) }));
      });
    return () => {
      live = false;
    };
  }, [sale, payable]);
  const plan = sale?.dispense,
    lacking = (plan?.items ?? [])
      .filter((i) => BigInt(i.requestedBase) > BigInt(i.availableBase))
      .map((i) => ({
        productId: i.productId,
        name: i.productName,
        unitName: i.unitName,
        requested: BigInt(i.requestedBase),
        available: BigInt(i.availableBase),
      })),
    expiring = !!plan?.items.some((i) =>
      i.batches.some((b) => isNearExpiry(b.expiryDate, plan.today, plan.expiryAlertDays)),
    );
  const snapshot = data && <Snapshot {...data} branch={ctx.name} rx={rx} />;
  const view = sale ? payView(sale, pay) : undefined;
  let footer: ReactNode = undefined;
  if (invoice) {
    footer = (
      <Button icon="print" onClick={() => window.print()} title="اختصار F9">
        طباعة الفاتورة
      </Button>
    );
  } else if (sale && sale.status === 'draft') {
    footer = step ? (
      <>
        <Button
          disabled={busy || (step === 'cancel' ? !reason.trim() : expiring && !reviewed)}
          onClick={() =>
            send(
              () => post(path + '/' + step, step === 'cancel' ? { reason: reason.trim() } : {}),
              'result',
              refresh,
            )
          }
        >
          {step === 'cancel' ? 'تأكيد الإلغاء' : 'تأكيد الترحيل'}
        </Button>
        <Button
          className="quiet"
          disabled={busy}
          onClick={() => {
            select('');
            accept(false);
            fail('');
          }}
        >
          رجوع
        </Button>
      </>
    ) : (
      <>
        {can('sales.sale.post') && (
          <Button onClick={() => (lacking.length ? explainShort(true) : select('post'))}>
            ترحيل البيع وخصم المخزون
          </Button>
        )}
        {can('sales.sale.create') && (
          <Button className="quiet" onClick={() => select('cancel')}>
            إلغاء المسودة
          </Button>
        )}
      </>
    );
  } else if (payable && view) {
    footer = (
      <Button type="submit" form="pos-payment" disabled={busy || view.blocked}>
        {view.label}
      </Button>
    );
  } else if (problem || error) {
    footer = (
      <Button disabled={busy} className="quiet" onClick={refresh}>
        تحديث المستند
      </Button>
    );
  }
  // The shortage window replaces the document dialog instead of stacking on it.
  if (short)
    return (
      <StockAlert
        {...(shortage ? { text: error } : { items: lacking })}
        close={() => explainShort(false)}
        action={{
          label: 'تحديث المستند',
          run: () => {
            explainShort(false);
            refresh();
          },
        }}
      />
    );
  return (
    <Modal
      title={invoice ? 'فاتورة صادرة' : 'تفاصيل البيع'}
      busy={busy}
      close={close}
      resetKey={version}
      footer={footer ? <DialogActions>{footer}</DialogActions> : undefined}
    >
      {problem ? (
        <Notice kind="error">{problem}</Notice>
      ) : !sale ? (
        <Notice kind="loading">تحميل المستند…</Notice>
      ) : (
        <>
          {snapshot}
          {invoice ? (
            createPortal(<PrintInvoice sale={sale} invoice={invoice} branch={ctx.name} />, document.body)
          ) : sale.source_type !== 'pos' && !payable ? (
            <small>
              بيع مرتبط{sale.source_order_number ? ' بالطلب ' : ' بطلب'}
              {sale.source_order_number && <bdi>{sale.source_order_number}</bdi>} · للعرض فقط.
            </small>
          ) : sale.status === 'draft' ? (
            <>
              <p>راجع أسعار الخادم. ترحيل البيع يخصم المخزون ولا يسجّل تحصيلًا.</p>
              {plan && step !== 'cancel' && <Dispensing plan={plan} />}
              {step ? (
                step === 'cancel' ? (
                  <label>
                    سبب الإلغاء
                    <input
                      value={reason}
                      disabled={busy}
                      maxLength={500}
                      onChange={(e) => explain(e.target.value)}
                    />
                  </label>
                ) : (
                  <>
                    {expiring && (
                      <div className="till-alert" role="alert">
                        <strong>تنبيه: أصناف قريبة من انتهاء الصلاحية</strong>
                        <p>تحقق من التاريخ المطبوع على العبوة وأبلغ العميل قبل التسليم.</p>
                        <label className="till-check">
                          <input
                            type="checkbox"
                            checked={reviewed}
                            disabled={busy}
                            onChange={(e) => accept(e.target.checked)}
                          />
                          راجعت الدفعات القريبة من الانتهاء وأؤكد صرفها
                        </label>
                      </div>
                    )}
                    <p className={expiring ? undefined : 'till-alert'}>
                      هل تؤكد صرف بنود البيع من المخزون؟ لا يمكن إلغاء المسودة بعد الترحيل.
                    </p>
                  </>
                )
              ) : null}
            </>
          ) : payable ? (
            <>
              {sale.source_type === 'order' && (
                <small>
                  بيع ناتج عن الطلب <bdi>{sale.source_order_number ?? '—'}</bdi> · رُحّل
                  وخصم المخزون عند التحويل، وأصدرت الفاتورة التحصيل.
                </small>
              )}
              <form
                id="pos-payment"
                onSubmit={(e) => {
                  e.preventDefault();
                  const now = payView(sale, pay);
                  if (busy || now.blocked) return;
                  send(
                    () =>
                      issue(sale, now.item ?? null, pay.reference, pay.confirmed, now.cash ? pay.received : undefined),
                    'invoice',
                    refresh,
                  );
                }}
              >
                <Payment
                  sale={sale}
                  busy={busy}
                  state={pay}
                  update={(patch) => setPay((current) => ({ ...current, ...patch }))}
                />
              </form>
            </>
          ) : null}
        </>
      )}
      {error && !short && <Notice kind="error">{error}</Notice>}
      {busy && <Notice kind="loading">جارٍ التنفيذ…</Notice>}
    </Modal>
  );
}
