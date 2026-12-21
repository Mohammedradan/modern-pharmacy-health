import { confirmAction } from '../ui/confirm';
import { useEffect, useState } from 'react';
import { api } from '../dashboard';
import { isRecord } from '../lib/errors';
import { Button, Icon, Notice, SearchField, SelectField } from '../ui/controls';
import { destinations } from '../ui/CustomerDock';
import { PatientMenu } from '../care/PatientMenu';
import { CustomerLayout } from '../ui/layouts';
import { normalizeYemeniPhone } from '../lib/phone';
import { add, checkout, login, problem, restore, save, start, type Shop } from './model';
import { Catalog } from './Catalog';
import { Cart } from './Cart';
import { Guest, History, Offers, Profile } from './Customer';
import './store.css';
const pages = destinations;
function route() {
  return pages.find(([id]) => location.hash === '#' + id)?.[0] ?? 'shop';
}
export default function Store() {
  const [shop, set] = useState<Shop>(),
    [error, fail] = useState('');
  useEffect(() => {
    start().then(set, (e) => fail(problem(e)));
    function resume(e: PageTransitionEvent) {
      if (e.persisted) location.reload();
    }
    window.addEventListener('pageshow', resume);
    return () => window.removeEventListener('pageshow', resume);
  }, []);
  if (error || !shop || !shop.branches.length)
    return (
      <div className="message">
        {error ? (
          <Notice kind="error">
            {error}
            <Button onClick={() => location.reload()}>إعادة المحاولة</Button>
          </Notice>
        ) : shop ? (
          <Notice kind="empty">لا يوجد فرع متاح حاليًا.</Notice>
        ) : (
          <Notice kind="loading">تحميل المتجر…</Notice>
        )}
      </div>
    );
  return <Market shop={shop} />;
}
export function Market({ shop }: { shop: Shop }) {
  const { customer, branches, settings } = shop;
  const [{ branchId, items }, update] = useState(() => restore(shop)),
    [stored, persist] = useState(true),
    [submit] = useState(() => checkout()),
    [view, select] = useState(route),
    [search, query] = useState(''),
    [error, fail] = useState(''),
    [receipt, done] = useState<{ number: string; rx: boolean }>();
  const b = branches.find((v) => v.id === branchId)!;
  const phone = normalizeYemeniPhone(b.whatsappPhone || b.pharmacyPhone || settings.contactPhone);
  const link = /^https:\/\/(wa\.me|api\.whatsapp\.com)\//i.test(b.whatsappUrl)
    ? b.whatsappUrl
    : phone
      ? 'https://wa.me/' + phone.slice(1) + '?text=' + encodeURIComponent('مرحباً، أود التواصل مع الصيدلية.')
      : '';
  useEffect(() => {
    function change() {
      select(route());
      window.scrollTo(0, 0);
      fail('');
      if (route() !== 'orders') done(undefined);
    }
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  useEffect(() => {
    persist(save(branchId, items, customer?.id ?? null));
  }, [branchId, items, customer]);
  useEffect(() => {
    // Recheck identity when returning from another tab; never reuse a different viewer’s cart.
    async function resume() {
      try {
        const payload = await api.session();
        const s = isRecord(payload) ? payload : {};
        const viewer = s.authenticated && isRecord(s.user) ? s.user.id : undefined;
        if (viewer !== customer?.viewerId) location.reload();
      } catch {
        /* Network errors are surfaced on the next request. */
      }
    }
    window.addEventListener('focus', resume);
    return () => window.removeEventListener('focus', resume);
  }, [customer]);
  const count = items.length ? <span className="shop-count">{items.length}</span> : null;
  const navigation = [
    ...pages.map(([id, icon, label]) => id === 'profile' && customer ? (
      <PatientMenu key={id} name={customer.displayName} triggerLabel="حسابي" triggerClass="shop-dock-account" />
    ) : (
      <a key={id} href={'#' + id} aria-current={view === id ? 'page' : undefined}>
        <Icon name={icon} />
        {label}
        {id === 'cart' && count}
      </a>
    )),
    ...(customer?.staffPortal
      ? [<a key="staff-portal" className="shop-staff-link" href="/app/dashboard"><Icon name="dashboard" />بوابة الموظفين</a>]
      : []),
  ];
  return (
    <div className="market">
      <div className="shop-top">
        <div className="shop-width shop-between">
          <a className="shop-logo" href="#shop">
            <img src="/pharmacy.svg" alt="" />
            <span>
              {settings.pharmacyName || b.pharmacyDisplayName}
              <small>MODERN PHARMACY</small>
            </span>
          </a>
          <SearchField
            label="البحث عن منتج"
            placeholder="ابحث عن دواء أو منتج…"
            value={search}
            onChange={(v) => {
              if (v.length <= 128) query(v);
              if (view !== 'shop') location.hash = 'shop';
            }}
          />
          <a className="shop-user" href={customer ? '#profile' : login}>
            <Icon name="user" />
            {customer ? 'حسابي' : 'تسجيل الدخول'}
          </a>
          <a className="shop-bag" href="#cart" aria-label="سلة الطلب">
            <Icon name="cart" />
            {count || 'السلة'}
          </a>
        </div>
      </div>
      <div className="shop-width">
        <div className="shop-between shop-bar">
          <div className="shop-location">
            <Icon name="pin" />
            {branches.length > 1 ? (
              <SelectField
                label="الفرع"
                value={b.id}
                options={branches.map((v) => ({ label: v.name, value: v.id }))}
                onChange={async (id) => {
                  if (
                    items.length &&
                    !(await confirmAction('تغيير الفرع يفرغ السلة لاختلاف الأسعار والتوفر. متابعة؟', {
                      title: 'تغيير فرع المتجر',
                      confirmLabel: 'تغيير الفرع',
                    }))
                  )
                    return;
                  update({ branchId: id, items: [] });
                  query('');
                  location.hash = 'shop';
                }}
              />
            ) : (
              b.name
            )}
          </div>
          <div className="shop-links">{navigation.filter((_, i) => i !== 2)}</div>
          {b.showDemoBanner && <small className="shop-demo">بيئة تجريبية · بيانات وهمية فقط</small>}
        </div>
        {settings.announcement && <Notice kind="success">{settings.announcement}</Notice>}
        {(settings.maintenanceMode || !settings.ordersEnabled) && (
          <p className="shop-warning">استقبال الطلبات متوقف مؤقتًا. يمكنك متابعة التصفح.</p>
        )}
        {!stored && <Notice kind="error">التخزين غير متاح. لن تُحفظ السلة عند مغادرة الصفحة.</Notice>}
        {error && <Notice kind="error">{error}</Notice>}
        <CustomerLayout
          navigation={navigation}
          products={
            <div className="shop-view ui-page-grid" key={branchId}>
              {view === 'shop' ? (
                <Catalog
                  branch={b}
                  items={items}
                  search={search}
                  add={(p, u) => {
                    try {
                      update({ branchId, items: add(items, p, u) });
                      fail('');
                    } catch {
                      fail('راجع الكمية في السلة. الحد الأقصى 50 بندًا.');
                      window.scrollTo(0, 0);
                    }
                  }}
                />
              ) : view === 'offers' ? (
                <Offers />
              ) : view === 'profile' ? (
                <Profile customer={customer} />
              ) : view === 'orders' ? (
                customer ? (
                  <>
                    {receipt && (
                      <div className="panel shop-receipt" role="status">
                        <h2>
                          تم إرسال الطلب <bdi>{receipt.number}</bdi>
                        </h2>
                        <p>بانتظار مراجعة الصيدلية. لم يتم البيع أو الحجز.</p>
                        {receipt.rx && (
                          <a className="ui-button" href="/app/care#prescriptions">
                            رفع وصفة وربطها بالطلب
                          </a>
                        )}
                      </div>
                    )}
                    <History customer={customer} />
                  </>
                ) : (
                  <Guest />
                )
              ) : (
                <Cart
                  shop={shop}
                  branch={b}
                  items={items}
                  update={(items) => update({ branchId, items })}
                  submit={submit}
                  complete={(number, rx) => {
                    update({ branchId, items: [] });
                    done({ number, rx });
                    location.hash = 'orders';
                  }}
                />
              )}
            </div>
          }
        />
        <div className="shop-foot">
          <span>{settings.workingHours}</span>
          <bdi>{b.pharmacyPhone || settings.contactPhone}</bdi>
          {link && (
            <a className="shop-whatsapp" href={link} rel="noreferrer noopener">
              واتساب الصيدلية <bdi dir="ltr">{phone}</bdi>
            </a>
          )}
          </div>
      </div>
    </div>
  );
}
