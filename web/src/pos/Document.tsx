import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Notice, SelectField } from '../ui/controls';
import { Modal, useCommand } from './shared';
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
  type Context,
  type Sale,
  type Invoice,
  type Choice,
} from './model';
type SnapshotProps = { sale: Sale; invoice: Invoice | null; branch: string };
function Snapshot({ sale, invoice, branch }: SnapshotProps) {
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
function Payment({
  sale,
  busy,
  submit,
}: {
  sale: Sale;
  busy: boolean;
  submit: (c: Choice | null, ref: string, confirmed: boolean) => void;
}) {
  const [items, show] = useState<Choice[]>(),
    [error, fail] = useState(''),
    [key, set] = useState(''),
    [ref, reference] = useState(''),
    [confirmed, check] = useState(false);
  useEffect(() => {
    let live = true;
    readOptions(sale.branch_id)
      .then((o) => {
        if (live) show(choices(sale, o));
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [sale]);
  const credit = sale.creditCustomer,
    eligible =
      credit &&
      credit.currency === sale.currency_code &&
      BigInt(credit.available) >= BigInt(sale.total_minor);
  const item = key && key !== 'credit' ? items?.[Number(key)] : null;
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!items) return <Notice kind="loading">تحميل وسائل التحصيل…</Notice>;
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
        value={key}
        onChange={(v) => {
          set(v);
          reference('');
          check(false);
        }}
        options={[
          { value: '', label: 'اختر طريقة التحصيل' },
          ...items.map((i, n) => ({ value: String(n), label: i.name })),
          ...(eligible ? [{ value: 'credit', label: 'آجل · على حساب العميل' }] : []),
        ]}
      />
      {item?.reference && (
        <label>
          مرجع العملية
          <input
            maxLength={120}
            dir="auto"
            value={ref}
            onChange={(e) => {
              reference(e.target.value);
              check(false);
            }}
          />
        </label>
      )}
      {key && (
        <label className="till-check">
          <input type="checkbox" checked={confirmed} onChange={(e) => check(e.target.checked)} />
          {key === 'credit'
            ? 'أؤكد تحميل المبلغ كاملًا على حساب العميل دون تحصيل'
            : 'أؤكد استلام كامل المبلغ بهذه الطريقة'}
        </label>
      )}
      <Button
        disabled={!confirmed || (!item && key !== 'credit')}
        onClick={() => submit(item ?? null, ref, confirmed)}
      >
        {key === 'credit' ? 'إصدار فاتورة آجلة' : 'تسجيل التحصيل وإصدار الفاتورة'}
      </Button>
    </fieldset>
  );
}
export function Document({ id, ctx, close }: { id: string; ctx: Context; close: () => void }) {
  const [data, show] = useState<Awaited<ReturnType<typeof readDoc>>>(),
    [version, reload] = useState(0),
    [step, select] = useState<'cancel' | 'post' | ''>(''),
    [reason, explain] = useState(''),
    [problem, warn] = useState('');
  const { busy, send, error, fail } = useCommand(ctx.branch);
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
  const snapshot = data && <Snapshot {...data} branch={ctx.name} />;
  return (
    <Modal title={invoice ? 'فاتورة صادرة' : 'تفاصيل البيع'} busy={busy} close={close} resetKey={version}>
      {problem ? (
        <Notice kind="error">{problem}</Notice>
      ) : !sale ? (
        <Notice kind="loading">تحميل المستند…</Notice>
      ) : (
        <>
          {snapshot}
          {invoice ? (
            <>
              <Button icon="print" onClick={() => window.print()}>
                طباعة الفاتورة
              </Button>
              {createPortal(<div className="till-print">{snapshot}</div>, document.body)}
            </>
          ) : sale.source_type !== 'pos' && !payable ? (
            <small>
              بيع مرتبط{sale.source_order_number ? ' بالطلب ' : ' بطلب'}
              {sale.source_order_number && <bdi>{sale.source_order_number}</bdi>} · للعرض فقط.
            </small>
          ) : sale.status === 'draft' ? (
            <>
              <p>راجع أسعار الخادم. ترحيل البيع يخصم المخزون ولا يسجّل تحصيلًا.</p>
              {step ? (
                <>
                  {step === 'cancel' ? (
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
                    <p className="till-alert">
                      هل تؤكد صرف بنود البيع من المخزون؟ لا يمكن إلغاء المسودة بعد الترحيل.
                    </p>
                  )}
                  <div className="till-actions">
                    <Button
                      disabled={busy || (step === 'cancel' && !reason.trim())}
                      onClick={() =>
                        send(
                          () =>
                            post(path + '/' + step, step === 'cancel' ? { reason: reason.trim() } : {}),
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
                        fail('');
                      }}
                    >
                      رجوع
                    </Button>
                  </div>
                </>
              ) : (
                <div className="till-actions">
                  {can('sales.sale.post') && (
                    <Button onClick={() => select('post')}>ترحيل البيع وخصم المخزون</Button>
                  )}
                  {can('sales.sale.create') && (
                    <Button className="quiet" onClick={() => select('cancel')}>
                      إلغاء المسودة
                    </Button>
                  )}
                </div>
              )}
            </>
          ) : payable ? (
            <>
              {sale.source_type === 'order' && (
                <small>
                  بيع ناتج عن الطلب <bdi>{sale.source_order_number ?? '—'}</bdi> · رُحّل
                  وخصم المخزون عند التحويل، وأصدرت الفاتورة التحصيل.
                </small>
              )}
              <Payment
                sale={sale}
                busy={busy}
                submit={(c, r, ok) => send(() => issue(sale, c, r, ok), 'invoice', refresh)}
              />
            </>
          ) : null}
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {busy && <Notice kind="loading">جارٍ التنفيذ…</Notice>}
      {(problem || error) && (
        <Button disabled={busy} className="quiet" onClick={refresh}>
          تحديث المستند
        </Button>
      )}
    </Modal>
  );
}
