import { api, confirmDialog, startWorkspace } from './platform-shell.js';
import { installCustomerRegistrationAdmin } from './customer-registration-admin.js';

const $ = selector => document.querySelector(selector);
const state = {
  branches: [], branchId: '', customers: [], nextCursor: null, cursors: [null],
  pageIndex: 0, status: '', search: '', searchTimer: null, editingCustomer: null,
  selectedCustomer: null, detail: null, provisioningCustomer: null
};
const PAGE_SIZE = 50;
const route = (suffix = '') => `/branches/${encodeURIComponent(state.branchId)}/customers${suffix}`;

function errorMessage(error, fallback = 'تعذر تنفيذ العملية. حاول مجدداً.') {
  const code = String(error?.code || error?.message || '');
  const known = {
    NOT_FOUND: 'لم يتم العثور على المسار المطلوب. حدّث الصفحة، وإذا تكرر الخطأ أبلغ مسؤول النظام.',
    CUSTOMER_NOT_FOUND: 'العميل غير موجود في الفرع المحدد.',
    FORBIDDEN: 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.',
    BRANCH_FORBIDDEN: 'لا تملك صلاحية الوصول إلى هذا الفرع.',
    CSRF_REJECTED: 'انتهت صلاحية حماية الجلسة. أعد تسجيل الدخول.',
    CSRF_TOKEN_MISSING: 'انتهت حماية الجلسة. أعد تسجيل الدخول للمتابعة.',
    PHONE_IN_USE: 'رقم الهاتف مرتبط بحساب آخر. تحقق من بيانات العميل قبل المتابعة.',
    CREDENTIAL_ALREADY_EXISTS: 'لدى العميل كلمة مرور مفعّلة بالفعل.',
    ACTIVE_LINK_NOT_FOUND: 'لا يوجد ربط نشط لهذا الحساب في الفرع المحدد.',
    INVALID_STATUS: 'حالة الحساب المحددة غير صالحة.',
    INVALID_IDENTITY_REQUEST: 'تحقق من بيانات البحث أو حالة الحساب ثم أعد المحاولة.',
    INTERNAL_ERROR: 'حدث خطأ داخلي أثناء تنفيذ الطلب. حاول لاحقاً.',
    PLATFORM_UNAVAILABLE: 'خدمة المنصة غير متاحة حالياً. حاول بعد قليل.'
  };
  if (known[code]) return known[code];
  if (error?.status === 401) return 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.';
  if (error?.status === 403) return 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.';
  if (error?.status === 404) return 'لم يتم العثور على العميل أو المورد المطلوب.';
  if (error?.status === 409) return error.message && error.message !== code ? error.message : 'تعذر تنفيذ العملية بسبب تعارض في حالة الحساب.';
  if (error?.status === 0) return error.message || 'تعذر الاتصال بالخادم. تحقق من الاتصال وحاول مجدداً.';
  return error?.message && !/^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : fallback;
}
function showMessage(text, error = false) {
  const box = $('#message');
  box.textContent = text;
  box.className = 'message visible' + (error ? ' error' : '');
}
function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('ar-YE-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
function currentBranch() { return state.branches.find(branch => branch.id === state.branchId) || {}; }
function applyBranchPermissions() {
  const branch = currentBranch();
  $('#create-customer-toggle').hidden = !branch.canCreate;
  $('#create-customer-form').hidden = true;
}
function setLoading(loading) {
  $('#customers').setAttribute('aria-busy', String(loading));
  $('#ca-list-state').textContent = loading ? 'جارٍ التحديث…' : '';
}
function updateStats(stats = {}) {
  $('#kpi-total').textContent = Number(stats.total || 0).toLocaleString('ar-YE-u-nu-latn');
  $('#kpi-active').textContent = Number(stats.active || 0).toLocaleString('ar-YE-u-nu-latn');
  $('#kpi-attention').textContent = (Number(stats.suspended || 0) + Number(stats.pending || 0)).toLocaleString('ar-YE-u-nu-latn');
  $('#kpi-new').textContent = Number(stats.newLast30Days || 0).toLocaleString('ar-YE-u-nu-latn');
}
async function loadBranches() {
  const result = await api.request('/branches');
  state.branches = result.branches || [];
  const select = $('#branch-select');
  select.replaceChildren();
  for (const branch of state.branches) select.add(new Option(branch.name, branch.id));
  if (!state.branches.length) {
    const empty = document.createElement('p'); empty.className = 'ca-empty';
    empty.textContent = 'لا توجد فروع متاحة لحسابك بصلاحية إدارة حسابات العملاء.';
    $('#customers').replaceChildren(empty);
    updateStats({});
    return false;
  }
  const preferred = state.branches.find(branch => branch.isDefault) || state.branches[0];
  state.branchId = preferred.id;
  select.value = state.branchId;
  applyBranchPermissions();
  await loadCustomers({ reset: true });
  return true;
}
async function loadCustomers({ reset = false } = {}) {
  if (!state.branchId) return;
  if (reset) { state.cursors = [null]; state.pageIndex = 0; }
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (state.search.trim()) params.set('search', state.search.trim());
  if (state.status) params.set('status', state.status);
  const cursor = state.cursors[state.pageIndex];
  if (cursor) params.set('afterId', cursor);
  setLoading(true);
  try {
    const result = await api.request(route('?' + params.toString()));
    state.customers = result.customers || [];
    state.nextCursor = result.nextCursor || null;
    updateStats(result.stats || {});
    renderCustomers();
    $('#ca-result-count').textContent = `${state.customers.length.toLocaleString('ar-YE-u-nu-latn')} عميل في هذه الصفحة`;
    $('#ca-updated-at').textContent = 'آخر تحديث: ' + new Intl.DateTimeFormat('ar-YE-u-nu-latn', { timeStyle: 'short' }).format(new Date());
    $('#customers-page-label').textContent = 'الصفحة ' + (state.pageIndex + 1).toLocaleString('ar-YE-u-nu-latn');
    $('#customers-prev').disabled = state.pageIndex === 0;
    $('#customers-next').disabled = !state.nextCursor;
  } finally { setLoading(false); }
}
function makeButton(text, className, action) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = className; button.textContent = text;
  button.addEventListener('click', () => action(button));
  return button;
}
function statusLabel(status) {
  return ({ active: 'نشط', suspended: 'موقوف', pending: 'بانتظار التفعيل', unlinked: 'غير مرتبط' })[status] || 'غير محدد';
}
function renderCustomers() {
  const container = $('#customers');
  container.replaceChildren();
  if (!state.customers.length) {
    const empty = document.createElement('div'); empty.className = 'ca-empty';
    const title = document.createElement('strong'); title.textContent = 'لا توجد حسابات مطابقة';
    const hint = document.createElement('span'); hint.textContent = 'جرّب تغيير عبارة البحث أو حالة الحساب.';
    empty.append(title, hint); container.append(empty);
    return;
  }
  const table = document.createElement('table'); table.className = 'ca-table';
  const head = document.createElement('thead'), headRow = document.createElement('tr');
  for (const label of ['العميل', 'الحالة', 'الطلبات / آخر طلب', 'تاريخ التسجيل', 'الإجراءات']) {
    const th = document.createElement('th'); th.scope = 'col'; th.textContent = label; headRow.append(th);
  }
  head.append(headRow); table.append(head);
  const body = document.createElement('tbody');
  for (const customer of state.customers) {
    const row = document.createElement('tr');
    const identity = document.createElement('td'); identity.className = 'ca-customer-cell'; identity.dataset.label = 'العميل';
    const name = document.createElement('strong'); name.textContent = customer.displayName || 'عميل بدون اسم';
    const phone = document.createElement('bdi'); phone.className = 'ca-phone'; phone.dir = 'ltr'; phone.textContent = customer.phone || '—';
    identity.append(name, phone);
    if (customer.email) { const email = document.createElement('bdi'); email.className = 'ca-email'; email.dir = 'ltr'; email.textContent = customer.email; identity.append(email); }
    const status = document.createElement('td'); status.dataset.label = 'الحالة'; const badge = document.createElement('span');
    badge.className = 'ca-badge ca-badge-' + (customer.status || 'pending'); badge.textContent = statusLabel(customer.status); status.append(badge);
    const orders = document.createElement('td'); orders.dataset.label = 'الطلبات / آخر طلب'; const count = document.createElement('strong'); count.textContent = Number(customer.orderCount || 0).toLocaleString('ar-YE-u-nu-latn') + ' طلب';
    const last = document.createElement('small'); last.textContent = 'آخر طلب: ' + formatDate(customer.lastOrderAt); orders.append(count, last);
    const created = document.createElement('td'); created.dataset.label = 'تاريخ التسجيل'; created.textContent = formatDate(customer.createdAt);
    const actions = document.createElement('td'); actions.className = 'ca-actions'; actions.dataset.label = 'الإجراءات';
    actions.append(makeButton('التفاصيل', 'ca-action-link', () => openDetails(customer)));
    if (!customer.accountLinked && currentBranch().canCreate) actions.append(makeButton('إنشاء وربط', 'ca-action-secondary', () => openProvisionDialog(customer)));
    else if (customer.needsActivation && currentBranch().canCreate) actions.append(makeButton('إصدار تفعيل', 'ca-action-secondary', b => issueEnrollment(customer, b)));
    row.append(identity, status, orders, created, actions); body.append(row);
  }
  table.append(body); container.append(table);
}
async function openDetails(customer) {
  state.selectedCustomer = customer;
  $('#customer-detail-panel').hidden = false;
  document.body.classList.add('ca-drawer-open');
  $('#ca-detail-title').textContent = customer.displayName || 'تفاصيل العميل';
  const loading = document.createElement('p'); loading.className = 'muted';
  loading.textContent = 'جارٍ تحميل بيانات الحساب والعناوين والطلبات…';
  $('#ca-detail-content').replaceChildren(loading);
  $('#ca-detail-actions').replaceChildren();
  try {
    state.detail = await api.request(route('/' + encodeURIComponent(customer.id) + '/details'));
    renderDetails();
  } catch (error) {
    $('#ca-detail-content').textContent = errorMessage(error, 'تعذر تحميل تفاصيل العميل.');
  }
}
function detailSection(title, rows) {
  const section = document.createElement('section'); section.className = 'ca-detail-section';
  const heading = document.createElement('h3'); heading.textContent = title; section.append(heading);
  if (!rows.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'لا توجد بيانات مسجلة.'; section.append(empty); }
  for (const [label, value, ltr] of rows) {
    const item = document.createElement('div'); item.className = 'ca-detail-row';
    const key = document.createElement('span'); key.textContent = label;
    const val = document.createElement('strong'); val.textContent = value || '—'; if (ltr) val.dir = 'ltr';
    item.append(key, val); section.append(item);
  }
  return section;
}
function renderDetails() {
  const { customer, addresses = [], orders = [] } = state.detail;
  $('#ca-detail-title').textContent = customer.displayName || 'تفاصيل العميل';
  const content = $('#ca-detail-content'); content.replaceChildren();
  content.append(detailSection('بيانات الحساب', [
    ['الاسم', customer.displayName], ['الهاتف', customer.phone, true], ['البريد الإلكتروني', customer.email, true],
    ['الحالة', statusLabel(customer.status)], ['الفرع', customer.branchName], ['تاريخ التسجيل', formatDate(customer.createdAt)],
    ['آخر نشاط مسجل', formatDate(customer.lastLoginAt)], ['عدد الطلبات', String(customer.orderCount || 0)]
  ]));
  const addressSection = document.createElement('section'); addressSection.className = 'ca-detail-section';
  const addressTitle = document.createElement('h3'); addressTitle.textContent = 'عناوين العميل'; addressSection.append(addressTitle);
  if (!addresses.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'لا توجد عناوين محفوظة لهذا العميل.'; addressSection.append(empty); }
  for (const address of addresses) {
    const card = document.createElement('article'); card.className = 'ca-detail-card';
    const name = document.createElement('strong'); name.textContent = address.label || 'عنوان';
    const text = document.createElement('p'); text.textContent = [address.city, address.addressText, address.deliveryNotes].filter(Boolean).join(' — ');
    card.append(name, text); addressSection.append(card);
  }
  content.append(addressSection);
  const orderSection = document.createElement('section'); orderSection.className = 'ca-detail-section';
  const orderTitle = document.createElement('h3'); orderTitle.textContent = 'أحدث الطلبات'; orderSection.append(orderTitle);
  if (!orders.length) { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'لا توجد طلبات مسجلة في هذا الفرع.'; orderSection.append(empty); }
  for (const order of orders) {
    const card = document.createElement('article'); card.className = 'ca-detail-card';
    const name = document.createElement('strong'); name.textContent = order.orderNumber || order.id;
    const meta = document.createElement('p'); meta.textContent = `${order.status} · ${order.deliveryMethod === 'delivery' ? 'توصيل' : 'استلام'} · ${formatDate(order.submittedAt)}`;
    card.append(name, meta); orderSection.append(card);
  }
  content.append(orderSection);
  const actions = $('#ca-detail-actions'); actions.replaceChildren();
  if (currentBranch().canManageAccounts) {
    actions.append(makeButton('تعديل البيانات', 'ca-action-secondary', () => editCustomer(customer)));
    actions.append(makeButton(customer.status === 'suspended' ? 'إعادة تفعيل الحساب' : 'تعليق الحساب', 'ca-action-danger', b => setCustomerStatus(customer, customer.status === 'suspended', b)));
    actions.append(makeButton('إصدار رابط إعادة تعيين كلمة المرور', 'ca-action-secondary', b => resetPassword(customer, b)));
  }
}
function closeDetails() {
  $('#customer-detail-panel').hidden = true;
  document.body.classList.remove('ca-drawer-open');
  state.selectedCustomer = null; state.detail = null;
}
$('#close-customer-detail').addEventListener('click', closeDetails);
$('#close-customer-detail-button').addEventListener('click', closeDetails);
async function refreshData() {
  try { await loadCustomers({ reset: true }); showMessage('تم تحديث قائمة حسابات العملاء.'); }
  catch (error) { showMessage(errorMessage(error, 'تعذر تحديث قائمة العملاء.'), true); }
}
async function setCustomerStatus(customer, isActive, button) {
  const action = isActive ? 'إعادة تفعيل' : 'تعليق';
  if (!(await confirmDialog(`هل تريد ${action} حساب العميل «${customer.displayName}»؟ سيتم إنهاء الجلسات عند التعليق.`, { title: action + ' حساب العميل' }))) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await api.request(route('/' + encodeURIComponent(customer.id) + '/status'), { method: 'PATCH', body: { isActive } });
    showMessage(isActive ? 'تمت إعادة تفعيل حساب العميل.' : 'تم تعليق الحساب وإنهاء جلساته النشطة.');
    await loadCustomers();
    if (state.selectedCustomer?.id === customer.id) await openDetails(customer);
  } catch (error) { showMessage(errorMessage(error, 'تعذر تغيير حالة الحساب.'), true); button.disabled = false; }
  finally { button.removeAttribute('aria-busy'); }
}
function displayEnrollment(result, phone = '') {
  $('#enrollment-panel').hidden = false;
  $('#enrollment-user-id').value = result.userId || '';
  $('#enrollment-token').value = result.enrollmentToken || '';
  $('#enrollment-expiry').textContent = result.expiresAt ? 'ينتهي الرمز في: ' + formatDate(result.expiresAt) : 'لم يصدر رمز تفعيل بعد.';
  const link = new URL('/enroll.html', location.origin);
  if (result.userId) link.searchParams.set('userId', result.userId); else if (phone) link.searchParams.set('identifier', phone);
  link.searchParams.set('enrollmentToken', result.enrollmentToken || '');
  $('#activation-link').value = link.href;
  $('#enrollment-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function openProvisionDialog(customer) {
  state.provisioningCustomer = customer;
  $('#message').textContent = '';
  $('#message').className = 'message';
  $('#provision-account-form').reset();
  $('#provision-account-customer').textContent = customer.displayName || 'عميل بدون اسم';
  $('#provision-account-error').textContent = '';
  $('#verification-note').setCustomValidity('');
  $('#provision-account-dialog').showModal();
  $('#verification-note').focus();
}
$('#cancel-provision-account').addEventListener('click', () => $('#provision-account-dialog').close());
$('#provision-account-dialog').addEventListener('close', () => {
  state.provisioningCustomer = null;
  $('#provision-account-form').reset();
  $('#verification-note').setCustomValidity('');
  $('#provision-account-error').textContent = '';
});
$('#verification-note').addEventListener('input', event => {
  event.currentTarget.setCustomValidity('');
  $('#provision-account-error').textContent = '';
});
$('#provision-account-form').addEventListener('submit', async event => {
  event.preventDefault();
  const customer = state.provisioningCustomer;
  if (!customer) return;
  const noteField = $('#verification-note');
  const verificationNote = noteField.value.trim();
  if (verificationNote.length < 8) {
    noteField.setCustomValidity('أدخل ملاحظة تحقق حضوري لا تقل عن 8 أحرف.');
    noteField.reportValidity();
    return;
  }
  noteField.setCustomValidity('');
  const submitButton = $('#confirm-provision-account');
  const cancelButton = $('#cancel-provision-account');
  const feedback = $('#provision-account-error');
  submitButton.disabled = true;
  submitButton.setAttribute('aria-busy', 'true');
  cancelButton.disabled = true;
  feedback.textContent = '';
  let provisioned;
  try {
    const result = await api.request(route('/' + encodeURIComponent(customer.id) + '/account-provision'), {
      method: 'POST', body: { verificationNote }
    });
    provisioned = result.result;
  } catch (error) {
    feedback.textContent = errorMessage(error, 'تعذر إنشاء الحساب وربطه.');
    return;
  } finally {
    submitButton.disabled = false;
    submitButton.removeAttribute('aria-busy');
    cancelButton.disabled = false;
  }

  $('#provision-account-dialog').close();
  if (provisioned.enrollmentIssued) {
    displayEnrollment(provisioned, customer.phone || '');
    showMessage('تم إنشاء الحساب وإصدار رابط تفعيل لمرة واحدة.');
  } else if (provisioned.enrollmentPending) {
    showMessage('تم إنشاء الحساب وربطه، لكن تعذر إصدار رمز التفعيل. يمكنك إعادة إصداره من قائمة العملاء.', true);
  } else showMessage('تم ربط الحساب بنجاح.');
  try { await loadCustomers(); }
  catch (error) { showMessage(errorMessage(error, 'تم تنفيذ العملية، لكن تعذر تحديث قائمة العملاء.'), true); }
});
async function issueEnrollment(customer, button) {
  if (!(await confirmDialog(`إصدار رمز تفعيل جديد للعميل «${customer.displayName}»؟ سيُبطل الرمز السابق.`, { title: 'إصدار رمز تفعيل' }))) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const result = await api.request(route('/' + encodeURIComponent(customer.id) + '/credential-enrollment'), { method: 'POST', body: {} });
    displayEnrollment(result.result); showMessage('تم إصدار رمز تفعيل جديد وإبطال الرمز السابق.');
  } catch (error) { showMessage(errorMessage(error, 'تعذر إصدار رمز التفعيل.'), true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
}
async function resetPassword(customer, button) {
  if (!(await confirmDialog(`إصدار رابط إعادة تعيين كلمة المرور للعميل «${customer.displayName}»؟ سيتم إبطال جلساته الحالية.`, { title: 'إعادة تعيين كلمة المرور' }))) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const result = await api.request(route('/' + encodeURIComponent(customer.id) + '/password'), { method: 'POST', body: {} });
    displayEnrollment(result.result, customer.phone);
    showMessage('تم إصدار رابط إعادة تعيين لمرة واحدة وإنهاء الجلسات النشطة.');
    await loadCustomers();
  } catch (error) { showMessage(errorMessage(error, 'تعذر إصدار رابط إعادة التعيين.'), true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
}
function editCustomer(customer) {
  state.editingCustomer = customer;
  const form = $('#edit-customer-form');
  form.elements.displayName.value = customer.displayName || '';
  form.elements.phone.value = customer.phone || '';
  const select = $('#edit-customer-branch'); select.replaceChildren();
  for (const branch of state.branches) select.add(new Option(branch.name, branch.id));
  select.value = state.branchId;
  $('#edit-customer-dialog').showModal();
  $('#edit-customer-name').focus();
}
$('#cancel-edit-customer').addEventListener('click', () => $('#edit-customer-dialog').close());
$('#edit-customer-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('[type=submit]');
  const data = Object.fromEntries(new FormData(event.currentTarget));
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await api.request(route('/' + encodeURIComponent(state.editingCustomer.id)), { method: 'PATCH', body: data });
    $('#edit-customer-dialog').close();
    showMessage('تم تحديث بيانات العميل بنجاح.');
    await loadCustomers({ reset: true });
    if (state.selectedCustomer) await openDetails(state.customers.find(item => item.id === state.selectedCustomer.id) || state.editingCustomer);
  } catch (error) { showMessage(errorMessage(error, 'تعذر تحديث بيانات العميل.'), true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
});

$('#branch-select').addEventListener('change', async event => {
  state.branchId = event.target.value; $('#enrollment-panel').hidden = true; applyBranchPermissions();
  try { await loadCustomers({ reset: true }); }
  catch (error) { showMessage(errorMessage(error, 'تعذر تحميل عملاء الفرع.'), true); }
});
$('#customer-status-filter').addEventListener('change', event => {
  state.status = event.target.value; loadCustomers({ reset: true }).catch(error => showMessage(errorMessage(error), true));
});
$('#customer-search').addEventListener('input', () => {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => { state.search = $('#customer-search').value.trim(); loadCustomers({ reset: true }).catch(error => showMessage(errorMessage(error), true)); }, 300);
});
$('#reset-customer-filters').addEventListener('click', () => {
  $('#customer-search').value = ''; $('#customer-status-filter').value = '';
  state.search = ''; state.status = ''; loadCustomers({ reset: true }).catch(error => showMessage(errorMessage(error), true));
});
$('#refresh-customers').addEventListener('click', refreshData);
$('#customers-next').addEventListener('click', async () => {
  if (!state.nextCursor) return;
  state.cursors[state.pageIndex + 1] = state.nextCursor; state.pageIndex += 1;
  try { await loadCustomers(); } catch (error) { showMessage(errorMessage(error), true); }
});
$('#customers-prev').addEventListener('click', async () => {
  if (state.pageIndex <= 0) return;
  state.pageIndex -= 1;
  try { await loadCustomers(); } catch (error) { showMessage(errorMessage(error), true); }
});
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
async function exportCustomers() {
  const button = $('#export-customers'); button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const all = []; let afterId = null;
    do {
      const params = new URLSearchParams({ limit: '100' });
      if (state.search) params.set('search', state.search);
      if (state.status) params.set('status', state.status);
      if (afterId) params.set('afterId', afterId);
      const result = await api.request(route('?' + params.toString()));
      all.push(...(result.customers || [])); afterId = result.nextCursor || null;
    } while (afterId);
    const headers = ['الاسم','رقم الهاتف','البريد الإلكتروني','الحالة','عدد الطلبات','تاريخ التسجيل','آخر طلب'];
    const rows = all.map(item => [item.displayName,item.phone,item.email,statusLabel(item.status),item.orderCount,formatDate(item.createdAt),formatDate(item.lastOrderAt)]);
    const csv = '\uFEFF' + [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'customer-accounts.csv';
    document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    showMessage(`تم تصدير ${all.length.toLocaleString('ar-YE-u-nu-latn')} حساباً إلى ملف CSV.`);
  } catch (error) { showMessage(errorMessage(error, 'تعذر تصدير بيانات العملاء.'), true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
}
$('#export-customers').addEventListener('click', exportCustomers);
$('#copy-activation-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#activation-link').value); showMessage('تم نسخ رابط التفعيل.'); }
  catch { showMessage('تعذر النسخ؛ انسخ الرابط يدوياً.', true); }
});
$('#create-customer-toggle').addEventListener('click', () => {
  const form = $('#create-customer-form'); form.hidden = !form.hidden;
  if (!form.hidden) form.elements.displayName.focus();
});
$('#toggle-initial-password').addEventListener('click', event => {
  const slot = $('#initial-password-slot');
  if (slot.firstChild) { slot.replaceChildren(); event.currentTarget.textContent = 'تفعيل الحساب بكلمة مرور الآن'; return; }
  const label = document.createElement('label'); label.textContent = 'كلمة المرور الأولية (12 حرفاً على الأقل)';
  const input = document.createElement('input'); input.name = 'password'; input.type = 'password'; input.minLength = 12; input.autocomplete = 'new-password';
  label.append(input); slot.append(label); event.currentTarget.textContent = 'استخدام رابط تفعيل لمرة واحدة'; input.focus();
});
$('#cancel-create-customer').addEventListener('click', () => { $('#create-customer-form').hidden = true; });
$('#create-customer-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector('[type=submit]');
  const data = Object.fromEntries(new FormData(form));
  if (data.password && data.password.length < 12) return showMessage('كلمة المرور يجب أن تتكون من 12 حرفاً على الأقل.', true);
  if (!data.password) delete data.password;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const result = await api.request(route(), { method: 'POST', body: data });
    showMessage('تم إنشاء حساب العميل بنجاح.');
    if (result.result?.enrollmentToken) displayEnrollment(result.result);
    form.reset(); form.hidden = true; $('#initial-password-slot').replaceChildren();
    await loadCustomers({ reset: true });
  } catch (error) { showMessage(errorMessage(error, 'تعذر إنشاء حساب العميل.'), true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); }
});

startWorkspace(async user => {
  try {
    const ready = await loadBranches();
    if (ready) await installCustomerRegistrationAdmin(user, state.branches);
  } catch (error) {
    showMessage(errorMessage(error, 'تعذر تحميل إدارة حسابات العملاء.'), true);
    $('#customers').replaceChildren(Object.assign(document.createElement('p'), { className: 'ca-empty', textContent: errorMessage(error) }));
  }
}, { shell: 'admin' });
