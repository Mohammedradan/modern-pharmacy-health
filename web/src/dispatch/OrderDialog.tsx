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
  dangerActions,
  formatAcceptSuccessNotice,
  message,
  methodName,
  quantity,
  readOrder,
  readRoster,
  readRoutingQueue,
  waitingInfo,
  type Action,
  type Courier,
  type Order,
  type OrderResponsibilitySummary,
  type PartnerOption,
  type Rights,
  type Row,
} from './model';
import { CourierWaybill, OrderSummary, printFilename, usePrintJob, type OrderPrintProps } from '../print';
export type Selection = { row: Row; action: Action | undefined };

function collectAmount(order: Order): { amount: string; currency: string } | null {
  let sum = 0n;
  let currency: string | undefined;
  for (const line of order.lines) {
    if (line.quotedUnitPriceMinor == null || line.enteredQuantityDenominator !== '1') return null;
    sum += BigInt(line.quotedUnitPriceMinor) * BigInt(line.enteredQuantityNumerator);
    currency = line.currencyCode;
  }
  if (!currency || !order.lines.length) return null;
  return { amount: String(sum), currency };
}

function orderPrintProps(order: Order, branchName: string, row: Row): OrderPrintProps {
  const collect = collectAmount(order);
  return {
    identity: { branchName },
    number: order.order_number,
    status: statusLabel(order.status),
    date: formatOrderMoment(order.submitted_at),
    method: methodName(order.delivery_method),
    customer: order.contact_name,
    phone: order.contact_phone,
    address: order.delivery_address ?? row.address,
    deliveryNotes: order.delivery_notes,
    courier: order.fulfillment?.courierName,
    lines: order.lines.map((line) => ({
      id: line.id,
      name: line.name,
      sku: line.sku,
      unit: line.unit,
      quantity: quantity(line.enteredQuantityNumerator, line.enteredQuantityDenominator),
      unitPrice: line.quotedUnitPriceMinor,
      currency: line.currencyCode,
    })),
    scale: order.scale,
    collect: collect?.amount,
    collectCurrency: collect?.currency,
  };
}

/** Courier assignments cannot GET /orders/:id — paper uses only queue-row fields. */
export function queueWaybillProps(row: Row, branchName: string): OrderPrintProps {
  return {
    identity: { branchName },
    number: row.orderNumber,
    status: statusLabel(row.status),
    date: formatOrderMoment(row.sortAt),
    method: methodName(row.deliveryMethod),
    customer: row.contactName,
    phone: row.contactPhone,
    address: row.address,
    deliveryNotes: row.notes,
    lines: [],
    scale: 2,
  };
}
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
function eventActionLabel(eventType: string, toStatus: string | null) {
  if (eventType === 'accepted') return 'تمت الموافقة والقبول';
  if (eventType === 'rejected') return 'تم الرفض';
  if (eventType === 'cancelled') return 'تم الإلغاء';
  if (eventType === 'delivered') return 'تم التسليم';
  if (eventType === 'sale_converted') return 'تحويل إلى بيع';
  if (eventType === 'pickup_collected') return 'استلام من الفرع';
  if (eventType === 'preparing') return 'بدء التجهيز';
  if (eventType === 'ready') return 'تأكيد الجاهزية';
  if (eventType === 'dispatched') return 'إطلاق التوصيل';
  return statusLabel(toStatus ?? eventType);
}

function formatPeopleInline(people: { displayName: string; roleLabel: string }[]) {
  return people.map((p) => `${p.displayName} (${p.roleLabel})`).join('، ');
}

