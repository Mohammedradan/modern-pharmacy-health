import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Supply } from './purchasing/Supply';
import { Dispatch } from './dispatch/Dispatch';
import { Team } from './team/Team';
import { Directory } from './directory/Directory';
import { InventoryPage } from './inventory/InventoryPage';
import { Catalog } from './catalog/Catalog';
import { Categories } from './management/Categories';
import { Entities } from './management/Entities';
import { Publishing } from './management/Publishing';
import {
  adminRoute,
  supportRoute,
  reviewRoute,
  booksRoute,
  posRoute,
  supplyRoute,
  dispatchRoute,
  teamRoute,
  directoryRoute,
  catalogRoute,
  inventoryRoute,
  managementRoute,
  loadWorkspace,
  money,
  type Page,
  type Summary,
  type Workspace,
} from './dashboard';
import './style.css';
import './management/management.css';

import { Button, Icon, Notice } from './ui/controls';
import { Metric, Panel } from './ui/data';
import { StaffLayout } from './ui/layouts';
import { Orders, time } from './orders';
import './ui/components.css';
import { AccountControls } from './account';

import { preparePage } from '../../server/public/platform-session.js';
const Access = lazy(() => import('./access/Access'));
const Settings = lazy(() => import('./settings/Settings'));
const Support = lazy(() => import('./support/Support'));
const Care = lazy(() => import('./care/Care'));
const Books = lazy(() => import('./books/Books'));
const Pos = lazy(() => import('./pos/Pos').then((m) => ({ default: m.Pos })));
const feature =
  adminRoute ||
  supportRoute ||
  reviewRoute ||
  booksRoute ||
  posRoute ||
  supplyRoute ||
  dispatchRoute ||
  teamRoute ||
  directoryRoute ||
  catalogRoute ||
  inventoryRoute ||
  managementRoute;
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
      <a
        className={feature ? undefined : 'current'}
        href="/app/dashboard"
        aria-current={feature ? undefined : 'page'}
      >
        <Icon name="dashboard" />
        لوحة الإدارة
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
              'building',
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
                <a
                  key={p.path}
                  href={p.path}
                  className={p.path === location.pathname ? 'current' : undefined}
                  aria-current={p.path === location.pathname ? 'page' : undefined}
                >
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

function Inventory({ stock }: { stock: NonNullable<Summary['inventory']> }) {
  return (
    <Panel
      id="alerts"
      title="تنبيهات المخزون"
      icon="bell"
      link={{ href: '/app/inventory', label: 'المخزون' }}
    >
      <div className="totals">
        <a href="/app/inventory#lowStock">
          مخزون منخفض <strong>{stock.lowStock}</strong>
        </a>
        <a href="/app/inventory#nearExpiry">
          قرب الانتهاء <strong>{stock.nearExpiry}</strong>
        </a>
      </div>
      {!stock.alerts.length && <Notice kind="empty">لا توجد تنبيهات مخزون حاليًا.</Notice>}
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
    </Panel>
  );
}

