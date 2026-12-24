import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Notice } from '../ui/controls';
import { DialogActions, DialogFrame } from '../ui/dialog';
import { useUnsavedGuard } from '../ui/unsaved';
import { writer } from '../command';
import { amount } from '../directory/model';
import { statusLabel } from '../orders';
import { formatOrderMoment, OrderStepper } from '../orders/OrderStepper';
import {
  actions,
  available,
  command,
  message,
  methodName,
  quantity,
  readOrder,
  readRoster,
  waitingInfo,
  type Action,
  type Courier,
  type Order,
  type Rights,
  type Row,
} from './model';
export type Selection = { row: Row; action: Action | undefined };
export function Contact({
  name,
  phone,
  address,
  notes,
  courier,
}: {
  name: string;
  phone: string | null;
  address?: string | null | undefined;
  notes?: string | null | undefined;
  courier?: string | null | undefined;
}) {
  const number = phone?.replace(/[^0-9+]/g, '');
  const hasRows = Boolean(phone || address || notes || courier);
  return (
    <div className="dispatch-contact">
      <div className="dispatch-contact-head">
        <span className="dispatch-contact-avatar" aria-hidden="true">
          <Icon name="user" />
        </span>
        <div className="dispatch-contact-identity">
          <span className="dispatch-kicker">العميل</span>
          <strong className="dispatch-contact-name">{name}</strong>
        </div>
      </div>
      {hasRows && (
        <dl className="dispatch-contact-rows">
          {phone && (
            <>
              <dt>الهاتف</dt>
              <dd>
                <a className="dispatch-phone-link" href={'tel:' + number}>
                  <bdi dir="ltr">{phone}</bdi>
                  <span className="dispatch-call-chip">اتصال</span>
                </a>
              </dd>
            </>
          )}
          {address && (
            <>
              <dt>العنوان</dt>
              <dd className="dispatch-contact-address">{address}</dd>
            </>
          )}
          {notes && (
            <>
              <dt>ملاحظات</dt>
              <dd className="dispatch-contact-notes">{notes}</dd>
            </>
          )}
          {courier && (
            <>
              <dt>المندوب</dt>
              <dd>{courier}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}
function Details({
  order: o,
  canOpenPos,
  branchName,
  waitingSince,
}: {
  order: Order;
  canOpenPos: boolean;
  branchName: string;
  waitingSince?: string | null | undefined;
}) {
  const hold = o.hold;
  const holdText = hold
    ? hold.status === 'active'
      ? 'نشط'
      : { expired: 'منتهي الصلاحية', released: 'تم تحريره', consumed: 'تم صرفه' }[hold.status]
    : 'لا يوجد';
  const waiting = waitingInfo(
    waitingSince ?? (o.status === 'submitted' || o.status === 'under_review' ? o.submitted_at : null),
  );
  return (
    <div className="dispatch-details">
      <div className="dispatch-summary">
        <div className="dispatch-summary-top">
          <span className={'status status-badge ' + o.status}>{statusLabel(o.status)}</span>
          {waiting && (
            <span
              className={'dispatch-waiting-badge' + (waiting.overdue ? ' is-overdue' : '')}
              data-overdue={waiting.overdue ? 'true' : undefined}
            >
              <Icon name={waiting.overdue ? 'warning' : 'calendar'} />
              <span>{waiting.text}</span>
            </span>
          )}
          <span className="dispatch-method-tag">
            <Icon name={o.delivery_method === 'delivery' ? 'courier' : 'building'} />
            {methodName(o.delivery_method)}
          </span>
        </div>
        <div className="dispatch-summary-meta">
          <div className="dispatch-meta-cell">
            <span className="dispatch-meta-label">الفرع</span>
            <span className="dispatch-meta-value">{branchName}</span>
          </div>
          <div className="dispatch-meta-cell">
            <span className="dispatch-meta-label">وقت الإرسال</span>
            <span className="dispatch-meta-value dispatch-time-value">
              <time dateTime={o.submitted_at}>
                <bdi dir="ltr">{formatOrderMoment(o.submitted_at)}</bdi>
              </time>
            </span>
          </div>
        </div>
      </div>
      <OrderStepper
        status={o.status}
        method={o.delivery_method}
        events={o.events}
        approvalRequired={o.approvalRequired ?? (o.approval_required === undefined ? undefined : o.approval_required === 1)}
      />
      {o.partnerReturnBadge && <p className="notice partner-return-badge">{o.partnerReturnBadge}</p>}
      <Contact
        name={o.contact_name}
        phone={o.contact_phone}
        address={o.delivery_address}
        notes={o.delivery_notes}
        courier={o.fulfillment?.courierName}
      />
      <section className="dispatch-items" aria-label="أصناف الطلب">
        <div className="dispatch-section-head">
          <h3 className="dispatch-section-title">أصناف الطلب</h3>
          <span className="dispatch-count-badge">{o.lines.length}</span>
        </div>
        {o.lines.length ? (
          <div className="dispatch-items-list">
            {o.lines.map((l) => (
              <div key={l.id} className="dispatch-line">
                <div className="dispatch-line-top">
                  <strong className="dispatch-item-name">{l.name}</strong>
                  <span className="dispatch-item-qty">
                    <bdi dir="ltr">
                      {quantity(l.enteredQuantityNumerator, l.enteredQuantityDenominator)}
                    </bdi>
                    <span>{l.unit}</span>
                  </span>
                </div>
                {l.requiresPrescription && (
                  <div className="dispatch-item-badges">
                    <span className="dispatch-rx-badge">
                      <Icon name="prescription" />
                      <span>يتطلب وصفة معتمدة</span>
                    </span>
                  </div>
                )}
                <div className="dispatch-line-meta">
                  <span className="dispatch-item-sku">
                    <span className="dispatch-meta-label">الرمز</span>
                    <bdi dir="ltr">{l.sku}</bdi>
                  </span>
                  <span className="dispatch-item-price">
                    <span className="dispatch-meta-label">سعر الوحدة</span>
                    <bdi className="dispatch-price-value" dir={l.quotedUnitPriceMinor === null ? undefined : 'ltr'}>
                      {l.quotedUnitPriceMinor === null
                        ? 'غير محدد'
                        : amount(l.quotedUnitPriceMinor, o.scale, l.currencyCode)}
                    </bdi>
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="dispatch-empty-lines">لا توجد أصناف مسجّلة لهذا الطلب.</p>
        )}
      </section>
      {(hold || o.sale) && (
        <div className="dispatch-ops">
          <div className="dispatch-ops-row">
            <span className="dispatch-ops-icon" aria-hidden="true">
              <Icon name="inventory" />
            </span>
            <div className="dispatch-ops-text">
              <span className="dispatch-meta-label">حجز المخزون</span>
              <strong className="dispatch-ops-value">
                {hold ? (
                  hold.status === 'active' ? (
                    <span className="dispatch-hold-active">
                      <span>نشط حتى</span>
                      <bdi dir="ltr">{formatOrderMoment(hold.expiresAt)}</bdi>
                    </span>
                  ) : (
                    holdText
                  )
                ) : (
                  'لا يوجد'
                )}
              </strong>
            </div>
          </div>
          {o.sale && (
            <div className="dispatch-ops-row">
              <span className="dispatch-ops-icon" aria-hidden="true">
                <Icon name="cart" />
              </span>
              <div className="dispatch-ops-text">
                <span className="dispatch-meta-label">البيع</span>
                <strong className="dispatch-ops-value dispatch-sale-number">
                  <bdi dir="ltr">{o.sale.saleNumber}</bdi>
                </strong>
                <small className="dispatch-sale-status">
                  {o.sale.invoiceId
                    ? 'فاتورة ' +
                      (o.sale.invoiceStatus === 'issued' ? 'صادرة' : o.sale.invoiceStatus) +
                      (o.sale.settlementStatus === 'paid'
                        ? ' · مسددة'
                        : o.sale.settlementStatus === 'credit'
                          ? ' · آجلة'
                          : '')
                    : 'بانتظار إصدار الفاتورة من نقطة البيع'}
                </small>
              </div>
            </div>
          )}
          {o.sale && !o.sale.invoiceId && canOpenPos && (
            <div className="dispatch-ops-footer">
              <a className="ui-button quiet dispatch-pos-link" href={'/app/pos?sale=' + encodeURIComponent(o.sale.id)}>
                فتح البيع في نقطة البيع
              </a>
            </div>
          )}
        </div>
      )}
      {o.status === 'ready' && !o.handoverReady && (
        <p className="warn">
          {o.sale
            ? 'البيع مرحّل. أصدر الفاتورة من نقطة البيع حتى يمكن التسليم أو الاستلام.'
            : 'التسليم معلّق حتى تحويل الطلب إلى بيع وإصدار فاتورة مسوّاة نقدًا أو آجلًا.'}
        </p>
      )}
      <details className="dispatch-log">
        <summary>
          <span className="dispatch-log-title">
            <Icon name="audit" />
            <span>سجل الطلب</span>
          </span>
          <span className="dispatch-log-tools">
            <span className="dispatch-count-badge">{o.events.length}</span>
            <span className="dispatch-log-chevron" aria-hidden="true">
              <Icon name="chevron" />
            </span>
          </span>
        </summary>
        <ul className="dispatch-log-list">
          {o.events.map((e, i) => (
            <li key={i} className="dispatch-log-item">
              <div className="dispatch-log-line">
                <strong>
                  {e.eventType === 'sale_converted'
                    ? 'تحويل إلى بيع'
                    : e.eventType === 'pickup_collected'
                      ? 'استلام من الفرع'
                      : statusLabel(e.toStatus ?? e.eventType)}
                </strong>
                <time dateTime={e.occurredAt}>
                  <bdi dir="ltr">{formatOrderMoment(e.occurredAt)}</bdi>
                </time>
              </div>
              {e.reason && (
                <small className="dispatch-log-reason">
                  {e.reason === 'reservation_expired' ? 'انتهى الحجز' : e.reason}
                </small>
              )}
            </li>
          ))}
        </ul>
      </details>
    </div>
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
  const [write] = useState(() => writer(branchId)),
    guard = useUnsavedGuard();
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
    guard.reset();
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
  const cancel = useRef<HTMLButtonElement>(null);
  // An accidental Enter must not reject or fail an order.
  useEffect(() => {
    if (negative) cancel.current?.focus();
  }, [negative]);
  const viewActions = order && !action ? available(order, rights) : [];
  const footer = action || viewActions.length > 0 ? (
    <DialogActions className="dispatch-actions">
      {action ? (
        <>
          <Button
            disabled={busy || (action === 'assign-courier' && !courier)}
            className={negative ? 'negative' : ''}
            onClick={submit}
          >
            {busy ? 'جارٍ الحفظ…' : 'تأكيد العملية'}
          </Button>
          <Button
            ref={cancel}
            disabled={busy}
            className="quiet"
            onClick={async () => {
              if (await guard.leave()) outcome ? close() : reset();
            }}
          >
            إلغاء
          </Button>
        </>
      ) : (
        viewActions.map((a, index) => (
          <Button
            key={a}
            className={a === 'reject' ? 'negative' : index === 0 ? '' : 'quiet'}
            onClick={() => {
              reset();
              choose(a);
            }}
          >
            {a === 'assign-courier' && order?.fulfillment?.courierUserId
              ? 'تغيير المندوب'
              : actions[a]}
          </Button>
        ))
      )}
    </DialogActions>
  ) : undefined;
  return (
    <DialogFrame
      className="dispatch-dialog"
      bodyClassName="dispatch-body"
      icon="orders"
      title={
        <span className="dispatch-dialog-title">
          طلب <bdi className="dispatch-ltr-id" dir="ltr">{row.orderNumber}</bdi>
        </span>
      }
      headerAction={
        !action ? (
          <Button
            className="quiet dispatch-refresh-btn dispatch-header-refresh"
            icon="refresh"
            aria-label="تحديث الطلب"
            onClick={update}
          >
            تحديث الطلب
          </Button>
        ) : undefined
      }
      busy={busy}
      dismissible={!action}
      guard={guard}
      scrollKey={action}
      onClose={close}
      footer={footer}
    >
        {note && <Notice kind="success">{note}</Notice>}
        {action ? (
          <div className="dispatch-action-body">
            <div className="dispatch-action-intro">
              <h3 className="dispatch-action-heading">{actions[action]}</h3>
              <span className="dispatch-action-branch">
                <Icon name="branches" />
                <span>{branchName}</span>
              </span>
            </div>
            <Contact
              name={order?.contact_name ?? row.contactName}
              phone={order?.contact_phone ?? row.contactPhone}
              address={order?.delivery_address ?? row.address}
            />
            {action === 'accept' && (
              <p className="dispatch-info-note">يُحجز المخزون المتاح دون ترحيل بيع أو تحصيل مبلغ.</p>
            )}
            {action === 'convert-to-sale' && (
              <p className="dispatch-info-note">
                يُرحّل البيع ويرصّد المخزون المحجوز دون تسجيل تحصيل. تصدر الفاتورة لاحقًا من نقطة البيع.
              </p>
            )}
            {action === 'assign-courier' &&
              (roster ? (
                roster.length ? (
                  <div className="dispatch-assignment">
                    <label htmlFor="dispatch-courier">المندوب</label>
                    <select id="dispatch-courier" className="ui-select" value={courier} onChange={(e) => setCourier(e.target.value)} disabled={busy}>
                      <option value="">اختر المندوب</option>
                      {roster.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.displayName}
                          {c.phone ? ' · \u2066' + c.phone + '\u2069' : ''}
                        </option>
                      ))}
                    </select>
                    {!courier && <small className="dispatch-field-hint">اختر مندوبًا لتفعيل تأكيد العملية.</small>}
                  </div>
                ) : (
                  <Notice kind="empty">لا يوجد مندوب آخر متاح في الفرع.</Notice>
                )
              ) : (
                !error && <Notice kind="loading">تحميل المندوبين…</Notice>
              ))}
            {(negative || action === 'revalidate') && (
        <label className="dispatch-field">
          <span>
            السبب <bdi dir="ltr">(3–500)</bdi> حرف
          </span>
                <textarea
                  maxLength={500}
                  value={reason}
                  disabled={busy}
                  onChange={(e) => explain(e.target.value)}
                />
              </label>
            )}
            {(action === 'deliver' || action === 'collect') && (
              <p className="dispatch-info-note">أكّد فقط بعد استلام العميل للطلب فعليًا.</p>
            )}
          </div>
        ) : order ? (
          <Details order={order} canOpenPos={canOpenPos} branchName={branchName} waitingSince={row.waitingSince} />
        ) : (
          !error && <Notice kind="loading">تحميل الطلب…</Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
    </DialogFrame>
  );
}
