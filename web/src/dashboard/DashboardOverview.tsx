import type { ReactNode } from 'react';
import { Button, Icon, Notice } from '../ui/controls';
import { Panel } from '../ui/data';
import { Orders, time } from '../orders';
import { formatDateTime, formatNumber } from '../lib/formatters';
import { salesSummaryLabels } from '../lib/dashboard-formatters';
import type { Summary, Workspace } from '../dashboard';
import { attentionItems, type AttentionTone } from './attention';
import './dashboard-overview.css';

const shortcutTones: AttentionTone[] = ['emerald', 'blue', 'amber', 'violet', 'success', 'rose'];

function DashboardMetric({
  title,
  value,
  icon,
  path,
  tone,
}: {
  title: string;
  value: ReactNode;
  icon: string;
  path: string;
  tone: AttentionTone;
}) {
  return (
    <a href={path} className="dashboard-metric">
      <span className={`dashboard-badge dashboard-tone-${tone}`}>
        <Icon name={icon} />
      </span>
      <div>
        {title}
        <strong>{value}</strong>
      </div>
    </a>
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

export function DashboardOverview({
  workspace,
  updated,
  refresh,
}: {
  workspace: Workspace;
  updated: boolean;
  refresh: () => void;
}) {
  const { name, data } = workspace;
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
      tone: 'emerald' as const,
    },
    {
      title: 'طلبات اليوم',
      value: data.today?.orders === undefined ? undefined : formatNumber(data.today.orders),
      icon: 'orders',
      path: '/app/orders',
      tone: 'blue' as const,
    },
    {
      title: 'الوصفات بانتظار المراجعة',
      value: data.pendingPrescriptions === undefined ? undefined : formatNumber(data.pendingPrescriptions),
      icon: 'prescription',
      path: '/app/review#prescriptions',
      tone: 'violet' as const,
    },
    {
      title: 'العملاء النشطون',
      value: data.activeCustomers === undefined ? undefined : formatNumber(data.activeCustomers),
      icon: 'customers',
      path: '/app/customers',
      tone: 'amber' as const,
    },
  ].filter((m) => m.value !== undefined && can(m.path.split('#')[0] ?? m.path));
  const attention = attentionItems(data, pages);
  const inventory = can('/app/inventory') && data.inventory;
  const orders = can('/app/orders') && data.orders;
  return (
    <div id="overview" className="dashboard-overview">
      <div className="dashboard-notices" aria-live="polite">
        {updated && <Notice kind="success">تم تحديث بيانات الفرع</Notice>}
        {workspace.summaryStale && <Notice kind="loading">نعرض آخر مؤشرات غير تعريفية تم التحقق منها، ونعيد التحقق من بيانات الفرع الآن.</Notice>}
        {workspace.summaryRevalidate && !workspace.summaryStale && <Notice kind="loading">جارٍ تحديث بيانات الطلبات الحديثة من الخادم.</Notice>}
        {workspace.summaryRefreshFailed && <Notice kind="error">تعذّر تحديث الملخص. نعرض آخر مؤشرات محفوظة وقد لا تشمل أحدث التغييرات؛ استخدم زر التحديث للمحاولة مجددًا.</Notice>}
      </div>
      <section className="hero dashboard-hero" aria-label="ملخص الفرع">
        <span>
          <Icon name="calendar" />
          {formatDateTime(data.asOf, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        </span>
        <h1>مرحبًا، {name}</h1>
        <p>نظرة على نشاط {data.branchName}</p>
        <Button className="quiet refresh-control" icon="refresh" aria-label="تحديث البيانات" onClick={refresh} />
        <small>آخر تحديث {time(data.asOf)}</small>
      </section>
      {!!metrics.length && (
        <section className="metrics dashboard-metrics" aria-label="مؤشرات اليوم">
          {metrics.map((m) => (
            <DashboardMetric key={m.title} {...m} />
          ))}
        </section>
      )}
      {!!attention.length && (
        <section className="dashboard-tasks dashboard-attention" aria-label="ما يحتاج انتباهك الآن">
          <header className="dashboard-attention-head">
            <h2><Icon name="bell" />ما يحتاج انتباهك الآن</h2>
            <small>حسب صلاحياتك في {data.branchName}</small>
          </header>
          <div className="dashboard-attention-grid">
            {attention.map((item) => (
              <a
                href={item.path}
                key={item.key}
                className={`dashboard-attention-item dashboard-tone-${item.tone}`}
              >
                <span className="dashboard-badge" aria-hidden="true"><Icon name={item.icon} /></span>
                <span className="dashboard-attention-copy">
                  <strong>{item.label}</strong>
                  <small>{item.description}</small>
                </span>
                <bdi className="dashboard-attention-count">{formatNumber(item.count)}</bdi>
              </a>
            ))}
          </div>
        </section>
      )}
      <div className="columns dashboard-content">
        {orders && data.recentOrders && <Orders rows={data.recentOrders} />}
        {orders && !data.recentOrders && <Panel title="أحدث الطلبات" icon="orders">{workspace.summaryRefreshFailed ? <Notice kind="error">تعذّر تحديث سجل الطلبات. أعد المحاولة لعرض بياناته من الخادم.</Notice> : <div className="orders-skeleton ui-skeleton" role="status" aria-label="جارٍ جلب الطلبات الحديثة"><span /><span /><span /></div>}</Panel>}
        {inventory && <Inventory stock={inventory} />}
      </div>
      {!metrics.length && !attention.length && !inventory && (
        <p>لا توجد مؤشرات متاحة لهذا الحساب في الفرع النشط.</p>
      )}
      <section className="shortcuts dashboard-shortcuts" aria-label="اختصارات الأقسام">
        {quickActions.map((action, index) => (
          <a key={action.path} href={action.path}>
            <span className={`dashboard-badge dashboard-tone-${shortcutTones[index % shortcutTones.length]}`} aria-hidden="true">
              <Icon name={action.icon} />
            </span>
            <span>{action.label}</span>
          </a>
        ))}
      </section>
    </div>
  );
}
