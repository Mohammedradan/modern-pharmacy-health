import { createPlatformApi } from './platform-api.js';

const api = createPlatformApi();
const state = { branches: [], branchId: '', customers: [], searchTimer: null };
const $ = selector => document.querySelector(selector);

function showMessage(text, isError = false) {
  const box = $('#message');
  box.textContent = text;
  box.className = 'message visible' + (isError ? ' error' : '');
  clearTimeout(showMessage.timer);
  showMessage.timer = setTimeout(() => { box.className = 'message'; }, 5000);
}

function showLogin(message = '') {
  $('#login-panel').hidden = false;
  $('#admin-panel').hidden = true;
  if (message) showMessage(message, true);
}

function showAdmin() {
  $('#login-panel').hidden = true;
  $('#admin-panel').hidden = false;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) :
    new Intl.DateTimeFormat('ar-YE', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

async function loadBranches() {
  const result = await api.request('/branches');
  state.branches = result.branches || [];
  const select = $('#branch-select');
  select.replaceChildren();
  for (const branch of state.branches) {
    const option = document.createElement('option');
    option.value = branch.id;
    option.textContent = branch.name + ' — ' + branch.code;
    select.append(option);
  }
  if (!state.branches.length) {
    state.branchId = '';
    $('#customers').textContent = 'لا توجد فروع لديك صلاحية إدارة حسابات العملاء فيها.';
    return;
  }
  const preferred = state.branches.find(branch => branch.isDefault) || state.branches[0];
  state.branchId = preferred.id;
  select.value = state.branchId;
  await loadCustomers();
}

async function loadCustomers(search = '') {
  if (!state.branchId) return;
  const query = '?limit=100' + (search.trim() ? '&search=' + encodeURIComponent(search.trim()) : '');
  const result = await api.request('/branches/' + encodeURIComponent(state.branchId) + '/customers' + query);
  state.customers = result.customers || [];
  renderCustomers();
}

function renderCustomers() {
  const container = $('#customers');
  container.replaceChildren();
  if (!state.customers.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا يوجد عملاء مطابقون في هذا الفرع.';
    container.append(empty);
    return;
  }
  for (const customer of state.customers) {
    const item = document.createElement('article');
    item.className = 'history-item';
    const title = document.createElement('strong');
    title.textContent = customer.displayName;
    const phone = document.createElement('p');
    phone.className = 'muted';
    phone.textContent = customer.phone || 'لا يوجد رقم هاتف مسجل';
    const status = document.createElement('p');
    status.className = 'muted';
    if (!customer.accountLinked) status.textContent = 'لا يوجد حساب مرتبط';
    else if (customer.needsActivation) status.textContent = 'الحساب مرتبط وينتظر تفعيل كلمة المرور';
    else status.textContent = 'الحساب مرتبط ومفعّل';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'primary';
    if (!customer.accountLinked) {
      button.textContent = 'إنشاء الحساب وربطه';
      button.disabled = !$('#verification-note').value.trim() || $('#verification-note').value.trim().length < 8;
      button.addEventListener('click', () => provisionAccount(customer, button));
    } else if (customer.needsActivation) {
      button.textContent = 'إصدار رمز تفعيل';
      button.addEventListener('click', () => issueEnrollment(customer, button));
    } else {
      button.textContent = 'مفعّل';
      button.disabled = true;
    }
    item.append(title, phone, status, button);
    container.append(item);
  }
}

function displayEnrollment(result) {
  $('#enrollment-panel').hidden = false;
  $('#enrollment-user-id').value = result.userId || '';
  $('#enrollment-token').value = result.enrollmentToken || '';
  $('#enrollment-expiry').textContent = result.expiresAt
    ? 'ينتهي الرمز في: ' + formatDate(result.expiresAt)
    : 'لم يصدر رمز تفعيل بعد. يمكنك إعادة المحاولة.';
  $('#enrollment-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function provisionAccount(customer, button) {
  const verificationNote = $('#verification-note').value.trim();
  if (verificationNote.length < 8) {
    showMessage('أدخل ملاحظة تحقق حضوري واضحة قبل إنشاء الحساب.', true);
    return;
  }
  button.disabled = true;
  try {
    const response = await api.request(
      '/branches/' + encodeURIComponent(state.branchId) + '/customers/' + encodeURIComponent(customer.id) + '/account-provision',
      { method: 'POST', body: { verificationNote } }
    );
    const result = response.result;
    if (result.enrollmentIssued) {
      displayEnrollment(result);
      showMessage('تم إنشاء الحساب وربطه وإصدار رمز التفعيل.');
    } else if (result.enrollmentPending) {
      $('#enrollment-panel').hidden = false;
      $('#enrollment-user-id').value = result.userId || '';
      $('#enrollment-token').value = '';
      $('#enrollment-expiry').textContent = 'الحساب مرتبط، لكن تعذر إصدار الرمز. استخدم زر إعادة إصدار الرمز.';
      showMessage('تم إنشاء الحساب وربطه؛ يحتاج إصدار رمز التفعيل إلى إعادة المحاولة.', true);
    } else {
      $('#enrollment-panel').hidden = true;
      showMessage('الحساب مرتبط ولديه كلمة مرور بالفعل.');
    }
    await loadCustomers($('#customer-search').value);
  } catch (error) {
    showMessage(error.message || 'تعذر إنشاء حساب العميل.', true);
  } finally {
    button.disabled = false;
  }
}

async function issueEnrollment(customer, button) {
  button.disabled = true;
  try {
    const response = await api.request(
      '/branches/' + encodeURIComponent(state.branchId) + '/customers/' + encodeURIComponent(customer.id) + '/credential-enrollment',
      { method: 'POST', body: {} }
    );
    displayEnrollment(response.result);
    showMessage('تم إصدار رمز تفعيل جديد وإبطال أي رمز سابق غير مستخدم.');
  } catch (error) {
    showMessage(error.message || 'تعذر إصدار رمز التفعيل.', true);
  } finally {
    button.disabled = false;
  }
}

async function activateStaff(user) {
  $('#operator-name').textContent = user.displayName || 'الموظف';
  showAdmin();
  await loadBranches();
}

async function startSession() {
  try {
    const session = await api.session();
    if (!session?.authenticated || !session.user) {
      showLogin();
      return;
    }
    await activateStaff(session.user);
  } catch {
    showLogin();
  }
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api.login(String(form.get('identifier') || '').trim(), String(form.get('password') || ''));
    const session = await api.session();
    if (!session?.authenticated || !session.user) throw new Error('تعذر إنشاء جلسة دخول.');
    await activateStaff(session.user);
    showMessage('تم تسجيل الدخول.');
  } catch (error) {
    showLogin(error.message || 'تعذر تسجيل الدخول أو لا تملك صلاحية إدارة الحسابات.');
  } finally {
    button.disabled = false;
  }
});

$('#logout-button').addEventListener('click', async () => {
  try {
    await api.logout();
    state.branches = [];
    state.customers = [];
    state.branchId = '';
    $('#enrollment-panel').hidden = true;
    showLogin('تم تسجيل الخروج.');
  } catch (error) {
    showMessage(error.message || 'تعذر تسجيل الخروج.', true);
  }
});

$('#branch-select').addEventListener('change', async event => {
  state.branchId = event.target.value;
  $('#enrollment-panel').hidden = true;
  await loadCustomers($('#customer-search').value);
});

$('#customer-search').addEventListener('input', () => {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => {
    loadCustomers($('#customer-search').value).catch(error => showMessage(error.message, true));
  }, 250);
});

$('#verification-note').addEventListener('input', () => renderCustomers());

$('#copy-user-id').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#enrollment-user-id').value); showMessage('تم نسخ معرّف الحساب.'); }
  catch { showMessage('تعذر النسخ؛ انسخ المعرّف يدوياً.', true); }
});
$('#copy-enrollment-token').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#enrollment-token').value); showMessage('تم نسخ رمز التفعيل.'); }
  catch { showMessage('تعذر النسخ؛ انسخ الرمز يدوياً.', true); }
});

startSession();
