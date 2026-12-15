import { api, startWorkspace } from './platform-shell.js';

const $ = selector => document.querySelector(selector);
const messageBox = $('#message');
let messageTimer;
function setMessage(text, isError = false) {
  // One toast recipe for every admin workspace: visible class + tone class;
  // the dark surface keeps white text legible for both success and error.
  messageBox.textContent = text;
  messageBox.className = 'message visible' + (isError ? ' error' : '');
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { messageBox.textContent = ''; messageBox.className = 'message'; }, 5000);
}

const fmt = n => new Intl.NumberFormat('ar-YE-u-nu-latn').format(Number(n || 0));
const fmtMoney = minor =>
  new Intl.NumberFormat('ar-YE-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .format(Number(minor || 0) / 100);

const STATUS_LABELS = {
  submitted: 'جديد', under_review: 'قيد المراجعة', accepted: 'مقبول', preparing: 'قيد التجهيز',
  ready: 'جاهز', dispatched: 'خرج للتوصيل', delivered: 'تم التسليم', rejected: 'مرفوض',
  cancelled: 'ملغي', delivery_failed: 'تعذر التسليم', needs_revalidation: 'يتطلب إعادة تحقق',
  draft: 'مسودة', posted: 'مرحّلة', pending: 'قيد الانتظار'
};

const TAB_PANELS = {
  sales: 'sales-panel', purchasing: 'purchasing-panel',
  inventory: 'inventory-panel', activity: 'activity-panel'
};

function activeTab() {
  const id = location.hash.slice(1);
  for (const [tab, panel] of Object.entries(TAB_PANELS)) {
    if (panel === id) return tab;
  }
  return 'sales';
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statStrip(cards) {
  const strip = element('div', 'stat-strip');
  for (const card of cards) {
    const box = element('div', `stat-card${card.tone ? ` ${card.tone}` : ''}`);
    box.append(element('span', '', card.label), element('strong', '', card.value));
    strip.append(box);
  }
  return strip;
}

function table(headers, rows, format = {}) {
  const wrap = element('div', 'data-table-wrap');
  const tableEl = element('table', 'data-table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of headers) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  head.append(headRow);
  const body = document.createElement('tbody');
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = headers.length;
    td.className = 'empty';
    td.textContent = 'لا توجد بيانات ضمن النطاق المحدد.';
    tr.append(td);
    body.append(tr);
  }
  for (const row of rows) {
    const tr = document.createElement('tr');
    row.forEach((value, index) => {
      const td = document.createElement('td');
      const kind = format[index];
      td.textContent = kind === 'money' ? fmtMoney(value)
        : kind === 'number' ? fmt(value)
        : String(value ?? '—');
      if (kind === 'money') td.style.fontWeight = '700';
      tr.append(td);
    });
    body.append(tr);
  }
  tableEl.append(head, body);
  wrap.append(tableEl);
  return wrap;
}

function block(title, node) {
  const section = element('div', 'report-block');
  section.append(element('h3', '', title), node);
  return section;
}

function renderSales(report) {
  const root = $('#sales-report');
  root.replaceChildren(
    statStrip([
      { label: 'عدد الطلبات', value: fmt(report.orders.count) },
      { label: 'قيمة الطلبات', value: fmtMoney(report.orders.valueMinor) },
      { label: 'مبيعات منشورة', value: fmtMoney(report.postedTotalMinor) },
      { label: 'عدد فواتير البيع', value: fmt(report.postedCount) }
    ])
  );
  const statusRows = Object.entries(report.orders.byStatus)
    .map(([status, count]) => [STATUS_LABELS[status] || status, count]);
  const distribution = table(['الحالة', 'العدد'], statusRows, [null, 'number']);
  if (report.orders.count > 0) {
    const rows = distribution.querySelectorAll('tbody tr');
    statusRows.forEach(([, count], index) => {
      const share = document.createElement('progress');
      share.className = 'status-share';
      share.max = report.orders.count;
      share.value = count;
      share.setAttribute('aria-hidden', 'true');
      rows[index].cells[1].append(share);
    });
  }
  root.append(block('الطلبات حسب الحالة', distribution));
  const salesRows = report.sales.map(row => [
    STATUS_LABELS[row.status] || row.status, row.count, row.totalMinor, row.discountMinor, row.taxMinor
  ]);
  root.append(block('المبيعات حسب الحالة',
    table(['الحالة', 'العدد', 'الإجمالي', 'الخصم', 'الضريبة'], salesRows,
      [null, 'number', 'money', 'money', 'money'])));
}

function renderPurchasing(report) {
  const root = $('#purchasing-report');
  root.replaceChildren(
    statStrip([
      { label: 'فواتير المشتريات', value: `${fmt(report.invoices.count)} · ${fmtMoney(report.invoices.totalMinor)}` },
      { label: 'مدفوعات الموردين', value: `${fmt(report.payments.count)} · ${fmtMoney(report.payments.totalMinor)}` },
      { label: 'مبالغ متأخرة', value: fmtMoney(report.invoices.overdueMinor),
        tone: Number(report.invoices.overdueMinor) > 0 ? 'critical' : '' },
      { label: 'فواتير متأخرة', value: fmt(report.invoices.overdueCount),
        tone: report.invoices.overdueCount > 0 ? 'warning' : '' }
    ])
  );
  const rows = report.suppliers.map(row => [
    row.code, row.name, row.invoiceMinor, row.paidMinor, row.returnMinor, row.balanceMinor
  ]);
  root.append(block('أرصدة الموردين (كل الفترات)',
    table(['الكود', 'المورد', 'فواتير', 'مدفوعات', 'مردودات', 'الرصيد'], rows,
      [null, null, 'money', 'money', 'money', 'money'])));
}

function renderInventory(report) {
  const root = $('#inventory-report');
  root.replaceChildren(
    statStrip([
      { label: `أصناف ≤ الحد (${fmt(report.thresholds.lowStockThreshold)})`, value: fmt(report.lowStock.length),
        tone: report.lowStock.length ? 'critical' : '' },
      { label: `تنتهي خلال ${fmt(report.thresholds.expiryAlertDays)} يوماً`, value: fmt(report.nearExpiry.length),
        tone: report.nearExpiry.length ? 'warning' : '' },
      { label: 'دفعات منتهية الصلاحية', value: fmt(report.expired.batchCount),
        tone: Number(report.expired.batchCount) ? 'critical' : '' },
      { label: 'كمية منتهية', value: fmt(report.expired.quantity) }
    ])
  );
  root.append(block('الأصناف المنخفضة',
    table(['الكود', 'الصنف', 'الوحدة', 'الكمية'],
      report.lowStock.map(row => [row.sku, row.name, row.unit, row.quantity]),
      [null, null, null, 'number'])));
  root.append(block('الدفعات القريبة من الانتهاء',
    table(['الكود', 'الصنف', 'الدفع', 'تاريخ الانتهاء', 'الكمية'],
      report.nearExpiry.map(row => [row.sku, row.name, row.batchNumber || '—', row.expiryDate, row.quantity]),
      [null, null, null, null, 'number'])));
}

function renderActivity(report) {
  const root = $('#activity-report');
  root.replaceChildren();
  root.append(block('الأصناف الأكثر طلباً',
    table(['الكود', 'الصنف', 'الكمية', 'عدد الطلبات', 'القيمة'],
      report.topProducts.map(row => [row.sku, row.name, row.quantity, row.orderCount, row.valueMinor]),
      [null, null, 'number', 'number', 'money'])));
  root.append(block('حالات التوصيل',
    table(['الحالة', 'الطريقة', 'العدد'],
      report.fulfillmentStatus.map(row => [
        STATUS_LABELS[row.status] || row.status,
        row.deliveryMethod === 'delivery' ? 'توصيل' : 'استلام', row.count
      ]),
      [null, null, 'number'])));
  root.append(block('نشاط مندوبو التوصيل',
    table(['المندوب', 'مهام مُسلّمة', 'مهام مُسندة'],
      report.couriers.map(row => [row.courierName, row.delivered, row.assigned]),
      [null, 'number', 'number'])));
  root.append(block('الطلبات اليومية',
    table(['اليوم', 'عدد الطلبات'],
      report.dailyOrders.map(row => [row.day, row.count]),
      [null, 'number'])));
}

const RENDERERS = { sales: renderSales, purchasing: renderPurchasing,
  inventory: renderInventory, activity: renderActivity };

function rangeParams() {
  return new URLSearchParams({
    from: $('#report-from').value, to: $('#report-to').value
  }).toString();
}

async function loadReports() {
  const query = rangeParams();
  const tabs = Object.keys(TAB_PANELS);
  const results = await Promise.all(tabs.map(tab =>
    api.request(`/admin/reports?tab=${tab}&${query}`)));
  for (const [index, tab] of tabs.entries()) {
    RENDERERS[tab](results[index].report);
  }
  const fmtDay = value => value ? new Intl.DateTimeFormat('ar-YE-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(value + 'T00:00:00')) : '—';
  $('#report-range-label').textContent = `من ${fmtDay($('#report-from').value)} إلى ${fmtDay($('#report-to').value)}`;
}

async function exportCsv() {
  const tab = activeTab();
  const blob = await api.request(`/admin/reports?tab=${tab}&${rangeParams()}&format=csv`, {
    responseType: 'blob'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `report-${tab}-${$('#report-from').value}-${$('#report-to').value}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  setMessage('تم تنزيل ملف CSV بترميز UTF-8 (يفتح العربية صحيحة).');
}

startWorkspace(async () => {
  const today = new Date();
  const from = new Date(today.getTime() - 29 * 86400000);
  $('#report-to').value = today.toISOString().slice(0, 10);
  $('#report-from').value = from.toISOString().slice(0, 10);

  try {
    const context = await api.request('/admin/branch-context');
    const branch = context.branches.find(item => item.id === context.activeBranchId);
    $('#report-branch').textContent = branch ? `${branch.name} — ${branch.code}` : 'الفرع الافتراضي';
  } catch {
    $('#report-branch').textContent = '—';
  }

  // Keep the URL hash in sync with the active tab so exports and prints
  // target the panel the user is looking at.
  for (const button of document.querySelectorAll('.view-tabs button')) {
    button.addEventListener('click', () => {
      const panel = button.getAttribute('aria-controls');
      if (panel && location.hash !== `#${panel}`) location.hash = panel;
    });
  }

  $('#apply-report').addEventListener('click', async () => {
    const button = $('#apply-report');
    button.disabled = true;
    try {
      await loadReports();
      setMessage('تم تحديث التقارير.');
    } catch (error) {
      setMessage(error.message || 'تعذر تحميل التقرير.', true);
    } finally {
      button.disabled = false;
    }
  });
  $('#export-csv').addEventListener('click', () =>
    exportCsv().catch(error => setMessage(error.message || 'تعذر التصدير.', true)));
  $('#print-report').addEventListener('click', () => window.print());

  await loadReports();
}, { shell: 'admin' });