function OperationalBadges({
  order: o,
  row,
  waitingSince,
  decisionKicker,
  rxPending,
}: {
  order: Order;
  row: Row;
  waitingSince?: string | null | undefined;
  decisionKicker?: string;
  rxPending?: boolean;
}) {
  const waiting = waitingInfo(
    waitingSince ?? (o.status === 'submitted' || o.status === 'under_review' ? o.submitted_at : null),
  );
  const returnBadge = o.partnerReturnBadge ?? row.partnerReturnBadge;
  const partnerRejected = returnBadge?.includes('رفض') === true;
  const wholesale = row.partnerWholesale === true;
  return (
    <div className="dispatch-resp-badges" aria-label="شارات الطلب التشغيلية">
      {decisionKicker && (
        <span className="dispatch-resp-decision-kicker">
          <Icon name={o.responsibility?.awaitingApproval ? 'clock' : 'user'} />
          <span>{decisionKicker}</span>
        </span>
      )}
      {waiting && (
        <span
          className={'dispatch-waiting-badge' + (waiting.overdue ? ' is-overdue' : '')}
          data-overdue={waiting.overdue ? 'true' : undefined}
        >
          <Icon name={waiting.overdue ? 'warning' : 'calendar'} />
          <span>{waiting.text}</span>
        </span>
      )}
      {rxPending && (
        <small className="dispatch-flag">
          <Icon name="prescription" />
          <span>وصفة بانتظار الاعتماد</span>
        </small>
      )}
      {(o.partnerRouting?.status === 'pending' || o.partnerRouting?.status === 'accepted') && (
        <small className="dispatch-flag dispatch-flag-partner">
          <Icon name="branches" />
          <span>موجَّه لشريك</span>
        </small>
      )}
      {returnBadge && (
        <small
          className={
            'dispatch-flag partner-return-badge ' + (partnerRejected ? 'is-rejected' : 'is-no-reply')
          }
        >
          <Icon name={partnerRejected ? 'warning' : 'clock'} />
          <span>{returnBadge}</span>
        </small>
      )}
      {wholesale && (
        <small className="dispatch-flag dispatch-flag-wholesale" data-testid="partner-wholesale-badge">
          <Icon name="store" />
          <span>جملة شريك</span>
        </small>
      )}
    </div>
  );
}

