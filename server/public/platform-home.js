import { api, icon, startWorkspace } from './platform-shell.js';
import { dashboard } from './platform-session.js';

const $ = selector => document.querySelector(selector);
const fmt = n => new Intl.NumberFormat('ar-YE').format(Number(n || 0));
const definitions = [
  ['orders', 'submitted', 'طلبات جديدة', '/operations.html?status=submitted', 'orders'],
  ['orders', 'underReview', 'طلبات قيد المراجعة', '/operations.html?status=under_review', 'orders'],
  ['inventory', 'lowStock', 'أصناف منخفضة المخزون', '/inventory.html', 'inventory'],
  ['inventory', 'nearExpiry', 'دفعات قريبة الانتهاء', '/inventory.html', 'calendar'],
  [null, 'pendingPrescriptions', 'وصفات بانتظار المراجعة', '/prescriptions.html', 'prescription'],
  [null, 'activeCustomers', 'حسابات عملاء نشطة', '/customer-account-admin.html', 'customers'],
  [null, 'openTickets', 'تذاكر دعم مفتوحة', '/staff-support.html', 'support']
];
function renderKpis(data, pages) {
  const root = $('#kpis'), allowed = new Set(pages.map(page => page.path));
  root.replaceChildren();
  for (const [group, key, title, href, glyph] of definitions) {
    if (!allowed.has(href.split('?')[0])) continue;
    if (group && !data[group] || !group && data[key] === undefined) continue;
    const value = group ? data[group][key] : data[key];
    const link = document.createElement('a'); link.className = 'kpi-card'; link.href = href;
    const label = document.createElement('span'); label.textContent = title;
    const number = document.createElement('strong'); number.textContent = fmt(value);
    link.append(icon(glyph), label, number); root.append(link);
  }
}
function renderOrders(orders = []) {
  const root = $('#recent-orders'); root.replaceChildren();
  if (!orders.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'لا توجد طلبات حديثة.'; root.append(empty); return; }
  const labels = { submitted: 'جديد', under_review: 'قيد المراجعة', accepted: 'مقبول', preparing: 'قيد التجهيز', ready: 'جاهز', dispatched: 'خرج للتوصيل', delivered: 'تم التسليم' };
  for (const order of orders) {
    const row = document.createElement('a'); row.className = 'recent-order'; row.href = '/operations.html';
    const name = document.createElement('strong'); name.textContent = order.orderNumber;
    const customer = document.createElement('span'); customer.textContent = order.name;
    const status = document.createElement('span'); status.className = 'status-chip'; status.textContent = labels[order.status] || 'قيد المتابعة';
    row.append(name, customer, status); root.append(row);
  }
}
startWorkspace(async (user, pages) => {
  $('#greeting').textContent = user.display_name;
  $('#today').textContent = new Intl.DateTimeFormat('ar-YE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  const shortcuts = $('#shortcuts');
  for (const page of pages) { if (page === dashboard) continue; const a = document.createElement('a'); a.href = page.path; a.className = 'shortcut'; a.append(icon(page.icon)); const title = document.createElement('strong'); title.textContent = page.label; const desc = document.createElement('span'); desc.textContent = page.description || ''; a.append(icon('arrow'), title, desc); shortcuts.append(a); }
  if (!pages.some(p => p.path === '/operations.html')) { const actions = document.querySelector('.quick-actions'); actions.hidden = true; }
  const data = await api.request('/dashboard');
  $('#branch-name').textContent = data.branchName;
  renderKpis(data, pages); renderOrders(data.recentOrders);
  if (data.inventory?.alerts?.length) {
    const root = $('#stock-alerts'); root.replaceChildren();
    for (const alert of data.inventory.alerts) { const li = document.createElement('li'); li.textContent = alert.name + ' — ' + (alert.kind === 'lowStock' ? 'المتاح ' + alert.quantity + ' ' + alert.unit : 'ينتهي ' + alert.expiryDate); root.append(li); }
  } else $('#stock-panel').hidden = true;
});
$('#refresh-dashboard')?.addEventListener('click', async event => { event.currentTarget.disabled = true; try { window.location.reload(); } finally { event.currentTarget.disabled = false; } });
