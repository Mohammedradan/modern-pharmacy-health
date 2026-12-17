import { useEffect, useState, useRef } from 'react';
import { Button, Icon, Notice, SelectField } from '../ui/controls';
import { catalog, money, problem, type Branch, type Product, type Unit, type Item } from './model';
// Illustrative, unbranded category images, not a source for identifying medication.
export function picture(name: string, category = '') {
  if (/حرارة رقمي/.test(name)) return '/product-3.jpg';
  if (/كريم|شمس/.test(name)) return '/product-4.jpg';
  if (/شامبو/.test(name)) return '/product-6.jpg';
  if (/مكمل|فيتامين|شراب|أوميغا/.test(name + category)) return '/product-2.jpg';
  if (/مستلزمات|أمومة/.test(category)) return '/basket.svg';
  return /مضاد|مزمنة/.test(category) ? '/product-5.jpg' : '/product-1.jpg';
}
type Props = { branch: Branch; items: Item[]; add: (p: Product, u: Unit) => void; search: string };
function Card({ p, branch, add, items }: Omit<Props, 'search'> & { p: Product }) {
  const [choice, set] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const picked =
    p.units.find((v) => v.productUnitId === choice) ?? p.units.find((v) => v.isAvailable) ?? p.units[0];
  if (!picked) return null;
  const u = picked;
  const inCart = items.find((i) => i.unit.productUnitId === u.productUnitId);
  const src = picture(p.name, p.categoryName ?? '');
  const badge = p.requiresPrescription ? <span className="shop-rx">يتطلب وصفة</span> : null;
  const options =
    p.units.length > 1 ? (
      <SelectField
        label={'وحدة ' + p.name}
        value={u.productUnitId}
        onChange={set}
        options={p.units.map((v) => ({ label: v.name, value: v.productUnitId }))}
      />
    ) : (
      <small>{u.name}</small>
    );
  const price = (
    <bdi className="shop-price">
      {money(u.price.amountMinor, branch.minorUnitScale, branch.currencyCode)}
    </bdi>
  );
  const buy = (detail: boolean) => (
    <Button
      disabled={!u.isAvailable}
      icon={inCart ? 'check' : 'plus'}
      aria-label={'إضافة ' + p.name}
      onClick={() => {
        add(p, u);
        dialog.current?.close();
      }}
    >
      {!u.isAvailable
        ? 'غير متوفر'
        : detail
          ? 'إضافة إلى السلة'
          : inCart
            ? 'بالسلة · ' + inCart.quantity
            : 'إضافة'}
    </Button>
  );
  return (
    <article className="shop-product">
      <button
        className="shop-info"
        onClick={() => dialog.current?.showModal()}
        aria-label={'تفاصيل ' + p.name}
      >
        <div className="shop-photo">
          <img src={src} loading="lazy" alt="" />
          {badge}
        </div>
        <span>{p.name}</span>
      </button>
      <small dir="auto">{p.genericName || p.categoryName}</small>
      <div className="shop-between">
        {price}
        {options}
      </div>
      {buy(false)}
      <dialog className="ui-dialog shop-detail" ref={dialog} aria-label={p.name}>
        <div className="shop-between">
          <h2>{p.name}</h2>
          <Button
            className="quiet"
            icon="close"
            aria-label="إغلاق"
            onClick={() => dialog.current?.close()}
          />
        </div>
        <img src={src} alt="" />
        <small>صورة توضيحية · {p.categoryName}</small>
        <p dir="auto">{p.genericName}</p>
        {p.requiresPrescription && (
          <p className="shop-warning">
            يتطلب وصفة طبية معتمدة من الصيدلي قبل قبول الطلب. بعد الإرسال، ارفع الوصفة واربطها برقم
            الطلب.
          </p>
        )}
        <div className="shop-between">
          {options}
          {price}
        </div>
        <p>{u.isAvailable ? 'متوفر حاليًا · تؤكَّد الكمية عند مراجعة السلة' : 'غير متوفر حاليًا'}</p>
        {buy(true)}
      </dialog>
    </article>
  );
}
export function Catalog(props: Props) {
  const { branch, search } = props;
  const [category, pick] = useState(''),
    [cursor, next] = useState(''),
    [revision, reload] = useState(0),
    [result, set] = useState<Awaited<ReturnType<typeof catalog>>>(),
    [error, fail] = useState(''),
    [loading, wait] = useState(true);
  useEffect(() => {
    next('');
  }, [search]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    wait(true);
    fail('');
    const timer = setTimeout(
      () => {
        catalog(branch, search.trim(), category, cursor, signal)
          .then(
            (data) => {
              if (!signal.aborted)
                set((prev) =>
                  cursor && prev ? { ...data, products: [...prev.products, ...data.products] } : data,
                );
            },
            (e) => {
              if (!signal.aborted) fail(problem(e));
            },
          )
          .finally(() => {
            if (!signal.aborted) wait(false);
          });
      },
      search ? 260 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [branch, search, category, cursor, revision]);
  return (
    <>
      {!search && !category && (
        <div className="shop-hero">
          <div>
            <h1>صحتك أقرب إليك</h1>
            <p>تسوّق احتياجاتك من الصيدلية الحديثة</p>
            <a href="/app/care#treatment">
              <Icon name="chat" />
              طلب علاج واستشارة
            </a>
          </div>
        </div>
      )}
      <div className="shop-between" id="products">
        <h2>{search ? 'نتائج البحث' : 'منتجات الصيدلية'}</h2>
        <small>الصور توضيحية</small>
      </div>
      <div className="shop-cats" role="group" aria-label="التصنيفات">
        {[{ id: '', name: 'الكل' }, ...(result?.categories ?? [])].map((c) => (
          <button
            key={c.id}
            aria-pressed={category === c.id}
            onClick={() => {
              pick(c.id);
              next('');
            }}
          >
            {c.name}
          </button>
        ))}
      </div>
      {((!loading && !error) || cursor) && (
        <div className="shop-grid">
          {result?.products.map((p) => (
            <Card key={p.id} {...props} p={p} />
          ))}
        </div>
      )}
      {loading ? (
        <Notice kind="loading">تحميل المنتجات…</Notice>
      ) : error ? (
        <Notice kind="error">
          {error}
          <Button onClick={() => reload(revision + 1)}>إعادة المحاولة</Button>
        </Notice>
      ) : result?.nextCursor ? (
        <Button className="quiet shop-more" onClick={() => next(result.nextCursor!)}>
          عرض المزيد
        </Button>
      ) : !result?.products.length ? (
        <Notice kind="empty">لا توجد منتجات مطابقة في هذا الفرع. يمكنك طلب المساعدة من الصيدلية. <a className="ui-button" href="/app/care#treatment">طلب علاج أو رفع وصفة</a> <a href="#shop">تغيير البحث أو الفرع</a></Notice>
      ) : null}
    </>
  );
}
