import { useEffect, useState } from 'react';
import { z } from 'zod';
import { api } from '../dashboard';
import { Button, Icon, Notice, SelectField } from '../ui/controls';
import { DialogActions, DialogCancel, DialogFrame } from '../ui/dialog';
import { Guest } from './Customer';
import { picture } from './Catalog';
import {
  blocked,
  lines,
  money,
  orderBody,
  price,
  problem,
  step,
  total,
  type Branch,
  type Item,
  type Quote,
  type Shop,
  type checkout,
} from './model';
const address = z.object({
  id: z.string(),
  label: z.string(),
  city: z.string().nullable(),
  addressText: z.string(),
});
type Props = {
  branch: Branch;
  shop: Shop;
  items: Item[];
  update: (v: Item[]) => void;
  submit: ReturnType<typeof checkout>;
  complete: (number: string, rx: boolean) => void;
};
export function Cart({ branch: b, shop, items, update, submit, complete }: Props) {
  const c = shop.customer;
  const [attempt, retry] = useState(0),
    [result, set] = useState<{ items: Item[]; attempt: number; q?: Quote; error?: string }>();
  const [delivery, method] = useState(!b.allowPickup),
    [addresses, list] = useState<z.infer<typeof address>[]>([]),
    [addressError, warn] = useState(''),
    [addressParts, edit] = useState(['', '', '']),
    [saved, select] = useState(''),
    [notes, note] = useState('');
  const [review, show] = useState<ReturnType<typeof orderBody>>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [lastRemoved, setLastRemoved] = useState<{ item: Item; index: number } | null>(null);
  useEffect(() => {
    if (!c || !items.length) return;
    let live = true;
    const timer = setTimeout(() => {
      try {
        lines(items);
      } catch {
        set({ items, attempt, error: 'أدخل كمية موجبة تناسب وحدة البيع، بحد أقصى ست منازل عشرية.' });
        return;
      }
      price(b, items, c.viewerId).then(
        (q) => {
          if (live) set({ items, attempt, q });
        },
        (e) => {
          if (live) set({ items, attempt, error: problem(e) });
        },
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [items, c, b, attempt]);
  useEffect(() => {
    if (!c || !delivery) return;
    let live = true;
    api
      .request('/customer/addresses?workspace=1')
      .then((raw: unknown) => {
        if (live)
          list(
            z.object({ viewerId: z.literal(c.viewerId), addresses: z.array(address) }).parse(raw)
              .addresses,
          );
      })
      .catch(() => {
        if (live) warn('تعذّر تحميل عناوينك. أدخل العنوان يدويًا.');
      });
    return () => {
      live = false;
    };
  }, [c, delivery]);
  const current = result?.items === items && result.attempt === attempt ? result : null;
  const q = current?.q,
    rx = q ? q.lines.some((l) => l.requiresPrescription) : items.some((i) => i.requiresPrescription);
  const fmt = (v: string) => money(v, b.minorUnitScale, b.currencyCode);
  const reason = !c?.canOrder
    ? 'حسابك غير مفعّل لإرسال الطلبات.'
    : shop.settings.maintenanceMode || !shop.settings.ordersEnabled
      ? 'استقبال الطلبات متوقف مؤقتًا.'
      : !b.allowPickup && !b.allowDelivery
        ? 'لا توجد طريقة استلام متاحة.'
        : q
          ? blocked(q)
          : '';
  function change(i: number, quantity: string) {
    setLastRemoved(null);
    update(items.map((item, n) => (n === i ? { ...item, quantity } : item)));
  }
  function adjust(i: number, n: number) {
    try {
      const item = items[i];
      if (!item) throw Error();
      change(i, step(item.quantity, n));
    } catch {
      change(i, '1');
    }
  }
  function removeItem(index: number) {
    const removed = items[index];
    if (!removed) return;
    setLastRemoved({ item: removed, index });
    update(items.filter((_, n) => n !== index));
  }
  function undoRemove() {
    if (!lastRemoved) return;
    const next = [...items];
    const target = Math.min(lastRemoved.index, next.length);
    next.splice(target, 0, lastRemoved.item);
    setLastRemoved(null);
    update(next);
  }
  async function send() {
    if (!review || busy) return;
    wait(true);
    fail('');
    try {
      const number = await submit(review);
      setLastRemoved(null);
      complete(number, rx);
    } catch (e) {
      fail(problem(e) + ' راجع طلباتك قبل بدء طلب جديد.');
      wait(false);
    }
  }
  if (!items.length)
    return (
      <>
        {lastRemoved && (
          <div className="shop-undo" role="status" aria-live="polite">
            <span>تمت إزالة «{lastRemoved.item.productName}» من السلة.</span>
            <Button className="quiet shop-undo-btn" icon="refresh" onClick={undoRemove}>
              تراجع
            </Button>
          </div>
        )}
        <div className="panel shop-guest">
          <Icon name="cart" />
          <h2>سلتك فارغة</h2>
          <a className="ui-button" href="#shop">
            تسوّق المنتجات
          </a>
        </div>
      </>
    );
  return (
    <>
      <div className="shop-between">
        <h2>سلة الطلب ({items.length})</h2>
        <a href="#shop">متابعة التسوق</a>
      </div>
      {lastRemoved && (
        <div className="shop-undo" role="status" aria-live="polite">
          <span>تمت إزالة «{lastRemoved.item.productName}» من السلة.</span>
          <Button className="quiet shop-undo-btn" icon="refresh" onClick={undoRemove}>
            تراجع
          </Button>
        </div>
      )}
      <div className="shop-cart">
        <div>
          <div className="panel">
            {items.map((item, i) => {
              const l = q?.lines[i];
              return (
                <div className="shop-row" key={item.unit.productUnitId}>
                  <img src={picture(item.productName, item.category)} alt="" />
                  <div>
                    <h3>{l?.productName ?? item.productName}</h3>
                    <small>
                      {l?.unitName ?? item.unit.name} ·{' '}
                      {fmt(l?.unitPriceMinor ?? item.unit.price.amountMinor)}
                    </small>
                    {l && !l.available && <small className="shop-warning">الكمية غير متوفرة</small>}
                    <div className="shop-step">
                      <button onClick={() => adjust(i, 1)} aria-label="زيادة">
                        +
                      </button>
                      <input
                        aria-label={'كمية ' + item.productName}
                        inputMode="decimal"
                        maxLength={26}
                        value={item.quantity}
                        onChange={(e) => change(i, e.target.value)}
                      />
                      <button onClick={() => adjust(i, -1)} aria-label="إنقاص">
                        −
                      </button>
                    </div>
                  </div>
                  <div>
                    <Button
                      icon="close"
                      className="quiet"
                      aria-label={'حذف ' + item.productName}
                      onClick={() => removeItem(i)}
                    />
                    {l && <strong>{fmt(l.lineTotalMinor)}</strong>}
                  </div>
                </div>
              );
            })}
          </div>
          {rx && (
            <p className="shop-warning">
              يتطلب أحد الأصناف وصفة طبية. بعد الإرسال، ارفع الوصفة واربطها برقم الطلب في «وصفاتي الطبية»
              ليُراجعها الصيدلي قبل القبول.
            </p>
          )}
        </div>
        {!c ? (
          <Guest />
        ) : (
          <form
            className="panel shop-checkout"
            onSubmit={(e) => {
              e.preventDefault();
              if (!q || reason) return;
              try {
                show(orderBody(b, c, q, delivery, addressParts, notes));
                fail('');
              } catch {
                fail('تحقق من اكتمال العنوان وطوله.');
              }
            }}
          >
            <h3>طريقة الاستلام</h3>
            <div className="shop-method">
              {b.allowPickup && (
                <button type="button" aria-pressed={!delivery} onClick={() => method(false)}>
                  <Icon name="store" />
                  من الفرع
                </button>
              )}
              {b.allowDelivery && (
                <button type="button" aria-pressed={delivery} onClick={() => method(true)}>
                  <Icon name="courier" />
                  توصيل
                </button>
              )}
            </div>
            {delivery && (
              <>
                {addressError && <small>{addressError}</small>}
                {addresses.length > 0 && (
                  <SelectField
                    label="عنوان محفوظ"
                    value={saved}
                    options={[
                      { value: '', label: 'عنوان جديد' },
                      ...addresses.map((a) => ({ value: a.id, label: a.label })),
                    ]}
                    onChange={(v) => {
                      select(v);
                      const a = addresses.find((a) => a.id === v);
                      edit([a?.city ?? '', '', a?.addressText ?? '']);
                    }}
                  />
                )}
                {['المنطقة', 'الحي', 'العنوان بالتفصيل'].map((label, i) => (
                  <label key={label}>
                    {label}
                    <input
                      required
                      maxLength={i === 2 ? 750 : 120}
                      value={addressParts[i]}
                      onChange={(e) => edit(addressParts.map((a, n) => (i === n ? e.target.value : a)))}
                    />
                  </label>
                ))}
              </>
            )}
            <label>
              ملاحظات (اختياري)
              <input value={notes} maxLength={500} onChange={(e) => note(e.target.value)} />
            </label>
            {!current ? (
              <Notice kind="loading">التحقق من الأسعار والتوفر…</Notice>
            ) : current.error ? (
              <Notice kind="error">
                {current.error}
                <Button onClick={() => retry(attempt + 1)}>تحديث</Button>
              </Notice>
            ) : (
              q && (
                <>
                  <div className="shop-between">
                    المنتجات<bdi>{fmt(q.totalMinor)}</bdi>
                  </div>
                  <div className="shop-between">
                    الضريبة<bdi>{fmt(q.taxMinor)}</bdi>
                  </div>
                  {delivery && (
                    <div className="shop-between">
                      رسوم التوصيل<bdi>{fmt(q.deliveryFeeMinor)}</bdi>
                    </div>
                  )}
                  <div className="shop-between shop-total">
                    الإجمالي التقديري<strong>{fmt(total(q, delivery))}</strong>
                  </div>
                </>
              )
            )}
            {reason && <Notice kind="error">{reason}</Notice>}
            {!review && error && <Notice kind="error">{error}</Notice>}
            <Button disabled={!q || !!reason} type="submit">
              مراجعة الطلب
            </Button>
          </form>
        )}
      </div>
      {review && q && (
        <DialogFrame
          className="shop-detail"
          title="تأكيد الطلب"
          busy={busy}
          onClose={() => {
            show(undefined);
            fail('');
            retry((n) => n + 1);
          }}
        >
            <p>
              {c?.displayName} · {b.name}
            </p>
            <p>{review.deliveryAddress || 'استلام من الفرع'}</p>
            <p>{review.deliveryNotes}</p>
            {q.lines.map((l, i) => (
              <div className="shop-between" key={l.productUnitId}>
                <span>
                  {l.productName} · {items[i]?.quantity ?? ''} {l.unitName}
                </span>
                <bdi>{fmt(l.lineTotalMinor)}</bdi>
              </div>
            ))}
            <p>
              الضريبة: {fmt(q.taxMinor)} · التوصيل: {fmt(review.expectedReview.deliveryFeeMinor)}
            </p>
            <strong>الإجمالي التقديري: {fmt(total(q, delivery))}</strong>
            <p>يُرسل الطلب للمراجعة فقط، دون دفع أو حجز للمخزون.</p>
            {rx && <p className="shop-warning">يلزم إرفاق الوصفة بعد إرسال الطلب.</p>}
            {error && <Notice kind="error">{error}</Notice>}
            <DialogActions>
              <Button disabled={busy} onClick={send}>
                إرسال الطلب للصيدلية
              </Button>
              <DialogCancel disabled={busy}>العودة للسلة</DialogCancel>
            </DialogActions>
        </DialogFrame>
      )}
    </>
  );
}
