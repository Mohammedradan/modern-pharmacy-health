import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice } from '../ui/controls';
import { writer } from '../command';
import { amount } from '../directory/model';
import { statusLabel } from '../orders';
import { OrderStepper } from '../orders/OrderStepper';
import {
  actions,
  available,
  command,
  date,
  message,
  methodName,
  quantity,
  readOrder,
  readRoster,
  type Action,
  type Courier,
  type Order,
  type Rights,
  type Row,
} from './model';
export type Selection = { row: Row; action: 'deliver' | 'fail' | undefined };
export function Contact({
  name,
  phone,
  address,
  notes,
}: {
  name: string;
  phone: string | null;
  address?: string | null | undefined;
  notes?: string | null | undefined;
}) {
  const number = phone?.replace(/[^0-9+]/g, '');
  return (
    <div className="dispatch-contact">
      <strong>
        <Icon name="user" />
        {name}
      </strong>
      {phone && (
        <a href={'tel:' + number}>
          <bdi dir="ltr">{phone}</bdi> · اتصال
        </a>
      )}
      {address && (
        <div>
          <Icon name="pin" />
          {address}
        </div>
      )}
      {notes && <div>ملاحظات: {notes}</div>}
    </div>
  );
}
function Details({ order: o, canOpenPos }: { order: Order; canOpenPos: boolean }) {
  const hold = o.hold;
  return (
    <>
      <div className="dispatch-head">
        <span className={'status ' + o.status}>{statusLabel(o.status)}</span>
        {methodName(o.delivery_method)} · {date(o.submitted_at)}
      </div>
      <OrderStepper status={o.status} method={o.delivery_method} events={o.events} />
      <Contact
        name={o.contact_name}
        phone={o.contact_phone}
        address={o.delivery_address}
        notes={o.delivery_notes}
      />
      {o.fulfillment?.courierName && <p>المندوب: {o.fulfillment.courierName}</p>}
      <h3>أصناف الطلب ({o.lines.length})</h3>
      {o.lines.map((l) => (
        <div key={l.id} className="dispatch-line">
          <strong>
            {l.name} {l.requiresPrescription && <span>يتطلب وصفة معتمدة</span>}
          </strong>
          <div>
            <bdi>{quantity(l.enteredQuantityNumerator, l.enteredQuantityDenominator)}</bdi> {l.unit}
          </div>
          <small>
            <bdi>{l.sku}</bdi>
          </small>
          <small>
            سعر الوحدة:{' '}
            <bdi>
              {l.quotedUnitPriceMinor === null
                ? 'غير محدد'
                : amount(l.quotedUnitPriceMinor, o.scale, l.currencyCode)}
            </bdi>
          </small>
        </div>
      ))}
      <p className="hold">
        <Icon name="inventory" /> حجز المخزون:{' '}
        {hold
          ? {
              active: 'نشط حتى ' + date(hold.expiresAt),
              expired: 'منتهي الصلاحية',
              released: 'تم تحريره',
              consumed: 'تم صرفه',
            }[hold.status]
          : 'لا يوجد'}
      </p>
      {o.sale && (
        <p className="hold">
          <Icon name="cart" /> البيع: <bdi>{o.sale.saleNumber}</bdi> ·{' '}
          {o.sale.invoiceId
            ? 'فاتورة ' +
              (o.sale.invoiceStatus === 'issued' ? 'صادرة' : o.sale.invoiceStatus) +
              (o.sale.settlementStatus === 'paid'
                ? ' · مسددة'
                : o.sale.settlementStatus === 'credit'
                  ? ' · آجلة'
                  : '')
            : 'بانتظار إصدار الفاتورة من نقطة البيع'}
        </p>
      )}
      {o.sale && !o.sale.invoiceId && canOpenPos && (
        <p>
          <a href={'/app/pos?sale=' + encodeURIComponent(o.sale.id)}>فتح البيع في نقطة البيع</a>
        </p>
      )}
      {o.status === 'ready' && !o.handoverReady && (
        <p className="warn">
          {o.sale
            ? 'البيع مرحّل. أصدر الفاتورة من نقطة البيع حتى يمكن التسليم أو الاستلام.'
            : 'التسليم معلّق حتى تحويل الطلب إلى بيع وإصدار فاتورة مسوّاة نقدًا أو آجلًا.'}
        </p>
      )}
      <details>
        <summary>سجل الطلب ({o.events.length})</summary>
        {o.events.map((e, i) => (
          <p key={i}>
            {e.eventType === 'sale_converted'
              ? 'تحويل إلى بيع'
              : e.eventType === 'pickup_collected'
                ? 'استلام من الفرع'
                : statusLabel(e.toStatus ?? e.eventType)}{' '}
            · {date(e.occurredAt)} {e.reason === 'reservation_expired' ? 'انتهى الحجز' : e.reason}
          </p>
        ))}
      </details>
    </>
  );
}
type Props = {
  selection: Selection;
  branchId: string;
  branchName: string;
  rights: Rights;
  canOpenPos: boolean;
  close: () => void;
  refresh: (text?: string) => void;
};
export function OrderDialog({
  selection: { row, action: outcome },
  branchId,
  branchName,
  rights,
  canOpenPos,
  close,
  refresh,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null),
    [write] = useState(() => writer(branchId));
  const [action, choose] = useState<Action | undefined>(outcome),
    [order, show] = useState<Order>(),
    [roster, list] = useState<Courier[]>(),
    [courier, setCourier] = useState(''),
    [reason, explain] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [version, reload] = useState(0),
    [note, say] = useState('');
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let current = true;
    if (!outcome)
      readOrder(branchId, row.id)
        .then((o) => {
          if (current) show(o);
        })
        .catch((e) => {
          if (current) fail(message(e));
        });
    return () => {
      current = false;
    };
  }, [version, branchId, row.id, outcome]);
  useEffect(() => {
    let current = true;
    ref.current?.scrollTo?.(0, 0);
    if (action === 'assign-courier')
      readRoster(branchId)
        .then((data) => {
          if (current) list(data.filter((c) => c.id !== order?.fulfillment?.courierUserId));
        })
        .catch((e) => {
          if (current) fail(message(e));
        });
    return () => {
      current = false;
    };
  }, [action, branchId, order]);
  function reset() {
    choose(undefined);
    setCourier('');
    list(undefined);
    explain('');
    say('');
    fail('');
  }
  function update() {
    reset();
    show(undefined);
    reload((v) => v + 1);
  }
  async function submit() {
    if (!action || busy) return;
    fail('');
    wait(true);
    try {
      const response = (await write(command(action, row, order, reason, courier))) as {
        result?: { saleNumber?: string };
      };
      const saleNumber =
        action === 'convert-to-sale' ? response?.result?.saleNumber : undefined;
      const text = `تم تنفيذ «${actions[action]}» للطلب ${row.orderNumber}${saleNumber ? ` — البيع ${saleNumber}` : ''}`;
      refresh(text);
      if (outcome) close();
      else {
        update();
        say(text);
      }
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  const negative = action === 'fail' || action === 'reject';
  return (
    <dialog
      className="ui-dialog dispatch-dialog"
      ref={ref}
      aria-labelledby="dispatch-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="dispatch-head">
        <h2 id="dispatch-title">
          طلب <bdi>{row.orderNumber}</bdi>
        </h2>
        <Button className="quiet" icon="close" disabled={busy} aria-label="إغلاق" onClick={close} />
      </div>
      <small>{branchName}</small>
      {note && <Notice kind="success">{note}</Notice>}
      {action ? (
        <>
          <h3>{actions[action]}</h3>
          <Contact
            name={order?.contact_name ?? row.contactName}
            phone={order?.contact_phone ?? row.contactPhone}
            address={order?.delivery_address ?? row.address}
          />
          {action === 'accept' && <p>يُحجز المخزون المتاح دون ترحيل بيع أو تحصيل مبلغ.</p>}
          {action === 'convert-to-sale' && (
            <p>يُرحّل البيع ويرصّد المخزون المحجوز دون تسجيل تحصيل. تصدر الفاتورة لاحقًا من نقطة البيع.</p>
          )}
          {action === 'assign-courier' &&
            (roster ? (
              roster.length ? (
                <div className="dispatch-assignment">
                  <label htmlFor="dispatch-courier">المندوب</label>
                  <select id="dispatch-courier" className="ui-select" value={courier} onChange={(e) => setCourier(e.target.value)} disabled={busy}>
                    <option value="">اختر المندوب</option>
                    {roster.map((c) => (
                      <option key={c.id} value={c.id}>{c.displayName}{c.phone ? ` · ${c.phone}` : ''}</option>
                    ))}
                  </select>
                  {!courier && <small>اختر مندوبًا لتفعيل تأكيد العملية.</small>}
                </div>
              ) : (
                <Notice kind="empty">لا يوجد مندوب آخر متاح في الفرع.</Notice>
              )
            ) : (
              !error && <Notice kind="loading">تحميل المندوبين…</Notice>
            ))}
          {(negative || action === 'revalidate') && (
            <label>
              السبب (3–500 حرف)
              <textarea
                maxLength={500}
                value={reason}
                disabled={busy}
                onChange={(e) => explain(e.target.value)}
              />
            </label>
          )}
          {(action === 'deliver' || action === 'collect') && (
            <p>أكّد فقط بعد استلام العميل للطلب فعليًا.</p>
          )}
        </>
      ) : order ? (
        <Details order={order} canOpenPos={canOpenPos} />
      ) : (
        !error && <Notice kind="loading">تحميل الطلب…</Notice>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="dispatch-actions">
        {action ? (
          <>
            <Button
              disabled={busy || (action === 'assign-courier' && !courier)}
              className={negative ? 'negative' : ''}
              onClick={submit}
            >
              {busy ? 'جارٍ الحفظ…' : 'تأكيد العملية'}
            </Button>
            <Button disabled={busy} className="quiet" onClick={outcome ? close : reset}>
              إلغاء
            </Button>
          </>
        ) : (
          <>
            {order &&
              available(order, rights).map((a) => (
                <Button
                  key={a}
                  className={a === 'reject' ? 'negative' : ''}
                  onClick={() => {
                    reset();
                    choose(a);
                  }}
                >
                  {a === 'assign-courier' && order.fulfillment?.courierUserId
                    ? 'تغيير المندوب'
                    : actions[a]}
                </Button>
              ))}
            <Button className="quiet" icon="refresh" onClick={update}>
              تحديث الطلب
            </Button>
          </>
        )}
      </div>
    </dialog>
  );
}
