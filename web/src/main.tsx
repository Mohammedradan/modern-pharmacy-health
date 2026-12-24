import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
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
  getRoutes,
  logout,
  actionError,
  loadWorkspace,
  login,
  revalidateDashboardSummary,
  verifyWorkspaceContext,
  type Page,
  type Summary,
  type Workspace,
} from './dashboard';
import './style.css';
import './management/management.css';

import { confirmAction } from './ui/confirm';
import { Button, Icon, Notice } from './ui/controls';
import { canLeave, hasUnsavedChanges } from './ui/unsaved';
import { Metric, Panel } from './ui/data';
import { StaffLayout } from './ui/layouts';
import { CustomerDock } from './ui/CustomerDock';
import { groupNavigation } from './config/navigation';
import { OmniSearch } from './search/OmniSearch';
import { setSearchIntent } from './search/intent';
import { invalidateSummaryCache, summaryContextKey } from './summary-cache';
import { Orders, time } from './orders';
import { formatDateTime, formatNumber } from './lib/formatters';
import { salesSummaryLabels } from './lib/dashboard-formatters';
import { pageTitleForPath } from './lib/page-titles';
import './ui/components.css';
import { AccountControls } from './account';
import { NotificationCenter } from './notifications/NotificationCenter';

import { preparePage } from '../../server/public/platform-session.js';
const Access = lazy(() => import('./access/Access'));
const Settings = lazy(() => import('./settings/Settings'));
const Support = lazy(() => import('./support/Support'));
const Care = lazy(() => import('./care/Care'));
const Books = lazy(() => import('./books/Books'));
const Pos = lazy(() => import('./pos/Pos').then((m) => ({ default: m.Pos })));
function Navigation({ pages }: { pages: Page[] }) {
  const groups = groupNavigation(pages);
  const navigationId = useId();
  const currentGroupIndex = groups.findIndex((group) =>
    group.pages.some((page) => page.path === location.pathname),
  );
  const [expandedIndex, setExpandedIndex] = useState(() =>
    currentGroupIndex >= 0 ? currentGroupIndex : groups.length ? 0 : -1,
  );

  // Keep the destination's group visible after in-app navigation, but let the
  // user collapse it or open a different group without changing permissions.
  useEffect(() => {
    setExpandedIndex(currentGroupIndex >= 0 ? currentGroupIndex : groups.length ? 0 : -1);
  }, [currentGroupIndex, groups.length]);

  return (
    <nav className="staff-navigation" aria-label="أقسام المنصة">
      <div className="brand">
        <img src="/pharmacy.svg" alt="" width="42" />
        الصيدلية الحديثة
      </div>
      <a
        className={location.pathname === '/app/dashboard' ? 'current' : undefined}
        href="/app/dashboard"
        aria-current={location.pathname === '/app/dashboard' ? 'page' : undefined}
      >
        <Icon name="dashboard" />
        الرئيسية
      </a>
      <div className="nav-groups">
        {groups.map(({ title, pages: links }, index) => {
          const expanded = expandedIndex === index;
          const panelId = `${navigationId}-group-${index}`;
          const containsCurrentPage = links.some((page) => page.path === location.pathname);
          return (
            <section className="nav-group" key={title}>
              <button
                type="button"
                className="nav-group-toggle"
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={() => setExpandedIndex((current) => current === index ? -1 : index)}
              >
                <span className="nav-group-title">
                  <span>{title}</span>
                  <span className="nav-group-count" aria-label={`${links.length} أقسام`}>{links.length}</span>
                </span>
                <Icon name="chevron" />
              </button>
              <div
                className="nav-group-links"
                id={panelId}
                hidden={!expanded}
                aria-label={title}
                data-active-group={containsCurrentPage ? 'true' : undefined}
              >
                {links.map((page) => (
                  <a
                    key={page.path}
                    href={page.path}
                    className={page.path === location.pathname ? 'current' : undefined}
                    aria-current={page.path === location.pathname ? 'page' : undefined}
                  >
                    <Icon name={page.icon} />
                    {page.label}
                  </a>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </nav>
  );
}
function Inventory({ stock }: { stock: NonNullable<Summary['inventory']> }) {
  return (
    <Panel
      id="alerts"
      title="رادار المخزون والصلاحية"
      icon="bell"
      link={{ href: '/app/inventory', label: 'المخزون' }}
    >
      <div className="totals">
        <a href="/app/inventory#lowStock">
          مخزون منخفض (عتبة {formatNumber(stock.lowStockBase)} بوحدة الأساس) <strong>{formatNumber(stock.lowStock)}</strong>
        </a>
        <a href="/app/inventory#nearExpiry">
          دفعات تنتهي خلال {formatNumber(stock.expiryDays)} يومًا <strong>{formatNumber(stock.nearExpiry)}</strong>
        </a>
      </div>
      {!stock.alerts.length && <Notice kind="empty">المخزون متوازن: لا توجد تنبيهات مخزون حاليًا.</Notice>}
      {stock.alerts.map((item, i) => (
        <div className="alert" key={i}>
          <span className={item.kind === 'lowStock' && Number(item.quantity) <= 0 ? 'outOfStock' : item.kind}>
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
  live = workspace,
  refresh,
  sync,
  updated,
  pathname,
}: {
  workspace: Workspace;
  /** Same workspace with the newest summary; feature pages keep the stable one. */
  live?: Workspace;
  refresh: () => void;
  /** Re-reads the workspace behind the mounted page after a save that changes it. */
  sync: () => void;
  updated: boolean;
  pathname: string;
}) {
  const { name, data } = live;
  const { adminRoute, supportRoute, reviewRoute, booksRoute, posRoute, supplyRoute, dispatchRoute,
    teamRoute, directoryRoute, catalogRoute, inventoryRoute, managementRoute } = getRoutes(pathname);
  const feature = adminRoute || supportRoute || reviewRoute || booksRoute || posRoute || supplyRoute ||
    dispatchRoute || teamRoute || directoryRoute || catalogRoute || inventoryRoute || managementRoute;
  if (workspace.contextError) return <section className="panel" role="alert"><h1>تعذّر تحميل سياق الفرع</h1><Notice kind="error">تعذّر التحقق من الفرع الحالي. لن نعرض ملخصًا أو بيانات فرع سابق.</Notice><Button icon="refresh" onClick={refresh}>إعادة المحاولة</Button></section>;
  if (teamRoute === 'branches' || (feature && (workspace.activeBranchId || managementRoute))) {
    const menu = workspace.pages;
    return (
      <>
        {managementRoute === 'categories' ? (
          <Categories workspace={workspace} />
        ) : managementRoute === 'publishing' ? (
          <Publishing workspace={workspace} />
        ) : managementRoute === 'entities' ? (
          <Entities workspace={workspace} />
        ) : teamRoute ? (
          <Team mode={teamRoute} workspace={workspace} refresh={refresh} sync={sync} />
        ) : !workspace.activeBranchId ? null : adminRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل الإدارة…</Notice>}>
            <Settings key={workspace.activeBranchId} mode={adminRoute} workspace={workspace} />
          </Suspense>
        ) : supportRoute ? (
          <Suspense fallback={<Notice kind="loading">تحميل الدعم…</Notice>}>
            <Support key={workspace.activeBranchId} staff={workspace} />
          </Suspense>
        ) : reviewRoute ? (
          <>
            <ReviewSummary workspace={live} refresh={refresh} />
            <Suspense fallback={<Notice kind="loading">تحميل المراجعات…</Notice>}>
              <Care key={workspace.activeBranchId} staff={workspace} />
            </Suspense>
          </>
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
              viewerId={workspace.viewerId}
              key={workspace.viewerId + ":" + workspace.activeBranchId}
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
            viewerId={workspace.viewerId}
            key={workspace.activeBranchId}
            mode={dispatchRoute}
            branchId={workspace.activeBranchId}
            branchName={workspace.branches.find((b) => b.id === workspace.activeBranchId)?.name ?? ''}
            permissions={workspace.permissions ?? []}
          />
        ) : directoryRoute ? (
          <Directory
            viewerId={workspace.viewerId}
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
      </>
    );
  }
  if (live.summaryError) return <section className="panel" role="alert"><h1>تعذّر تحميل ملخص الفرع</h1><Notice kind="error">لم نتمكن من التحقق من مؤشرات لوحة الإدارة. لم نعرض أرقامًا افتراضية.</Notice><Button icon="refresh" onClick={refresh}>إعادة المحاولة</Button></section>;
  if (!data) return <section className="no-branch panel"><Notice kind="empty">لا يوجد فرع نشط. اختر فرعًا لعرض المؤشرات.</Notice></section>;
  const pages = workspace.pages;
  const can = (path: string) => pages.some((p) => p.path === path);
  const quickActions = [
    ...(workspace.canAddProduct && can('/app/catalog')
      ? [{ path: '/app/catalog#new', label: 'إضافة منتج', icon: 'plus' }]
      : []),
    { path: '/app/pos', label: 'فتح نقطة البيع', icon: 'cart' },
    { path: '/app/orders', label: 'متابعة الطلبات', icon: 'orders' },
    { path: '/app/review', label: 'مراجعة الوصفات', icon: 'prescription' },
    { path: '/app/inventory', label: 'متابعة المخزون', icon: 'inventory' },
    { path: '/app/catalog', label: 'دليل الأصناف', icon: 'catalog' },
  ].filter((action) => action.path.endsWith('#new') ? can('/app/catalog') : can(action.path)).slice(0, 4);

  const salesSummary = data.today ? salesSummaryLabels(data.today) : undefined;
  const metrics = [
    {
      title: 'مبيعات اليوم',
      value: salesSummary ? (
        <span className="dashboard-sales-value">
          <bdi>{salesSummary.amount}</bdi>
          <small>{salesSummary.count}</small>
        </span>
      ) : undefined,
      icon: 'reports',
      path: '/app/reports',
      tone: 'green',
    },
    {
      title: 'طلبات اليوم',
      value: data.today?.orders === undefined ? undefined : formatNumber(data.today.orders),
      icon: 'orders',
      path: '/app/orders',
      tone: 'blue',
    },
    {
      title: 'طلبات العلاج المعلقة',
      value: data.pendingPrescriptions === undefined ? undefined : formatNumber(data.pendingPrescriptions),
      icon: 'prescription',
      path: '/app/review',
      tone: 'purple',
    },
    {
      title: 'العملاء النشطون',
      value: data.activeCustomers === undefined ? undefined : formatNumber(data.activeCustomers),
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
    {
      label: 'طلبات العلاج المعلقة',
      count: can('/app/review') ? data.pendingPrescriptions : undefined,
      path: '/app/review',
      icon: 'prescription',
    },
  ].filter((t) => t.count !== undefined);
  return (
    <div id="overview" className="dashboard-overview">
        <div className="dashboard-notices" aria-live="polite">
          {updated && <Notice kind="success">تم تحديث بيانات الفرع</Notice>}
          {live.summaryStale && <Notice kind="loading">نعرض آخر مؤشرات غير تعريفية تم التحقق منها، ونعيد التحقق من بيانات الفرع الآن.</Notice>}
          {live.summaryRevalidate && !live.summaryStale && <Notice kind="loading">جارٍ تحديث بيانات الطلبات الحديثة من الخادم.</Notice>}
          {live.summaryRefreshFailed && <Notice kind="error">تعذّر تحديث الملخص. نعرض آخر مؤشرات محفوظة وقد لا تشمل أحدث التغييرات؛ استخدم زر التحديث للمحاولة مجددًا.</Notice>}
        </div>
        <section className="hero dashboard-hero" aria-label="ملخص الفرع">
          <span>
            <Icon name="calendar" />
            {formatDateTime(data.asOf, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
          </span>
          <h1>مرحبًا، {name}</h1>
          <p>
            نظرة على نشاط {data.branchName}
          </p>
          <Button className="quiet refresh-control" icon="refresh" aria-label="تحديث البيانات" onClick={refresh} />
          <small>آخر تحديث {time(data.asOf)}</small>
        </section>
        {!!metrics.length && (
          <section className="metrics dashboard-metrics" aria-label="مؤشرات اليوم">
            {metrics.map((m) => (
              <Metric key={m.path} {...m} />
            ))}
          </section>
        )}
        {!!tasks.length && (
          <section className="tasks dashboard-tasks" aria-label="مهام تحتاج متابعة">
            {tasks.map((t) => (
              <a href={t.path} key={t.path}>
                <Icon name={t.icon} />
                {t.label}
                <strong>{t.count === undefined ? '—' : formatNumber(t.count)}</strong>
              </a>
            ))}
          </section>
        )}
        <div className="columns dashboard-content">
          {orders && data.recentOrders && <Orders rows={data.recentOrders} />}
          {orders && !data.recentOrders && <Panel title="أحدث الطلبات" icon="orders">{live.summaryRefreshFailed ? <Notice kind="error">تعذّر تحديث سجل الطلبات. أعد المحاولة لعرض بياناته من الخادم.</Notice> : <div className="orders-skeleton ui-skeleton" role="status" aria-label="جارٍ جلب الطلبات الحديثة"><span /><span /><span /></div>}</Panel>}
          {inventory && <Inventory stock={inventory} />}
        </div>
        {!metrics.length && !tasks.length && !inventory && (
          <p>لا توجد مؤشرات متاحة لهذا الحساب في الفرع النشط.</p>
        )}
        <section className="shortcuts dashboard-shortcuts" aria-label="اختصارات الأقسام">
          {quickActions.map((action) => (
            <a key={action.path} href={action.path}>
              <Icon name={action.icon} />
              {action.label}
            </a>
          ))}
        </section>
    </div>
  );
}

function ReviewSummary({ workspace, refresh }: { workspace: Workspace; refresh: () => void }) {
  const data = workspace.data;
  const can = (path: string) => workspace.pages.some((page) => page.path === path);
  const sales = data?.today ? salesSummaryLabels(data.today) : undefined;
  const metrics = [
    {
      title: 'مبيعات اليوم',
      value: sales ? <span className="dashboard-sales-value"><bdi>{sales.amount}</bdi><small>{sales.count}</small></span> : undefined,
      icon: 'reports',
      path: '/app/reports',
      tone: 'green',
    },
    {
      title: 'طلبات اليوم',
      value: data?.today?.orders === undefined ? undefined : formatNumber(data.today.orders),
      icon: 'orders',
      path: '/app/orders',
      tone: 'blue',
    },
    {
      title: 'طلبات العلاج المعلقة',
      value: data?.pendingPrescriptions === undefined ? undefined : formatNumber(data.pendingPrescriptions),
      icon: 'prescription',
      path: '/app/review#treatment',
      tone: 'orange',
    },
    {
      title: 'تنبيهات المخزون المنخفض',
      value: data?.inventory === undefined || !can('/app/inventory') ? undefined : formatNumber(data.inventory.lowStock),
      icon: 'inventory',
      path: '/app/inventory#lowStock',
      tone: 'orange',
    },
  ].filter((item) => item.value !== undefined && can(item.path.split('#')[0] ?? item.path));
  return (
    <section className="review-summary" aria-label="مؤشرات الفرع">
      {workspace.summaryStale && <Notice kind="loading">نعرض آخر مؤشرات الفرع التي تم التحقق منها، ونعيد تحديثها الآن.</Notice>}
      {workspace.summaryRefreshFailed && <Notice kind="error">تعذر تحديث مؤشرات الفرع. الأرقام المعروضة قديمة؛ استخدم التحديث لإعادة المحاولة.</Notice>}
      {workspace.summaryError && <Notice kind="error">تعذر تحميل المؤشرات حالياً. تبقى مراجعة الطلبات متاحة.</Notice>}
      {!data && !workspace.summaryError && <Notice kind="loading">تحميل مؤشرات الفرع…</Notice>}
      {!!metrics.length && (
        <section className="metrics dashboard-metrics" aria-label="مؤشرات اليوم">
          {metrics.map((metric) => <Metric key={metric.title} {...metric} />)}
        </section>
      )}
      <button type="button" className="review-summary-refresh" onClick={refresh} aria-label="تحديث مؤشرات الفرع">
        <Icon name="refresh" />
        تحديث المؤشرات
      </button>
    </section>
  );
}

function DrawerAccount({ name, role }: { name: string; role: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function signOut() {
    if (busy) return;
    if (
      !(await confirmAction('هل تريد تسجيل الخروج من هذا الجهاز؟', {
        title: 'تأكيد تسجيل الخروج',
        confirmLabel: 'تسجيل الخروج',
        cancelLabel: 'إلغاء',
        destructive: true,
      }))
    )
      return;
    setBusy(true);
    setError('');
    try { await logout(); location.replace('/app/login'); }
    catch (err) { setError(actionError(err)); setBusy(false); }
  }
  return <footer className="drawer-account"><strong>{name}</strong><small>{role}</small>
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={busy} onClick={() => void signOut()}><Icon name="logout" />{busy ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}</button>
  </footer>;
}

export function App() {
  const [url, setUrl] = useState(() => location.pathname + location.search + location.hash);
  const [loaded, setLoaded] = useState<{ workspace: Workspace; summary?: Partial<Workspace>; url: string; attempt: number }>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  const pathname = url.split(/[?#]/, 1)[0] ?? '/app/dashboard';
  const shownUrl = useRef(url);
  shownUrl.current = url;
  const attemptNow = useRef(attempt);
  attemptNow.current = attempt;
  // Re-read the workspace while the current page stays on screen.
  const reloadQuietly = useRef(() => {});
  reloadQuietly.current = () => {
    const isCurrent = () => shownUrl.current === url && attemptNow.current === attempt;
    loadWorkspace(pathname)
      .then((workspace) => { if (workspace && isCurrent()) setLoaded({ workspace, url, attempt }); })
      .catch(() => {
        if (isCurrent())
          setLoaded((current) => current && { ...current, summary: { ...current.summary, summaryRefreshFailed: true } });
      });
  };
  useEffect(() => {
    document.title = pageTitleForPath(pathname);
  }, [pathname]);
  function refresh() {
    const summaryStale = loaded?.summary?.summaryStale ?? loaded?.workspace.summaryStale;
    if ((pathname === '/app/dashboard' || pathname === '/app/review') && loaded && summaryStale) {
      void revalidateDashboardSummary(loaded.workspace);
      return;
    }
    invalidateSummaryCache();
    setAttempt((n) => n + 1);
  }
  useEffect(() => {
    let current = true;
    setError(false);
    loadWorkspace(pathname)
      .then((workspace) => { if (current && workspace) setLoaded({ workspace, url, attempt }); })
      .catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [url, pathname, attempt]);
  useEffect(() => {
    let leaving = false;
    const onPop = () => {
      const target = location.pathname + location.search + location.hash;
      const shown = shownUrl.current;
      const samePage = target.split('#', 1)[0] === shown.split('#', 1)[0];
      if (!leaving && !samePage && hasUnsavedChanges()) {
        // Put the address back until the user accepts losing the form.
        history.pushState(null, '', shown);
        void canLeave().then((accepted) => {
          if (!accepted) return;
          leaving = true;
          history.back();
        });
        return;
      }
      leaving = false;
      setSearchIntent('');
      setUrl(target);
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    const refreshDashboardOnFocus = () => {
      if (document.visibilityState === 'visible' && location.pathname === '/app/dashboard') {
        invalidateSummaryCache();
        reloadQuietly.current();
      }
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('pageshow', restore);
    window.addEventListener('focus', refreshDashboardOnFocus);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('focus', refreshDashboardOnFocus);
    };
  }, []);
  const rebuildPrompt = useRef(false);
  const pending = !loaded || loaded.url !== url || loaded.attempt !== attempt;
  useEffect(() => {
    if (!loaded || loaded.url !== url || loaded.attempt !== attempt) return;
    const workspace = loaded.workspace;
    const branchId = workspace.activeBranchId;
    if (!branchId) return;
    const key = summaryContextKey(workspace.viewerId, branchId, workspace.permissions ?? []);
    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; data: Summary }>).detail;
      if (detail?.key !== key) return;
      setLoaded((current) => {
        if (!current || current.url !== url || current.attempt !== attempt) return current;
        return { ...current, summary: { data: detail.data, summaryError: false, summaryStale: false, summaryRefreshFailed: false, summaryRevalidate: false } };
      });
    };
    const onFailed = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string }>).detail;
      if (detail?.key !== key) return;
      setLoaded((current) => {
        if (!current || current.url !== url || current.attempt !== attempt) return current;
        return { ...current, summary: { ...current.summary, summaryRefreshFailed: true, summaryRevalidate: false } };
      });
    };
    let live = true;
    // The branch or permissions really changed: rebuild, but never drop typed data silently.
    const onWorkspaceChanged = () => {
      if (rebuildPrompt.current) return;
      rebuildPrompt.current = true;
      void canLeave('تغيّر الفرع النشط أو صلاحيات حسابك من مكان آخر. إعادة تحميل الصفحة ستفقدك ما لم تحفظه.')
        .then((accepted) => { if (accepted && attemptNow.current === attempt) setAttempt((value) => value + 1); })
        .finally(() => { rebuildPrompt.current = false; });
    };
    // Any write, here or in another tab: refresh numbers without touching the mounted page.
    let verifying = false;
    let again = false;
    const onMutation = async () => {
      if (verifying) { again = true; return; }
      verifying = true;
      do {
        again = false;
        if (pathname === '/app/dashboard' || pathname === '/app/review') await revalidateDashboardSummary(workspace);
        else {
          const state = await verifyWorkspaceContext(workspace).catch(() => 'unknown' as const);
          if (!live) return;
          if (state === 'unauthenticated') { login(); return; }
          if (state === 'changed') onWorkspaceChanged();
        }
      } while (live && again);
      verifying = false;
    };
    const onContextChanged = () => void onMutation();
    window.addEventListener('pharmacy:dashboard-summary-updated', onUpdated);
    window.addEventListener('pharmacy:dashboard-summary-failed', onFailed);
    window.addEventListener('pharmacy:summary-context-changed', onContextChanged);
    window.addEventListener('pharmacy:workspace-changed', onWorkspaceChanged);
    if ((pathname === '/app/dashboard' || pathname === '/app/review') && workspace.summaryRevalidate && !loaded.summary) {
      void revalidateDashboardSummary(workspace);
    }
    return () => {
      live = false;
      window.removeEventListener('pharmacy:workspace-changed', onWorkspaceChanged);
      window.removeEventListener('pharmacy:dashboard-summary-updated', onUpdated);
      window.removeEventListener('pharmacy:dashboard-summary-failed', onFailed);
      window.removeEventListener('pharmacy:summary-context-changed', onContextChanged);
    };
  }, [loaded, url, attempt, pathname]);
  if (!loaded) return <div className="message">{error ? <><Notice kind="error">تعذّر تحميل بيانات الفرع. تحقق من الاتصال والصلاحيات.</Notice><Button onClick={refresh}>إعادة المحاولة</Button></> : <Notice kind="loading">جارٍ تحميل لوحة الإدارة…</Notice>}</div>;
  const workspace = loaded.workspace;
  const navigate = (target: URL, source: HTMLAnchorElement) => {
    const route = getRoutes(target.pathname);
    const staffRoute = target.pathname === '/app/dashboard' || Object.values(route).some(Boolean);
    if (!staffRoute || !workspace.pages.some((p) => p.path === target.pathname)) return false;
    const continueNavigation = () => {
      setSearchIntent(target.pathname, source.dataset.searchTerm, workspace.viewerId, workspace.activeBranchId);
      if (target.pathname + target.search + target.hash === url) {
        // A same-screen search result is handed to the active screen in memory.
        if (!source.dataset.searchTerm) setAttempt((n) => n + 1);
        return;
      }
      history.pushState(null, '', target.pathname + target.search + target.hash);
      setUrl(target.pathname + target.search + target.hash);
    };
    const guard = new CustomEvent('pharmacy:before-navigate', {
      cancelable: true,
      detail: { resume: continueNavigation },
    });
    if (!window.dispatchEvent(guard)) return true;
    continueNavigation();
    return true;
  };
  return (
    <StaffLayout
      navigation={<Navigation pages={workspace.pages} />}
      drawerFooter={<DrawerAccount name={workspace.name} role={workspace.role} />}
      home={{ path: '/app/dashboard', icon: 'dashboard', label: 'الرئيسية' }}
      shortcuts={workspace.pages}
      onNavigate={navigate}
      routeKey={url}
      toolbar={<><OmniSearch key={'search:' + workspace.viewerId + ':' + workspace.activeBranchId} workspace={workspace} enabled={!pending && !error} /><NotificationCenter key={'notifications:' + workspace.viewerId + ':' + workspace.activeBranchId} workspace={workspace} enabled={!pending && !error} /><AccountControls profile={workspace} refresh={refresh} /></>}
    >
      {error ? <><Notice kind="error">تعذّر تحميل بيانات الفرع. تحقق من الاتصال والصلاحيات.</Notice><Button onClick={refresh}>إعادة المحاولة</Button></> : pending ? <Notice kind="loading">جارٍ تحميل القسم…</Notice> : pathname !== '/app/dashboard' && !workspace.pages.some((page) => page.path === pathname) ? <section className="panel route-not-found" role="status"><h1>الصفحة غير موجودة</h1><p>الرابط غير معروف أو لم يعد متاحًا لهذا الإصدار.</p><a href="/app/dashboard">العودة إلى الرئيسية</a></section> : <Dashboard workspace={workspace} live={loaded.summary ? { ...workspace, ...loaded.summary } : workspace} refresh={refresh} sync={() => { invalidateSummaryCache(); reloadQuietly.current(); }} updated={attempt > 0} pathname={pathname} />}
    </StaffLayout>
  );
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
try {
  document.documentElement.dataset.theme = localStorage.getItem('pharmacy-theme') === 'dark' ? 'dark' : 'light';
} catch {
  document.documentElement.dataset.theme = 'light';
}
if (help || patient || storefront || entityPortal) document.title = pageTitleForPath(location.pathname);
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
      <div className="patient-shell"><Support /><CustomerDock /></div>
    </Suspense>
  ) : patient ? (
    <Suspense fallback={<Notice kind="loading">تحميل خدماتك…</Notice>}>
      <div className="patient-shell"><Care /><CustomerDock /></div>
    </Suspense>
  ) : storefront ? (
    <Suspense fallback={<Notice kind="loading">تحميل المتجر…</Notice>}>
      <Store />
    </Suspense>
  ) : (
    <App />
  ),
);
