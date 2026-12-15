import { api, icon, startWorkspace } from './platform-shell.js';
import { dashboard } from './platform-session.js';

const $ = selector => document.querySelector(selector);
const fmt = n => new Intl.NumberFormat('ar-YE-u-nu-latn').format(Number(n || 0));
const fmtMoney = minor =>
  new Intl.NumberFormat('ar-YE-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .format(Number(minor || 0) / 100);

const ORDER_LABELS = {
  submitted: 'جديد', under_review: 'قيد المراجعة', accepted: 'مقبول', preparing: 'قيد التجهيز',
  ready: 'جاهز', dispatched: 'خرج للتوصيل', delivered: 'تم التسليم', rejected: 'مرفوض',
  cancelled: 'ملغي', delivery_failed: 'تعذر التسليم', needs_revalidation: 'يتطلب إعادة تحقق'
};

// Eight balanced KPI cards (4 × 2 on wide screens). Each card is a real link
// into the workspace that already applies the matching server-side filter.
function kpiDefinitions() {
  return [
    { group: 'orders', key: 'submitted', title: 'طلبات جديدة', href: '/operations.html?status=submitted',
      glyph: 'orders', category: 'orders', tone: value => value > 0 ? 'fresh' : null },
    { group: 'orders', key: 'underReview', title: 'طلبات قيد المراجعة', href: '/operations.html?status=under_review',
      glyph: 'eye', category: 'orders', tone: value => value > 0 ? 'warning' : null },
    { group: 'today', key: 'orders', title: 'طلبات اليوم', href: '/operations.html',
      glyph: 'calendar', category: 'orders', tone: () => null },
    { group: 'today', key: 'salesTotalMinor', title: 'مبيعات اليوم', href: '/reports.html',
      glyph: 'reports', category: 'sales', tone: () => null, money: true },
    { group: 'inventory', key: 'lowStock', title: 'أصناف منخفضة المخزون', href: '/inventory.html',
      glyph: 'inventory', category: 'inventory', tone: value => value > 0 ? 'critical' : null },
    { group: 'inventory', key: 'nearExpiry', title: 'دفعات قريبة الانتهاء', href: '/inventory.html#batches',
      glyph: 'warning', category: 'inventory', tone: value => value > 0 ? 'warning' : null },
    { group: null, key: 'pendingPrescriptions', title: 'وصفات بانتظار المراجعة', href: '/prescriptions.html',
      glyph: 'prescription', category: 'service', tone: value => value > 0 ? 'warning' : null },
    { group: null, key: 'activeCustomers', title: 'عملاء نشطون', href: '/customer-account-admin.html',
      glyph: 'customers', category: 'service', tone: () => null },
    { group: null, key: 'openTickets', title: 'تذاكر دعم مفتوحة', href: '/staff-support.html',
      glyph: 'support', category: 'service', tone: value => value > 0 ? 'warning' : null }
  ];
}

function renderKpis(data, pages) {
  const root = $('#kpis');
  const allowed = new Set(pages.map(page => page.path));
  root.replaceChildren();
  let rendered = 0;
  for (const def of kpiDefinitions()) {
    if (!allowed.has(def.href.split('?')[0].split('#')[0])) continue;
    const value = def.group ? data[def.group]?.[def.key] : data[def.key];
    if (value === undefined || value === null) continue;
    const link = document.createElement('a');
    const tone = def.tone(Number(value));
    link.className = `kpi-card kpi-${def.category}` + (tone ? ` kpi-${tone}` : '');
    link.href = def.href;
    link.append(icon(def.glyph));
    const label = document.createElement('span');
    label.className = 'kpi-label';
    label.textContent = def.title;
    const number = document.createElement('strong');
    number.className = 'kpi-value';
    number.textContent = def.money ? fmtMoney(value) : fmt(value);
    link.append(label, number);
    root.append(link);
    rendered += 1;
  }
  root.hidden = rendered === 0;
}

function relativeTime(iso) {
  const stamp = Date.parse(iso);
  if (!Number.isFinite(stamp)) return '';
  const minutes = Math.max(0, Math.round((Date.now() - stamp) / 60000));
  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `منذ ${fmt(minutes)} د`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `منذ ${fmt(hours)} س`;
  return `منذ ${fmt(Math.round(hours / 24))} يوم`;
}

function renderOrders(data) {
  const root = $('#recent-orders');
  const orders = data.recentOrders;
  if (!data.orders || !orders) {
    root.closest('.panel').hidden = true;
    return;
  }
  root.replaceChildren();
  if (!orders.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا توجد طلبات حديثة.';
    root.append(empty);
    return;
  }
  const table = document.createElement('table');
  table.className = 'orders-mini-table';
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['الطلب', 'العميل', 'الحالة', 'الوقت', 'المبلغ', 'إجراء']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  head.append(headRow);
  const body = document.createElement('tbody');
  for (const order of orders) {
    const row = document.createElement('tr');
    const number = document.createElement('td');
    const numberLink = document.createElement('a');
    numberLink.href = '/operations.html';
    numberLink.textContent = order.orderNumber;
    number.append(numberLink);
    const customer = document.createElement('td');
    customer.textContent = order.name || '—';
    const status = document.createElement('td');
    const chip = document.createElement('span');
    chip.className = `status-chip status-${order.status}`;
    chip.textContent = ORDER_LABELS[order.status] || 'قيد المتابعة';
    status.append(chip);
    const time = document.createElement('td');
    const timeEl = document.createElement('time');
    timeEl.dateTime = order.submittedAt || '';
    timeEl.textContent = relativeTime(order.submittedAt);
    time.append(timeEl);
    const amount = document.createElement('td');
    amount.className = 'order-amount';
    amount.textContent = fmtMoney(order.totalMinor);
    const action = document.createElement('td');
    const open = document.createElement('a');
    open.className = 'text-link';
    open.href = '/operations.html';
    open.textContent = 'فتح';
    action.append(open);
    row.append(number, customer, status, time, amount, action);
    body.append(row);
  }
  table.append(head, body);
  const wrap = document.createElement('div');
  wrap.className = 'data-table-wrap';
  wrap.append(table);
  root.append(wrap);
}

function renderAlerts(data) {
  const panel = $('#alerts-panel');
  const list = $('#stock-alerts');
  const alerts = data.inventory?.alerts ?? [];
  const hasOrders = Boolean(data.today);
  if (!alerts.length && !hasOrders) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  list.replaceChildren();
  if (alerts.length) {
    for (const alert of alerts) {
      const li = document.createElement('li');
      li.className = alert.kind === 'lowStock' ? 'alert-critical' : 'alert-warning';
      li.textContent = alert.kind === 'lowStock'
        ? `${alert.name} — المتاح ${alert.quantity} ${alert.unit}`
        : `${alert.name} — ينتهي ${alert.expiryDate}`;
      const link = document.createElement('a');
      link.href = alert.kind === 'lowStock' ? '/inventory.html' : '/inventory.html#batches';
      link.textContent = ' ←';
      li.append(link);
      list.append(li);
    }
  } else {
    const li = document.createElement('li');
    li.className = 'alert-ok';
    li.textContent = 'لا توجد تنبيهات مخزون حرجة حالياً.';
    list.append(li);
  }

  const summary = $('#day-summary');
  summary.replaceChildren();
  if (hasOrders) {
    const chips = [
      ['طلبات اليوم', fmt(data.today.orders), '/operations.html'],
      ['مبيعات اليوم', fmtMoney(data.today.salesTotalMinor), '/reports.html'],
      ['مخزون منخفض', fmt(data.inventory?.lowStock ?? 0), '/inventory.html'],
      ['قريب الانتهاء', fmt(data.inventory?.nearExpiry ?? 0), '/inventory.html']
    ];
    for (const [label, value, href] of chips) {
      const chip = document.createElement('a');
      chip.className = 'summary-chip';
      chip.href = href;
      const chipLabel = document.createElement('span');
      chipLabel.textContent = label;
      const chipValue = document.createElement('strong');
      chipValue.textContent = value;
      chip.append(chipLabel, chipValue);
      summary.append(chip);
    }
    summary.hidden = false;
  }
}

function renderQuickActions(pages) {
  const root = $('#quick-actions');
  root.replaceChildren();
  const allowed = new Set(pages.map(page => page.path));
  const actions = [
    { label: 'إضافة منتج', href: '/catalog-browser.html#product-create-form', needs: '/catalog-browser.html' },
    { label: 'إضافة عميل', href: '/customer-account-admin.html', needs: '/customer-account-admin.html' },
    { label: 'مراجعة الطلبات ←', href: '/operations.html?status=submitted', needs: '/operations.html' },
    { label: 'استلام مشتريات ←', href: '/receiving.html', needs: '/receiving.html' },
    { label: 'التقارير والتحليلات ←', href: '/reports.html', needs: '/reports.html' },
    { label: 'سجل الرقابة ←', href: '/audit-logs.html', needs: '/audit-logs.html' }
  ];
  for (const action of actions) {
    if (!allowed.has(action.needs)) continue;
    const link = document.createElement('a');
    link.href = action.href;
    link.textContent = action.label;
    root.append(link);
  }
  root.hidden = !root.children.length;
}

startWorkspace(async (user, pages) => {
  $('#greeting').textContent = user.display_name;
  // Full date for desktop, and a one-line short date that the mobile density
  // layer shows in the compact title row (both come from the same clock).
  const now = new Date();
  $('#today .today-full').textContent = new Intl.DateTimeFormat('ar-YE-u-nu-latn', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  }).format(now);
  $('#today .today-short').textContent = new Intl.DateTimeFormat('ar-YE-u-nu-latn', {
    day: 'numeric', month: 'short', year: 'numeric'
  }).format(now);

  const shortcuts = $('#shortcuts');
  for (const page of pages) {
    if (page === dashboard) continue;
    const a = document.createElement('a');
    a.href = page.path;
    a.className = 'shortcut';
    a.append(icon(page.icon));
    const title = document.createElement('strong');
    title.textContent = page.label;
    const desc = document.createElement('span');
    desc.textContent = page.description || '';
    a.append(icon('arrow'), title, desc);
    shortcuts.append(a);
  }

  const data = await api.request('/dashboard');
  $('#branch-context').textContent = `الفرع النشط: ${data.branchName}`;
  renderKpis(data, pages);
  renderOrders(data);
  renderAlerts(data);
  renderQuickActions(pages);
}, { shell: 'admin' });
