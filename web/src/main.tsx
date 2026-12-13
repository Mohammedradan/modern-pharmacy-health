import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { loadWorkspace, money, type Page, type Summary, type Workspace } from './dashboard';
import './style.css';

function Icon({ name }: { name: string }) {
  return (
    <svg aria-hidden="true">
      <use href={'/icons.svg#' + name} />
    </svg>
  );
}

function Search({ pages }: { pages: Page[] }) {
  const [query, setQuery] = useState('');
  const matches = pages.filter((p) => p.label.includes(query.trim()));
  return (
    <div
      className="search"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setQuery('');
      }}
    >
      <Icon name="search" />
      <input
        type="search"
        aria-label="بحث في الأقسام"
        placeholder="ابحث عن قسم أو خدمة…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQuery('');
          if (e.key === 'Enter' && query.trim() && matches[0]) location.assign(matches[0].path);
        }}
      />
      {query.trim() && (
        <div className="matches">
          {matches.length
            ? matches.map((p) => (
                <a key={p.path} href={p.path}>
                  <Icon name={p.icon} />
                  {p.label}
                </a>
              ))
            : 'لا توجد أقسام مطابقة'}
        </div>
      )}
    </div>
  );
}

function Navigation({ pages }: { pages: Page[] }) {
  return (
    <nav aria-label="أقسام المنصة">
      <div className="brand">
        <img src="/pharmacy.svg" alt="" width="42" />
        الصيدلية الحديثة
      </div>
      <a className="current" href="#overview" aria-current="page">
        <Icon name="dashboard" />
        لوحة الإدارة
      </a>
      <a className="legacy" href="/admin.html">
        <Icon name="arrow" />
        اللوحة الأصلية
      </a>
      {['التشغيل اليومي', 'الإدارة والخدمات'].map((title, i) => {
        const links = pages.filter(
          (p) =>
            [
              'cart',
              'orders',
              'inventory',
              'catalog',
              'purchasing',
              'receiving',
              'prescription',
              'courier',
            ].includes(p.icon) ===
            (i === 0),
        );
        return (
          links.length > 0 && (
            <section key={title}>
              <h3>{title}</h3>
              {links.map((p) => (
                <a key={p.path} href={p.path}>
                  <Icon name={p.icon} />
                  {p.label}
                </a>
              ))}
            </section>
          )
        );
      })}
    </nav>
  );
}