function Dashboard({
  workspace,
  refresh,
  updated,
}: {
  workspace: Workspace;
  refresh: () => void;
  updated: boolean;
}) {
  const { name, data } = workspace;
  const controls = <AccountControls profile={workspace} refresh={refresh} />;
  if (teamRoute === 'branches' || (feature && (workspace.activeBranchId || managementRoute))) {
    const menu = workspace.pages;
    return (
      <StaffLayout
        navigation={<Navigation pages={menu} />}
        home={{ path: '/app/dashboard', label: 'الرئيسية', icon: 'dashboard' }}
        shortcuts={
          adminRoute ||
          supportRoute ||
          reviewRoute ||
          booksRoute ||
          posRoute ||
          supplyRoute ||
          dispatchRoute ||
          teamRoute ||
          directoryRoute ||
          inventoryRoute
            ? menu.filter((p, i) => i === 0 || p.path === location.pathname)
            : menu.filter((p) => p.path !== location.pathname).slice(0, 2)
        }
        toolbar={
          <>
            <Search pages={menu} />
            {controls}
          </>
        }
      >
        {managementRoute === 'categories' ? (
          <Categories workspace={workspace} />
        ) : managementRoute === 'publishing' ? (
          <Publishing workspace={workspace} />
        ) : managementRoute === 'entities' ? (
          <Entities workspace={workspace} />
        ) : teamRoute ? (
          <Team mode={teamRoute} workspace={workspace} refresh={refresh} />
        ) : !workspace.activeBranchId ? null : adminRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل الإدارة…</Notice>}>
            <Settings key={workspace.activeBranchId} mode={adminRoute} workspace={workspace} />
          </Suspense>
        ) : supportRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل الدعم…</Notice>}>
            <Support key={workspace.activeBranchId} staff={workspace} />
          </Suspense>
        ) : reviewRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل المراجعات…</Notice>}>
            <Care key={workspace.activeBranchId} staff={workspace} />
          </Suspense>
        ) : booksRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل السجلات…</Notice>}>
            <Books
              mode={booksRoute}
              key={workspace.activeBranchId}
              branch={workspace.activeBranchId}
              name={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
              permissions={workspace.permissions ?? []}
            />
          </Suspense>
        ) : posRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل نقطة البيع…</Notice>}>
            <Pos
              key={workspace.activeBranchId}
              branch={workspace.activeBranchId}
              name={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
              permissions={workspace.permissions ?? []}
            />
          </Suspense>
        ) : supplyRoute ? (
          <Supply
            key={workspace.activeBranchId}
            mode={supplyRoute}
            branchId={workspace.activeBranchId}
            branchName={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
            permissions={workspace.permissions ?? []}
          />
        ) : dispatchRoute ? (
          <Dispatch
            key={workspace.activeBranchId}
            mode={dispatchRoute}
            branchId={workspace.activeBranchId}
            branchName={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
          />
        ) : directoryRoute ? (
          <Directory
            mode={directoryRoute}
            branchId={workspace.activeBranchId}
            branchName={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
            purchasing={menu.some((p) => p.path === '/app/purchasing')}
            canResetPassword={workspace.permissions?.includes('users.account.manage') === true}
          />
        ) : inventoryRoute ? (
          <InventoryPage
            branchId={workspace.activeBranchId}
            branchName={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
            canAdjust={workspace.canAdjust}
          />
        ) : (
          <Catalog workspace={workspace} branchId={workspace.activeBranchId} />
        )}
      </StaffLayout>
    );
  }
  if (!data)
    return (
      <div className="no-branch panel">
        <Notice kind="empty">لا يوجد فرع نشط. اختر فرعًا لعرض المؤشرات.</Notice>
        {controls}
      </div>
    );
  const pages = workspace.pages;
  const can = (path: string) => pages.some((p) => p.path === path);

  const metrics = [
    {
      title: 'مبيعات اليوم',
      value: data.today && money(data.today.salesTotalMinor),
      icon: 'reports',
      path: '/app/reports',
      tone: 'green',
    },
    {
      title: 'طلبات اليوم',
      value: data.today?.orders,
      icon: 'orders',
      path: '/app/orders',
      tone: 'blue',
    },
    {
      title: 'وصفات بانتظار المراجعة',
      value: data.pendingPrescriptions,
      icon: 'prescription',
      path: '/app/review',
      tone: 'violet',
    },
    {
      title: 'العملاء النشطون',
      value: data.activeCustomers,
      icon: 'customers',
      path: '/app/customers',
      tone: 'orange',
    },
  ].filter((m) => m.value !== undefined && can(m.path));
  const inventory = can('/app/inventory') && data.inventory;
  const orders = can('/app/orders') && data.orders;
  const tasks = [
    {
      label: 'طلبات جديدة',
      count: orders ? orders.submitted : undefined,
      path: '/app/orders?status=submitted',
      icon: 'inbox',
    },
    {
      label: 'قيد المراجعة',
      count: orders ? orders.underReview : undefined,
      path: '/app/orders?status=under_review',
      icon: 'eye',
    },
    {
      label: 'تذاكر الدعم',
      count: can('/app/support') ? data.openTickets : undefined,
      path: '/app/support',
      icon: 'support',
    },
  ].filter((t) => t.count !== undefined);
  return (
    <div id="overview">
      <StaffLayout
        navigation={<Navigation pages={pages} />}
        home={{ path: '#overview', icon: 'dashboard', label: 'الرئيسية' }}
        shortcuts={pages.slice(0, 2)}
        toolbar={
          <>
            <Search pages={pages} />
            {controls}
            {inventory && (
              <a href="#alerts" className="bell" aria-label="تنبيهات المخزون">
                <Icon name="bell" />
              </a>
            )}
          </>
        }
      >
        {updated && <Notice kind="success">تم تحديث بيانات الفرع</Notice>}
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
          <Button icon="refresh" onClick={refresh}>
            تحديث البيانات
          </Button>
          <small>آخر تحديث {time(data.asOf)}</small>
        </section>
        {!!metrics.length && (
          <section className="metrics" aria-label="مؤشرات اليوم">
            {metrics.map((m) => (
              <Metric key={m.path} {...m} />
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
        <section className="shortcuts" aria-label="اختصارات الأقسام">
          {workspace.canAddProduct && can('/app/catalog') && (
            <a href="/app/catalog#new">
              <Icon name="plus" />
              إضافة منتج
            </a>
          )}
          {pages.map((p) => (
            <a key={p.path} href={p.path}>
              <Icon name={p.icon} />
              {p.label}
            </a>
          ))}
        </section>
      </StaffLayout>
    </div>
  );
}

function App() {
  const [state, setState] = useState<Workspace | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  function refresh() {
    setState('loading');
    setAttempt((n) => n + 1);
  }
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
  }, [attempt]);
  if (state === 'loading')
    return (
      <div className="message">
        <Notice kind="loading">
          {posRoute
            ? 'جارٍ تحميل الكاشير…'
            : supplyRoute
              ? 'جارٍ تحميل البيانات…'
              : dispatchRoute
                ? 'جارٍ تحميل الطلبات…'
                : teamRoute
                  ? 'جارٍ تحميل الإدارة…'
                  : directoryRoute
                    ? 'جارٍ تحميل الدليل…'
                    : inventoryRoute
                      ? 'جارٍ تحميل المخزون…'
                      : catalogRoute
                        ? 'جارٍ تحميل الدليل…'
                        : 'جارٍ تحميل لوحة الإدارة…'}
        </Notice>
      </div>
    );
  if (state === 'error')
    return (
      <div className="message">
        <Notice kind="error">
          <p>تعذّر تحميل بيانات الفرع. تحقق من الاتصال وصلاحيات الحساب.</p>
        </Notice>
        <Button onClick={refresh}>إعادة المحاولة</Button>
      </div>
    );
  return <Dashboard workspace={state} refresh={refresh} updated={attempt > 0} />;
}
const Store = lazy(() => import('./store/Store'));
const EntityPortal = lazy(() => import('./management/EntityPortal').then((m) => ({ default: m.EntityPortal })));
const entityPortal = location.pathname === '/app/entity';
const access =
  location.pathname === '/app/login'
    ? 'login'
    : location.pathname === '/app/enroll'
      ? 'enroll'
      : location.pathname === '/app/register'
        ? 'register'
        : null;
const storefront = location.pathname === '/app/store';
const patient = location.pathname === '/app/care';
const help = location.pathname === '/app/help';
if (access || entityPortal) preparePage();
if (help) document.title = 'الدعم والمحادثات';
if (patient) document.title = 'الوصفات وطلبات العلاج';
if (storefront) document.title = 'متجر الصيدلية الحديثة';
if (entityPortal) document.title = 'بوابة الجهة | الصيدلية الحديثة';
createRoot(document.getElementById('root')!).render(
  access ? (
    <Suspense fallback={<Notice kind="loading">تحميل خدمات الحساب…</Notice>}>
      <Access mode={access} />
    </Suspense>
  ) : entityPortal ? (
    <Suspense fallback={<Notice kind="loading">تحميل بوابة الجهة…</Notice>}>
      <EntityPortal />
    </Suspense>
  ) : help ? (
    <Suspense fallback={<Notice kind="loading">تحميل الدعم…</Notice>}>
      <Support />
    </Suspense>
  ) : patient ? (
    <Suspense fallback={<Notice kind="loading">تحميل خدماتك…</Notice>}>
      <Care />
    </Suspense>
  ) : storefront ? (
    <Suspense fallback={<Notice kind="loading">تحميل المتجر…</Notice>}>
      <Store />
    </Suspense>
  ) : (
    <App />
  ),
);