function ResponsibilityCard({
  order: o,
  row,
  waitingSince,
}: {
  order: Order;
  row: Row;
  waitingSince?: string | null | undefined;
}) {
  const resp = o.responsibility;
  if (!resp) return null;
  const next = resp.next;
  const isClosed = next.stepCode === 'completed' || next.stepCode === 'closed';
  const stateTone = isClosed
    ? next.stepCode === 'completed'
      ? 'is-complete'
      : 'is-closed'
    : resp.awaitingApproval
      ? 'is-awaiting'
      : 'is-accepted';
  const stateBadgeText = isClosed
    ? next.stepCode === 'completed'
      ? 'مكتمل'
      : 'مغلق'
    : resp.awaitingApproval
      ? next.requiresApproval
        ? 'بانتظار الموافقة'
        : 'بانتظار المتابعة'
      : 'تمت الموافقة والقبول';
  const nextHeading = isClosed
    ? 'حالة الطلب'
    : next.requiresApproval
      ? resp.accepted
        ? 'المسؤول التالي للموافقة / الاعتماد'
        : 'المسؤول الحالي للموافقة / الاعتماد'
      : resp.accepted
        ? 'المسؤول التالي عن الطلب'
        : 'المسؤول الحالي عن الطلب';

  return (
    <section
      className={'dispatch-resp ' + stateTone}
      aria-label="مسؤولية الطلب والموافقة"
      data-testid="order-responsibility"
    >
      <div className="dispatch-resp-head">
        <div className="dispatch-resp-title-wrap">
          <span className="dispatch-resp-icon" aria-hidden="true">
            <Icon name={resp.awaitingApproval ? 'clock' : isClosed ? 'check' : 'user'} />
          </span>
          <h3 className="dispatch-section-title">المسؤولية والخطوة التالية</h3>
        </div>
        <span className="dispatch-resp-state-pill">{stateBadgeText}</span>
      </div>

      <OperationalBadges
        order={o}
        row={row}
        waitingSince={waitingSince}
        rxPending={resp.rxPending}
        decisionKicker={isClosed ? 'اكتمل مسار القرار' : 'من يملك القرار الآن؟'}
      />

      {resp.rxPending && (
        <p className="dispatch-resp-alert">
          <Icon name="prescription" />
          <span>توجد وصفة طبية بانتظار اعتماد الصيدلي.</span>
        </p>
      )}

      {(resp.prescriptionApprovedBy || resp.decisionBy || resp.completedBy) && (
        <dl className="dispatch-resp-facts">
          {resp.prescriptionApprovedBy && (
            <>
              <dt>اعتماد الوصفة</dt>
              <dd>
                <strong>
                  {resp.prescriptionApprovedBy.displayName} ({resp.prescriptionApprovedBy.roleLabel})
                </strong>
                <time dateTime={resp.prescriptionApprovedBy.occurredAt}>
                  <bdi dir="ltr">{formatOrderMoment(resp.prescriptionApprovedBy.occurredAt)}</bdi>
                </time>
                {resp.prescriptionApprovedBy.note && (
                  <span className="dispatch-resp-actor-note">
                    ملاحظة الاعتماد: {resp.prescriptionApprovedBy.note}
                  </span>
                )}
              </dd>
            </>
          )}
          {resp.decisionBy && (
            <>
              <dt>
                {o.status === 'rejected'
                  ? 'تم الرفض بواسطة'
                  : o.status === 'cancelled'
                    ? 'تم الإلغاء بواسطة'
                    : 'تمت الموافقة والقبول بواسطة'}
              </dt>
              <dd>
                <strong>
                  {resp.decisionBy.displayName} ({resp.decisionBy.roleLabel})
                </strong>
                <time dateTime={resp.decisionBy.occurredAt}>
                  <bdi dir="ltr">{formatOrderMoment(resp.decisionBy.occurredAt)}</bdi>
                </time>
                {resp.decisionBy.note && (
                  <span className="dispatch-resp-actor-note" data-testid="acceptance-note">
                    {o.status === 'rejected'
                      ? 'سبب الرفض'
                      : o.status === 'cancelled'
                        ? 'سبب الإلغاء'
                        : 'ملاحظة القبول'}
                    : {resp.decisionBy.note}
                  </span>
                )}
              </dd>
            </>
          )}
          {resp.completedBy && (
            <>
              <dt>تم الإكمال بواسطة</dt>
              <dd>
                <strong>
                  {resp.completedBy.displayName} ({resp.completedBy.roleLabel})
                </strong>
                <time dateTime={resp.completedBy.occurredAt}>
                  <bdi dir="ltr">{formatOrderMoment(resp.completedBy.occurredAt)}</bdi>
                </time>
              </dd>
            </>
          )}
        </dl>
      )}

      <div className="dispatch-resp-next">
        <div className="dispatch-resp-next-head">
          <span className="dispatch-resp-kicker">{nextHeading}</span>
          <strong className="dispatch-resp-action">{next.actionLabel}</strong>
        </div>
        {!isClosed && (
          <div className="dispatch-resp-role-line">
            <span className="dispatch-meta-label">الصلاحية / الدور</span>
            <span className="dispatch-resp-role">{next.roleLabel}</span>
          </div>
        )}
        {!isClosed && next.people.length > 0 && (
          <div className="dispatch-resp-people" aria-label="الموظفون المسؤولون في الفرع">
            {next.people.map((person) => (
              <span key={person.userId} className="dispatch-resp-person-chip">
                <Icon name="user" />
                <strong>{person.displayName}</strong>
                <span className="dispatch-resp-person-role">{person.roleLabel}</span>
              </span>
            ))}
          </div>
        )}
        {!isClosed && next.permissionCode && next.people.length === 0 && (
          <p className="dispatch-resp-empty-staff">
            لا يوجد موظف نشط بهذه الصلاحية في الفرع حاليًا.
          </p>
        )}
        {next.followUp && (
          <div className="dispatch-resp-followup">
            <span className="dispatch-meta-label">ثم بعد ذلك</span>
            <span>
              {next.followUp.actionLabel}
              {next.followUp.people.length > 0
                ? ' — ' + formatPeopleInline(next.followUp.people)
                : ' — ' + next.followUp.roleLabel}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function OrderNoteCard({ order: o }: { order: Order }) {
  const resp = o.responsibility;
  const decisionNote = resp?.decisionBy?.note;
  const decisionNoteLabel =
    o.status === 'rejected'
      ? 'سبب الرفض'
      : o.status === 'cancelled'
        ? 'سبب الإلغاء'
        : 'ملاحظة القبول';
  const rxNote = resp?.prescriptionApprovedBy?.note;
  const hasAny = Boolean(resp?.noteSummary || decisionNote || rxNote || o.delivery_notes);
  if (!hasAny) return null;
  return (
    <section className="dispatch-order-note" aria-label="ملاحظة الطلب" data-testid="order-note">
      <div className="dispatch-section-head">
        <h3 className="dispatch-section-title">ملاحظة الطلب</h3>
      </div>
      <div className="dispatch-order-note-body">
        {resp?.noteSummary && (
          <p className="dispatch-order-note-flow" data-testid="order-note-summary">
            {resp.noteSummary}
          </p>
        )}
        {decisionNote && (
          <p className="dispatch-order-note-extra">
            <strong>
              {decisionNoteLabel} ({resp?.decisionBy?.displayName}):
            </strong>{' '}
            {decisionNote}
          </p>
        )}
        {rxNote && (
          <p className="dispatch-order-note-extra">
            <strong>ملاحظة اعتماد الوصفة ({resp?.prescriptionApprovedBy?.displayName}):</strong> {rxNote}
          </p>
        )}
        {o.delivery_notes && (
          <p className="dispatch-order-note-customer">
            <strong>ملاحظة العميل:</strong> {o.delivery_notes}
          </p>
        )}
      </div>
    </section>
  );
}

function Details({
  order: o,
  row,
  canOpenPos,
  branchName,
  waitingSince,
}: {
  order: Order;
  row: Row;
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
      <ResponsibilityCard order={o} row={row} waitingSince={waitingSince} />
      {!o.responsibility && <OperationalBadges order={o} row={row} waitingSince={waitingSince} />}
      <div className="dispatch-summary">
        <div className="dispatch-summary-top">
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
      <OrderNoteCard order={o} />
      {(o.partnerReturnBadge || row.partnerReturnBadge || o.partnerRouting || row.partnerWholesale) && (
        <section className="dispatch-partner-card" aria-label="حالة الشريك والتوجيه">
          <div className="dispatch-section-head">
            <h3 className="dispatch-section-title">حالة الشريك والتوجيه</h3>
            <Icon name="branches" />
          </div>
          {(o.partnerReturnBadge ?? row.partnerReturnBadge) && (
            <p
              className={
                'notice partner-return-badge ' +
                ((o.partnerReturnBadge ?? row.partnerReturnBadge)?.includes('رفض')
                  ? 'is-rejected'
                  : 'is-no-reply')
              }
            >
              {o.partnerReturnBadge ?? row.partnerReturnBadge}
            </p>
          )}
          {o.partnerRouting?.status === 'pending' && (
            <p className="notice partner-routing-status" data-testid="partner-routing-pending">
              موجَّه إلى صيدلي شريك — بانتظار الرد، تنتهي المهلة في{' '}
              <bdi dir="ltr">{formatOrderMoment(o.partnerRouting.expiresAt)}</bdi> ويعود الطلب للطابور
              الداخلي.
            </p>
          )}
          {o.partnerRouting?.status === 'accepted' && (
            <p className="notice partner-routing-status" data-testid="partner-routing-accepted">
              قَبِل الصيدلي الشريك الطلب الوارد؛ يستمر المسار الداخلي مع الإدارة كما هو.
            </p>
          )}
          {row.partnerWholesale && (
            <p className="notice dispatch-partner-wholesale-note">
              <Icon name="store" />
              <span>جملة شريك: طُلب عبر كتالوج الصيدلية الشريكة.</span>
            </p>
          )}
        </section>
      )}
      <Contact
        name={o.contact_name}
        phone={o.contact_phone}
        address={o.delivery_address}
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
      <section className="dispatch-log dispatch-timeline" aria-label="سجل الطلب">
        <div className="dispatch-section-head dispatch-timeline-head">
          <span className="dispatch-log-title">
            <Icon name="audit" />
            <h3 className="dispatch-section-title">سجل الطلب</h3>
          </span>
          <span className="dispatch-count-badge">{o.events.length}</span>
        </div>
        {o.events.length ? (
          <ol className="dispatch-timeline-list">
            {o.events.map((e, i) => (
              <li key={i} className="dispatch-timeline-item">
                <span className="dispatch-timeline-marker" aria-hidden="true">
                  {i === o.events.length - 1 ? <Icon name="check" /> : <Icon name="audit" />}
                </span>
                <div className="dispatch-timeline-body">
                  <div className="dispatch-log-line">
                    <strong>{eventActionLabel(e.eventType, e.toStatus)}</strong>
                    <time dateTime={e.occurredAt}>
                      <bdi dir="ltr">{formatOrderMoment(e.occurredAt)}</bdi>
                    </time>
                  </div>
                  {e.actorName && (
                    <small className="dispatch-log-actor">
                      بواسطة: {e.actorName}
                      {e.actorRoleLabel ? ` (${e.actorRoleLabel})` : ''}
                    </small>
                  )}
                  {e.reason && (
                    <small className="dispatch-log-reason">
                      {e.reason === 'reservation_expired' ? 'انتهى الحجز' : e.reason}
                    </small>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="dispatch-empty-lines">لا توجد أحداث مسجّلة لهذا الطلب بعد.</p>
        )}
      </section>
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
  const orderPrint = usePrintJob();
  const waybillPrint = usePrintJob();
  const [action, choose] = useState<Action | undefined>(outcome),
    [order, show] = useState<Order>(),
    [roster, list] = useState<Courier[]>(),
    [courier, setCourier] = useState(''),
    [partners, listPartners] = useState<PartnerOption[]>(),
    [partner, setPartner] = useState(''),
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
    if (action === 'route-partner')
      readRoutingQueue()
        .then((data) => {
          if (current) listPartners(data);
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
    setPartner('');
    listPartners(undefined);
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
      const response = (await write(
        command(action, row, order, reason, action === 'route-partner' ? partner : courier),
      )) as {
        result?: { saleNumber?: string; responsibility?: OrderResponsibilitySummary | null };
      };
      const saleNumber =
        action === 'convert-to-sale' ? response?.result?.saleNumber : undefined;
      const text =
        action === 'accept'
          ? formatAcceptSuccessNotice(row.orderNumber, response?.result?.responsibility)
          : `تم تنفيذ «${actions[action]}» للطلب ${row.orderNumber}${saleNumber ? ` — البيع ${saleNumber}` : ''}`;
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
  const operationalActions = viewActions.filter((a) => !dangerActions.includes(a));
  const sensitiveActions = viewActions.filter((a) => dangerActions.includes(a));
  const isDelivery = (order?.delivery_method ?? row.deliveryMethod) === 'delivery';
  const waybillReady = isDelivery && Boolean(order || action);
  const canPrint = Boolean((order && !action) || waybillReady);
  const footer = action || viewActions.length > 0 || canPrint ? (
    <>
      {sensitiveActions.length > 0 && (
        <div
          className="dispatch-danger-zone dispatch-footer-danger"
          role="group"
          aria-label="منطقة الإجراءات الحساسة"
          data-testid="danger-zone"
        >
          <span className="dispatch-danger-zone-label">منطقة إجراءات حساسة</span>
          <div className="dispatch-danger-actions">
            {sensitiveActions.map((a) => (
              <Button
                key={a}
                className="negative"
                onClick={() => {
                  reset();
                  choose(a);
                }}
              >
                {actions[a]}
              </Button>
            ))}
          </div>
        </div>
      )}
      <DialogActions className="dispatch-actions">
        {action ? (
          <>
            <Button
              disabled={
                busy ||
                (action === 'assign-courier' && !courier) ||
                (action === 'route-partner' && !partner)
              }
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
          operationalActions.map((a, index) => (
            <Button
              key={a}
              className={index === 0 ? '' : 'quiet'}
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
        {!action && order ? (
          <Button
            className="quiet"
            icon="print"
            onClick={() => orderPrint.print(printFilename('طلب', order.order_number, branchName))}
          >
            طباعة ملخص الطلب
          </Button>
        ) : null}
        {waybillReady ? (
          <Button
            className="quiet"
            icon="print"
            onClick={() =>
              waybillPrint.print(
                printFilename('بوليصة', order?.order_number ?? row.orderNumber, branchName),
              )
            }
          >
            طباعة بوليصة التسليم
          </Button>
        ) : null}
      </DialogActions>
    </>
  ) : undefined;
  return (
    <DialogFrame
      className="dispatch-dialog"
      bodyClassName="dispatch-body"
      icon="orders"
      title={
        <span className="dispatch-dialog-title">
          <span className="dispatch-dialog-title-row">
            <span>
              طلب <bdi className="dispatch-ltr-id" dir="ltr">{row.orderNumber}</bdi>
            </span>
            <span className={'status status-badge ' + (order?.status ?? row.status)}>
              {statusLabel(order?.status ?? row.status)}
            </span>
          </span>
          <small className="dispatch-dialog-title-meta">
            <span className="dispatch-method-tag">
              <Icon
                name={(order?.delivery_method ?? row.deliveryMethod) === 'delivery' ? 'courier' : 'building'}
              />
              {methodName(order?.delivery_method ?? row.deliveryMethod)}
            </span>
            <time dateTime={order?.submitted_at ?? row.sortAt}>
              <bdi dir="ltr">{formatOrderMoment(order?.submitted_at ?? row.sortAt)}</bdi>
            </time>
          </small>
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
              <>
                <p className="dispatch-info-note">يُحجز المخزون المتاح دون ترحيل بيع أو تحصيل مبلغ.</p>
                {(() => {
                  const afterAccept = (order?.responsibility ?? row.responsibility)?.afterAccept;
                  if (!afterAccept) return null;
                  return (
                    <div className="dispatch-after-accept-preview" data-testid="accept-next-preview">
                      <span className="dispatch-resp-kicker">المسؤول التالي بعد القبول</span>
                      <strong className="dispatch-resp-action">{afterAccept.actionLabel}</strong>
                      <div className="dispatch-resp-people">
                        {afterAccept.people.length > 0 ? (
                          afterAccept.people.map((person) => (
                            <span key={person.userId} className="dispatch-resp-person-chip">
                              <Icon name="user" />
                              <strong>{person.displayName}</strong>
                              <span className="dispatch-resp-person-role">{person.roleLabel}</span>
                            </span>
                          ))
                        ) : (
                          <span className="dispatch-resp-role">{afterAccept.roleLabel}</span>
                        )}
                      </div>
                    </div>
                  );
                })()}
                <label className="dispatch-field">
                  <span>ملاحظة القبول (اختياري)</span>
                  <textarea
                    aria-label="ملاحظة القبول (اختياري)"
                    maxLength={500}
                    rows={2}
                    placeholder="أضف ملاحظة اختيارية تظهر في ملاحظة الطلب عند القبول…"
                    value={reason}
                    disabled={busy}
                    onChange={(e) => {
                      explain(e.target.value);
                      if (e.target.value.trim()) guard.mark();
                    }}
                  />
                </label>
              </>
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
            {action === 'route-partner' &&
              (partners ? (
                partners.length ? (
                  <div className="dispatch-assignment">
                    <label htmlFor="dispatch-partner">الصيدلية الشريكة</label>
                    <select
                      id="dispatch-partner"
                      className="ui-select"
                      value={partner}
                      onChange={(e) => setPartner(e.target.value)}
                      disabled={busy}
                    >
                      <option value="">اختر الصيدلية الشريكة</option>
                      {partners.map((p) => (
                        <option key={p.profileId} value={p.profileId}>
                          {p.businessName}
                          {p.areaText ? ' · ' + p.areaText : ''}
                        </option>
                      ))}
                    </select>
                    {!partner && (
                      <small className="dispatch-field-hint">اختر صيدلية شريكة لتفعيل تأكيد العملية.</small>
                    )}
                  </div>
                ) : (
                  <Notice kind="empty">لا توجد صيدليات شريكة معتمدة للتحويل حاليًا.</Notice>
                )
              ) : (
                !error && <Notice kind="loading">تحميل الشركاء…</Notice>
              ))}
            {action === 'route-partner' && (
              <p className="dispatch-info-note">
                تُرسل أسماء الأصناف والكميات فقط دون بيانات العميل أو الوصفة، ومهلة الرد من خطة
                الطلبات. يستمر الطلب في الطابور الداخلي حتى رد الشريك أو انتهاء المهلة.
              </p>
            )}
            {negative && (
              <div
                className="dispatch-danger-zone"
                role="group"
                aria-label="منطقة الإجراءات الحساسة"
                data-testid="danger-zone"
              >
                <span className="dispatch-danger-zone-label">منطقة إجراءات حساسة — يلزم سبب للرفض أو التعذّر</span>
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
              </div>
            )}
            {action === 'revalidate' && (
              <div className="dispatch-recovery-card" role="group" aria-label="إعادة التحقق">
                <span className="dispatch-recovery-label">إجراء استرداد تشغيلي — يعيد الطلب للمراجعة</span>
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
              </div>
            )}
            {(action === 'deliver' || action === 'collect') && (
              <p className="dispatch-info-note">أكّد فقط بعد استلام العميل للطلب فعليًا.</p>
            )}
          </div>
        ) : order ? (
          <Details order={order} row={row} canOpenPos={canOpenPos} branchName={branchName} waitingSince={row.waitingSince} />
        ) : (
          !error && <Notice kind="loading">تحميل الطلب…</Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        {order && !action ? (
          <OrderSummary ref={orderPrint.ref} {...orderPrintProps(order, branchName, row)} />
        ) : null}
        {waybillReady ? (
          <CourierWaybill
            ref={waybillPrint.ref}
            {...(order ? orderPrintProps(order, branchName, row) : queueWaybillProps(row, branchName))}
          />
        ) : null}
    </DialogFrame>
  );
}