const statuses: Record<string, string> = {
  submitted: 'جديد',
  under_review: 'قيد المراجعة',
  accepted: 'مقبول',
  preparing: 'قيد التجهيز',
  ready: 'جاهز',
  dispatched: 'خرج للتوصيل',
  delivered: 'تم التسليم',
  rejected: 'مرفوض',
  cancelled: 'ملغي',
  delivery_failed: 'تعذر التسليم',
  needs_revalidation: 'يتطلب إعادة تحقق',
};
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit' });
function Orders({ rows }: { rows: NonNullable<Summary['recentOrders']> }) {
  return (
    <section className="panel orders">
      <div className="heading">
        <h2>
          <Icon name="orders" />
          أحدث الطلبات
        </h2>
        <a href="/operations.html">
          كل الطلبات <Icon name="arrow" />
        </a>
      </div>
      {!rows.length ? (
        <p>لا توجد طلبات حديثة.</p>
      ) : (
        <table>
          <thead>
            <tr>
              {['رقم الطلب', 'العميل', 'الحالة', 'المبلغ', 'الوقت'].map((title) => (
                <th key={title}>{title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.orderNumber}>
                <td>
                  <bdi>{row.orderNumber}</bdi>
                </td>
                <td>{row.name || '—'}</td>
                <td>
                  <span className={'status ' + row.status}>{statuses[row.status] ?? row.status}</span>
                </td>
                <td>
                  <bdi>{money(row.totalMinor)}</bdi>
                </td>
                <td>
                  <time dateTime={row.submittedAt}>{time(row.submittedAt)}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Inventory({ stock }: { stock: NonNullable<Summary['inventory']> }) {
  return (
    <section className="panel" id="alerts">
      <div className="heading">
        <h2>
          <Icon name="bell" />
          تنبيهات المخزون
        </h2>
        <a href="/inventory.html">
          المخزون <Icon name="arrow" />
        </a>
      </div>
      <div className="totals">
        <a href="/inventory.html">
          مخزون منخفض <strong>{stock.lowStock}</strong>
        </a>
        <a href="/inventory.html#batches">
          قرب الانتهاء <strong>{stock.nearExpiry}</strong>
        </a>
      </div>
      {!stock.alerts.length && <p>لا توجد تنبيهات مخزون حاليًا.</p>}
      {stock.alerts.map((item, i) => (
        <div className="alert" key={i}>
          <span className={item.kind}>
            <Icon name={item.kind === 'lowStock' ? 'inventory' : 'calendar'} />
          </span>
          <div>
            {item.name}
            <small>
              {item.kind === 'lowStock'
                ? 'المتاح: ' + item.quantity + ' ' + item.unit
                : 'تنتهي في ' + item.expiryDate}
            </small>
          </div>
        </div>
      ))}
    </section>
  );
}

function Dashboard({ workspace }: { workspace: Workspace }) {
  const { name, role, data } = workspace;
  const pages = workspace.pages.filter((p) => p.path !== '/admin.html');
  const can = (path: string) => pages.some((p) => p.path === path);
  const drawer = useRef<HTMLDialogElement>(null);
  const metrics = [
    {
      title: 'مبيعات اليوم',
      value: data.today && money(data.today.salesTotalMinor),
      icon: 'reports',
      path: '/reports.html',
      tone: 'green',
    },
    {
      title: 'طلبات اليوم',
      value: data.today?.orders,
      icon: 'orders',
      path: '/operations.html',
      tone: 'blue',
    },
    {
      title: 'وصفات بانتظار المراجعة',
      value: data.pendingPrescriptions,
      icon: 'prescription',
      path: '/prescriptions.html',
      tone: 'violet',
    },
    {
      title: 'العملاء النشطون',
      value: data.activeCustomers,
      icon: 'customers',
      path: '/customer-account-admin.html',
      tone: 'orange',
    },
  ].filter((m) => m.value !== undefined && can(m.path));
  const inventory = can('/inventory.html') && data.inventory;
  const orders = can('/operations.html') && data.orders;
  const tasks = [
    {
      label: 'طلبات جديدة',
      count: orders ? orders.submitted : undefined,
      path: '/operations.html?status=submitted',
      icon: 'inbox',
    },
    {
      label: 'قيد المراجعة',
      count: orders ? orders.underReview : undefined,
      path: '/operations.html?status=under_review',
      icon: 'eye',
    },
    {
      label: 'تذاكر الدعم',
      count: can('/staff-support.html') ? data.openTickets : undefined,
      path: '/staff-support.html',
      icon: 'support',
    },
  ].filter((t) => t.count !== undefined);
  return (
    <div id="overview">
      <aside>
        <Navigation pages={pages} />
      </aside>
      <dialog
        ref={drawer}
        onClick={(e) => {
          if (e.target === drawer.current || (e.target as Element).closest('a')) drawer.current?.close();
        }}
      >
        <button aria-label="إغلاق القائمة" onClick={() => drawer.current?.close()}>
          <Icon name="close" />
        </button>
        <Navigation pages={pages} />
      </dialog>
      <header>
        <button className="menu" aria-label="القائمة" onClick={() => drawer.current?.showModal()}>
          <Icon name="menu" />
        </button>
        <Search pages={pages} />
        <a className="branch" href="/admin.html">
          <Icon name="pin" />
          {data.branchName}
        </a>
        {inventory && (
          <a href="#alerts" className="bell" aria-label="تنبيهات المخزون">
            <Icon name="bell" />
          </a>
        )}
        <a className="account" href="/admin.html" aria-label="حسابي في اللوحة الأصلية">
          <span>{name.slice(0, 1)}</span>
          <div>
            {name}
            <small>{role}</small>
          </div>
        </a>
      </header>
      <main>
        <section className="hero">
          <span>
            <Icon name="calendar" />
            {new Date(data.asOf).toLocaleDateString('ar-YE', {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })}
          </span>
          <h1>لوحة الإدارة</h1>
          <p>
            مرحبًا، {name} · {data.branchName}
          </p>
          <button onClick={() => location.reload()}>
            <Icon name="refresh" />
            تحديث البيانات
          </button>
          <small>آخر تحديث {time(data.asOf)}</small>
        </section>
        {!!metrics.length && (
          <section className="metrics" aria-label="مؤشرات اليوم">
            {metrics.map((m) => (
              <a href={m.path} key={m.path}>
                <span className={m.tone}>
                  <Icon name={m.icon} />
                </span>
                <div>
                  {m.title}
                  <strong>{m.value}</strong>
                </div>
              </a>
            ))}
          </section>
        )}
        {!!tasks.length && (
          <section className="tasks">
            {tasks.map((t) => (
              <a href={t.path} key={t.path}>
                <Icon name={t.icon} />
                {t.label}
                <strong>{t.count}</strong>
              </a>
            ))}
          </section>
        )}
        <div className="columns">
          {orders && data.recentOrders && <Orders rows={data.recentOrders} />}
          {inventory && <Inventory stock={inventory} />}
        </div>
        {!metrics.length && !tasks.length && !inventory && (
          <p>لا توجد مؤشرات متاحة لهذا الحساب في الفرع النشط.</p>
        )}
        <section className="shortcuts">
          {pages.map((p) => (
            <a key={p.path} href={p.path}>
              <Icon name={p.icon} />
              {p.label}
            </a>
          ))}
        </section>
        <footer>
          نسخة تجريبية للقراءة فقط · <a href="/admin.html">العودة إلى اللوحة الأصلية</a>
        </footer>
      </main>
      <div className="dock">
        <a href="#overview">
          <Icon name="dashboard" />
          الرئيسية
        </a>
        {pages.slice(0, 2).map((p) => (
          <a key={p.path} href={p.path}>
            <Icon name={p.icon} />
            {p.label}
          </a>
        ))}
        <button onClick={() => drawer.current?.showModal()}>
          <Icon name="menu" />
          المزيد
        </button>
      </div>
    </div>
  );
}

function App() {
  const [state, setState] = useState<Workspace | 'loading' | 'error'>('loading');
  useEffect(() => {
    loadWorkspace()
      .then((result) => {
        if (result) setState(result);
      })
      .catch(() => setState('error'));
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  if (state === 'loading')
    return (
      <p className="message" role="status">
        جارٍ تحميل لوحة الإدارة…
      </p>
    );
  if (state === 'error')
    return (
      <div className="message" role="alert">
        <p>تعذّر تحميل بيانات الفرع. تحقق من الاتصال وصلاحيات الحساب.</p>
        <button onClick={() => location.reload()}>إعادة المحاولة</button>{' '}
        <a href="/admin.html">اللوحة الأصلية</a>
      </div>
    );
  return <Dashboard workspace={state} />;
}
createRoot(document.getElementById('root')!).render(<App />);
