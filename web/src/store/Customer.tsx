import { orderStatuses, statusLabel } from '../lib/statuses';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api } from '../dashboard';
import { isRecord } from '../lib/errors';
import { confirmAction } from '../ui/confirm';
import { Button, Icon, Notice, SelectField } from '../ui/controls';
import { clear, formatDate, login, money, problem, register, type Customer } from './model';
import { OrderStepper } from '../orders/OrderStepper';
const text = z.string();
const offer = z.object({
  offerId: text,
  title: text,
  description: text.nullable(),
  kind: text,
  priceMinor: z.int().nonnegative().nullable(),
  currencyCode: text,
  minorUnitScale: z.int().min(0).max(6).nullable(),
  discountPercent: z.int().nullable(),
  entity: z.object({ name: text, categoryName: text }),
  isFeatured: z.boolean(),
});
const order = z.object({
  id: text,
  orderNumber: text,
  branchName: text,
  submittedAt: text,
  deliveryMethod: text,
  status: text,
  approvalRequired: z.boolean().optional(),
  rejectionReason: text.nullable().optional(),
});
const line = z.object({ name: text, quantityNumerator: text, quantityDenominator: text });
const savedAddress = z.object({
  id: text,
  label: text.nullable(),
  city: text.nullable(),
  addressText: text,
  isDefault: z.union([z.boolean(), z.int()]),
});
function useLoad<T>(load: () => Promise<T>, key: string) {
  const [data, set] = useState<T>(),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    set(undefined);
    fail('');
    load().then(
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
  }, [key, attempt]);
  return {
    data,
    pending: error ? (
      <Notice kind="error">
        {error}
        <Button onClick={() => retry(attempt + 1)}>إعادة المحاولة</Button>
      </Notice>
    ) : (
      <Notice kind="loading">جارٍ التحميل…</Notice>
    ),
  };
}
export function Offers() {
  const [category, pick] = useState('');
  const { data, pending } = useLoad(
    async () => {
      const payload = await api.request('/public/offers?workspace=1');
      return z.array(offer).parse(isRecord(payload) ? payload.offers : undefined);
    },
    'offers',
  );
  if (!data) return pending;
  return (
    <>
      <h2>العروض والخدمات المنشورة</h2>
      {!data.length ? (
        <Notice kind="empty">لا توجد عروض منشورة حاليًا.</Notice>
      ) : (
        <>
          <SelectField
            label="فئة الجهة"
            value={category}
            onChange={pick}
            options={['', ...new Set(data.map((o) => o.entity.categoryName))].map((c) => ({
              value: c,
              label: c || 'كل الجهات',
            }))}
          />
          <div className="shop-cards">
            {data
              .filter((o) => !category || o.entity.categoryName === category)
              .map((o) => (
                <div key={o.offerId} className="panel">
                  <small>
                    {o.entity.name} · {o.entity.categoryName}
                  </small>
                  <h3>
                    {o.isFeatured && <Icon name="star" />}
                    {o.title}
                  </h3>
                  <p>{o.description}</p>
                  <strong>
                    {o.discountPercent
                      ? `خصم ${o.discountPercent}%`
                      : o.priceMinor !== null
                        ? o.minorUnitScale === null
                          ? 'السعر لدى الجهة'
                          : money(String(o.priceMinor), o.minorUnitScale, o.currencyCode)
                        : ''}
                  </strong>
                </div>
              ))}
          </div>
        </>
      )}
    </>
  );
}
export function Guest() {
  return (
    <div className="panel shop-guest">
      <Icon name="user" />
      <h3>سجّل الدخول بحساب العميل</h3>
      <p>للتحقق من السعر والتوفر وإرسال الطلب للصيدلية.</p>
      <a className="ui-button" href={login}>
        تسجيل الدخول
      </a>
      <a href={register}>إنشاء حساب</a>
    </div>
  );
}
function Lines({ viewer, id }: { viewer: string; id: string }) {
  const { data, pending } = useLoad(
    async () =>
      z
        .object({
          viewerId: z.literal(viewer),
          order: z.object({ id: z.literal(id), lines: z.array(line) }),
        })
        .parse(await api.request('/customer/orders/' + encodeURIComponent(id) + '?workspace=1')).order.lines,
    id,
  );
  return data ? (
    <>
      {data.map((l, i) => (
        <div className="shop-between" key={i}>
          <span>{l.name}</span>
          <bdi>
            {l.quantityNumerator}
            {l.quantityDenominator !== '1' ? '/' + l.quantityDenominator : ''}
          </bdi>
        </div>
      ))}
    </>
  ) : (
    pending
  );
}
function customerOrderStatusNote(o: { status: string; deliveryMethod: string; approvalRequired?: boolean | undefined }) {
  if (o.status === 'under_review')
    return o.approvalRequired ? 'الطلب بانتظار موافقة الصيدلية.' : 'الطلب بانتظار اعتماد الصيدلي.';
  if (o.status === 'accepted')
    return 'تم قبول الطلب من الصيدلية — جارٍ التجهيز.';
  if (o.status === 'preparing')
    return 'الطلب قيد التجهيز في الصيدلية.';
  if (o.status === 'ready')
    return o.deliveryMethod === 'pickup'
      ? 'الطلب جاهز للاستلام من الفرع.'
      : 'الطلب جاهز للتوصيل.';
  if (o.status === 'dispatched')
    return 'الطلب في الطريق إليك.';
  if (o.status === 'delivery_failed')
    return 'تعذّر التسليم، وسيُعاد الطلب للمراجعة.';
  if (o.status === 'needs_revalidation')
    return 'الطلب قيد إعادة التحقق من التوفر قبل التأكيد.';
  return null;
}
export function History({ customer }: { customer: Customer }) {
  const [open, show] = useState('');
  const { data, pending } = useLoad(
    async () =>
      z
        .object({ viewerId: z.literal(customer.viewerId), orders: z.array(order) })
        .parse(await api.request('/customer/orders?workspace=1')).orders,
    customer.viewerId,
  );
  return (
    <>
      <h2>طلباتي</h2>
      <small>أحدث 50 طلبًا من جميع الفروع</small>
      {!data ? (
        pending
      ) : !data.length ? (
        <Notice kind="empty">لا توجد طلبات سابقة.</Notice>
      ) : (
        <div className="shop-cards">
          {data.map((o) => (
            <div className="panel" key={o.id}>
              <div className="shop-between">
                <bdi>{o.orderNumber}</bdi>
                <strong>{statusLabel(orderStatuses, o.status)}</strong>
              </div>
              <p>
                {o.branchName} · {o.deliveryMethod === 'delivery' ? 'توصيل' : 'استلام'}
              </p>
              <small>{formatDate(o.submittedAt)}</small>
              {customerOrderStatusNote(o) && (
                <p role="note">{customerOrderStatusNote(o)}</p>
              )}
              {o.status === 'rejected' && o.rejectionReason && (
                <p role="note">سبب الرفض: {o.rejectionReason}</p>
              )}
              <Button className="quiet" onClick={() => show(o.id === open ? '' : o.id)}>
                {o.id === open ? 'إخفاء' : 'تفاصيل الطلب'}
              </Button>
              <a href={'/app/care#prescriptions/' + encodeURIComponent(o.id)}>إرفاق وصفة بالطلب</a>
              <a href={'/app/help#order/' + encodeURIComponent(o.id)}>تواصل مع الدعم بشأن الطلب</a>
              {o.id === open && (
                <>
                  <OrderStepper status={o.status} method={o.deliveryMethod} approvalRequired={o.approvalRequired} />
                  <h3>الأصناف</h3>
                  <Lines viewer={customer.viewerId} id={o.id} />
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
export function Profile({ customer }: { customer: Customer | null }) {
  const [error, fail] = useState('');
  const { data: addresses, pending: addressesPending } = useLoad(
    async () => {
      if (!customer) return [];
      return z.object({
        viewerId: z.literal(customer.viewerId),
        addresses: z.array(savedAddress),
      }).parse(await api.request('/customer/addresses?workspace=1')).addresses;
    },
    customer?.viewerId ?? 'guest-addresses',
  );
  async function logout() {
    try {
      await api.logout();
      clear();
      location.replace('/app/store');
    } catch (e) {
      fail(problem(e));
    }
  }
  async function requestLogout() {
    if (
      !(await confirmAction('هل تريد تسجيل الخروج من حساب العميل على هذا الجهاز؟', {
        title: 'تأكيد تسجيل الخروج',
        confirmLabel: 'تسجيل الخروج',
        cancelLabel: 'إلغاء',
        destructive: true,
      }))
    )
      return;
    await logout();
  }
  return (
    <div className="panel shop-profile">
      {customer ? <h2>{customer.displayName}</h2> : <Guest />}
      <a href="/app/care#treatment">
        <Icon name="chat" />
        طلب علاج واستشارة
      </a>
      {customer && (
        <>
          <a href="/app/care#prescriptions">
            <Icon name="prescription" />
            وصفاتي الطبية
          </a>
          <a href="/app/help">
            <Icon name="support" />
            الدعم والمحادثات
          </a>
          <section className="shop-address-book" aria-labelledby="saved-addresses-title">
            <h3 id="saved-addresses-title">عناوين التوصيل المحفوظة</h3>
            {!addresses ? addressesPending : addresses.length ? (
              <ul>
                {addresses.map((address) => (
                  <li key={address.id}>
                    <strong>{address.label || 'عنوان توصيل'}</strong>
                    {Boolean(address.isDefault) && <span className="shop-address-default">العنوان الافتراضي</span>}
                    <span>{[address.city, address.addressText].filter(Boolean).join(' · ')}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Notice kind="empty">لا توجد عناوين محفوظة بعد. يمكنك إدخال عنوان التوصيل عند إتمام طلبك.</Notice>
            )}
            <a className="shop-address-continue" href="#shop">
              اختيار المنتجات ثم تحديد عنوان التوصيل
            </a>
          </section>
          <Button className="quiet negative" icon="logout" onClick={() => void requestLogout()}>
            تسجيل الخروج
          </Button>
        </>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  );
}
