import { api } from './platform-shell.js';

const $ = selector => document.querySelector(selector);
function friendlyError(error, fallback) {
  if (error?.code === 'NOT_FOUND') return 'تعذر الوصول إلى إعدادات التسجيل. تحقق من تحديث المنصة ثم أعد المحاولة.';
  if (error?.status === 401) return 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.';
  if (error?.status === 403) return 'لا تملك الصلاحية اللازمة لإدارة تسجيل العملاء.';
  if (error?.status === 0) return 'تعذر الاتصال بالخادم. تحقق من الاتصال وحاول مجدداً.';
  return error?.message && !/^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : fallback;
}
const modeLabels = {
  auto_approve: 'تفعيل تلقائي: يُنشأ الحساب ويُفعّل فور نجاح التسجيل.',
  manual_approval: 'موافقة يدوية: يبقى الحساب غير نشط حتى تراجعه الإدارة وتوافق عليه.',
  disabled: 'متوقف: لا يمكن استقبال طلبات تسجيل ذاتي جديدة.'
};
const modeNames = { auto_approve: 'تفعيل تلقائي', manual_approval: 'موافقة يدوية', disabled: 'متوقف' };
let branchId = '';
let registrations = [];

function message(text, error = false) {
  const box = $('#registration-admin-message');
  box.textContent = text;
  box.className = 'message visible' + (error ? ' error' : '');
}
function route(suffix = '') {
  return '/branches/' + encodeURIComponent(branchId) + suffix;
}
function button(text, cls, action) {
  const node = document.createElement('button');
  node.type = 'button'; node.className = cls; node.textContent = text;
  node.addEventListener('click', () => action(node));
  return node;
}
// Legacy /storefront/registration-settings remains available to direct identity-handler callers.
// This page uses /identity/customer-registration-settings because the API dispatcher reserves /storefront/* for the storefront handler.
async function loadMode() {
  const data = await api.request('/identity/customer-registration-settings');
  $('#registration-mode').value = data.mode;
  $('#registration-mode-help').textContent = modeLabels[data.mode] || '';
}
async function saveMode() {
  const select = $('#registration-mode'), save = $('#save-registration-mode');
  save.disabled = true;
  try {
    const result = await api.request('/identity/customer-registration-settings', {
      method: 'PATCH', body: { mode: select.value }
    });
    select.value = result.result.mode;
    $('#registration-mode-help').textContent = modeLabels[result.result.mode];
    message('تم حفظ وضع التسجيل الذاتي: ' + modeNames[result.result.mode] + '.');
  } catch (error) { message(friendlyError(error, 'تعذر حفظ إعداد التسجيل.'), true); }
  finally { save.disabled = false; }
}
async function loadQueue() {
  if (!branchId) return;
  const status = $('#registration-status-filter').value;
  const queue = await api.request(route('/customer-registrations?status=' + encodeURIComponent(status) + '&limit=100'));
  registrations = queue.requests || [];
  renderQueue();
}
function renderQueue() {
  const list = $('#registration-queue');
  list.replaceChildren();
  if (!registrations.length) {
    const empty = document.createElement('p');
    empty.className = 'empty'; empty.textContent = 'لا توجد طلبات تسجيل في هذه القائمة.';
    list.append(empty); return;
  }
  for (const item of registrations) {
    const card = document.createElement('article'); card.className = 'customer-card history-item';
    const heading = document.createElement('div'); heading.className = 'customer-card-heading';
    const identity = document.createElement('div');
    const name = document.createElement('strong'); name.textContent = item.displayName;
    const phone = document.createElement('bdi'); phone.className = 'customer-phone'; phone.textContent = item.phone || '—';
    identity.append(name, phone);
    const status = document.createElement('span'); status.className = 'account-status status-' + item.status;
    status.textContent = ({pending:'بانتظار المراجعة',approved:'مقبول',rejected:'مرفوض',cancelled:'ملغى'})[item.status] || item.status;
    heading.append(identity, status);
    const meta = document.createElement('p'); meta.className = 'muted customer-meta';
    meta.textContent = 'تاريخ الطلب: ' + (item.requestedAt ? new Intl.DateTimeFormat('ar-YE-u-nu-latn',{dateStyle:'medium',timeStyle:'short'}).format(new Date(item.requestedAt)) : '—') +
      (item.reviewNote ? ' · ملاحظة القرار: ' + item.reviewNote : '');
    card.append(heading, meta);
    const actions = document.createElement('div'); actions.className = 'customer-actions';
    if (item.status === 'pending') {
      actions.append(button('موافقة', 'primary', node => decide(item, 'approve', node)));
      actions.append(button('رفض', 'danger-button', node => decide(item, 'reject', node)));
    } else if (item.status === 'approved') {
      const active = item.isActive === true || item.isActive === 1;
      actions.append(button(active ? 'تعليق الحساب' : 'إعادة تفعيل الحساب', active ? 'danger-button' : 'secondary',
        node => setAccountStatus(item, !active, node)));
    }
    if (actions.childElementCount) card.append(actions);
    list.append(card);
  }
}
async function decide(item, decision, node) {
  const note = $('#registration-review-note').value.trim();
  if (note.length < 8) return message('أدخل ملاحظة مراجعة لا تقل عن 8 أحرف قبل اتخاذ القرار.', true);
  node.disabled = true;
  try {
    await api.request(route('/customer-registrations/' + encodeURIComponent(item.registrationId) + '/decision'), {
      method: 'POST', body: { decision, note }
    });
    message(decision === 'approve' ? 'تمت الموافقة وتفعيل حساب العميل.' : 'تم رفض الطلب وإبطال أي جلسات مرتبطة به.');
    await loadQueue();
  } catch (error) { message(friendlyError(error, 'تعذر اتخاذ قرار التسجيل.'), true); node.disabled = false; }
}
async function setAccountStatus(item, isActive, node) {
  const note = $('#registration-review-note').value.trim();
  if (note.length < 8) return message('أدخل سبباً لا يقل عن 8 أحرف لتغيير حالة الحساب.', true);
  node.disabled = true;
  try {
    await api.request(route('/customers/' + encodeURIComponent(item.customerId) + '/account-status'), {
      method: 'PATCH', body: { isActive, note }
    });
    message(isActive ? 'تمت إعادة تفعيل حساب العميل.' : 'تم تعليق حساب العميل وإنهاء جلساته النشطة.');
    await loadQueue();
  } catch (error) { message(friendlyError(error, 'تعذر تغيير حالة الحساب.'), true); node.disabled = false; }
}
export async function installCustomerRegistrationAdmin(user, branches) {
  branchId = $('#branch-select').value;
  const canManageMode = (user.roles || []).includes('owner') || (user.permissions || []).includes('branches.manage');
  $('#registration-settings-panel').hidden = !canManageMode;
  $('#registration-queue-panel').hidden = !branches.some(branch => branch.id === branchId);
  if (canManageMode) await loadMode();
  if (!$('#registration-queue-panel').hidden) await loadQueue();
  $('#save-registration-mode').addEventListener('click', saveMode);
  $('#registration-status-filter').addEventListener('change', () => loadQueue().catch(error => message(friendlyError(error, 'تعذر تحميل طلبات التسجيل.'), true)));
  $('#registration-review-note').addEventListener('input', () => {});
  $('#branch-select').addEventListener('change', async event => {
    branchId = event.target.value;
    $('#registration-queue-panel').hidden = !branches.some(branch => branch.id === branchId);
    if (!$('#registration-queue-panel').hidden) await loadQueue();
  });
}
