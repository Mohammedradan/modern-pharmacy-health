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
  messageTimer = setTimeout(() => { messageBox.textContent = ''; messageBox.className = 'message'; }, 4500);
}

const ACTION_LABELS = {
  'auth.login': 'تسجيل دخول', 'auth.logout': 'تسجيل خروج',
  'auth.enrollment.complete': 'اكتمال تفعيل الحساب',
  'auth.credential.changed': 'تغيير كلمة مرور',
  'staff.created': 'إنشاء موظف', 'staff.updated': 'تعديل موظف',
  'staff.password_reset': 'إعادة تعيين كلمة مرور',
  'user.role.assigned': 'إسناد دور', 'user.role.revoked': 'سحب دور',
  'branch.member.added': 'إضافة عضو فرع', 'branch.member.deactivated': 'إيقاف عضوية',
  'branch.member.reactivated': 'تفعيل عضوية',
  'user.account.deactivated': 'تعطيل حساب', 'user.account.reactivated': 'تفعيل حساب',
  'branch.created': 'إنشاء فرع', 'branch.updated': 'تعديل فرع',
  'settings.updated': 'تعديل إعدادات',
  'role.permissions.updated': 'تعديل صلاحيات دور',
  'user.branch_context.changed': 'تغيير الفرع النشط',
  'order.submitted': 'طلب جديد', 'order.status.changed': 'تغيير حالة طلب',
  'catalog.price.changed': 'تعديل سعر', 'inventory.adjustment.posted': 'تسوية مخزون',
  'storefront.settings.updated': 'تعديل إعدادات المتجر',
  'customer.registration.mode_changed': 'تغيير وضع التسجيل'
};

const state = { events: [], nextCursor: null, actionOptions: new Set() };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function detailCell(before, after, reason) {
  const wrap = element('div', 'audit-diff');
  if (reason) wrap.append(element('div', '', `السبب: ${reason}`));
  if (before) wrap.append(element('div', '', `قبل: ${JSON.stringify(before)}`));
  if (after) wrap.append(element('div', '', `بعد: ${JSON.stringify(after)}`));
  if (!before && !after && !reason) wrap.append(element('span', 'cell-sub', '—'));
  const box = element('div', 'audit-detail');
  for (const child of [...wrap.children]) box.append(child);
  return box;
}

function render(append = false) {
  const root = $('#audit-table');
  if (!append) root.replaceChildren();
  if (!state.events.length && !append) {
    root.append(element('p', 'empty with-icon', 'لا توجد سجلات مطابقة للتصفية الحالية.'));
  }
  let table = root.querySelector('table');
  if (!table) {
    table = element('table', 'data-table');
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const title of ['الوقت', 'المستخدم', 'الإجراء', 'السجل', 'التفاصيل']) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = title;
      headRow.append(th);
    }
    head.append(headRow);
    const body = document.createElement('tbody');
    body.id = 'audit-body';
    table.append(head, body);
    root.append(table);
  }
  const body = table.querySelector('#audit-body');
  const events = append ? state.events.slice(body.children.length) : state.events;
  for (const event of events) {
    const row = document.createElement('tr');

    const when = document.createElement('td');
    const time = document.createElement('time');
    time.dateTime = event.occurredAt;
    time.textContent = new Intl.DateTimeFormat('ar-YE-u-nu-latn', {
      dateStyle: 'short', timeStyle: 'medium'
    }).format(new Date(event.occurredAt));
    when.append(time);

    const actor = document.createElement('td');
    actor.append(element('span', 'cell-main', event.actorName || 'النظام'));
    if (event.branchName) actor.append(element('span', 'cell-sub', event.branchName));

    const action = document.createElement('td');
    action.append(element('span', 'tag', ACTION_LABELS[event.action] || event.action));
    action.append(element('span', 'cell-sub', event.action));

    const entity = document.createElement('td');
    entity.append(element('span', 'cell-main', event.entityType));
    entity.append(element('span', 'cell-sub', event.entityId.slice(0, 18)));

    const details = document.createElement('td');
    details.append(detailCell(event.before, event.after, event.reason));

    row.append(when, actor, action, entity, details);
    body.append(row);
  }
  $('#audit-count').textContent = `${new Intl.NumberFormat('ar-YE-u-nu-latn').format(state.events.length)} سجلاً`;
  $('#load-more-audit').hidden = !state.nextCursor;
}

function filterParams(extra = {}) {
  const params = new URLSearchParams();
  const action = $('#audit-action').value;
  const actor = $('#audit-actor').value.trim();
  const entityType = $('#audit-entity').value.trim();
  const from = $('#audit-from').value;
  const to = $('#audit-to').value;
  if (action) params.set('action', action);
  if (actor) params.set('actor', actor);
  if (entityType) params.set('entityType', entityType);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return params.toString();
}

async function loadAudit({ append = false } = {}) {
  const cursor = append ? state.nextCursor : null;
  const query = filterParams(cursor ? { after: cursor } : {});
  const data = await api.request('/admin/audit-logs' + (query ? `?${query}` : ''));
  state.events = append ? [...state.events, ...data.events] : data.events;
  state.nextCursor = data.nextCursor;
  for (const event of state.events) state.actionOptions.add(event.action);
  refreshActionOptions();
  render(append);
}

function refreshActionOptions() {
  const select = $('#audit-action');
  const current = select.value;
  while (select.options.length > 1) select.remove(1);
  for (const action of [...state.actionOptions].sort()) {
    const option = document.createElement('option');
    option.value = action;
    option.textContent = `${ACTION_LABELS[action] || action} (${action})`;
    select.append(option);
  }
  if ([...select.options].some(option => option.value === current)) select.value = current;
}

startWorkspace(async () => {
  $('#apply-audit').addEventListener('click', () =>
    loadAudit().catch(error => setMessage(error.message || 'تعذر تحميل السجل.', true)));
  $('#refresh-audit').addEventListener('click', () =>
    loadAudit().then(() => setMessage('تم تحديث السجل.'))
      .catch(error => setMessage(error.message, true)));
  $('#load-more-audit').addEventListener('click', () =>
    loadAudit({ append: true }).catch(error => setMessage(error.message, true)));
  $('#print-audit').addEventListener('click', () => window.print());
  $('#audit-actor').addEventListener('keydown', event => {
    if (event.key === 'Enter') loadAudit().catch(error => setMessage(error.message, true));
  });

  await loadAudit();
}, { shell: 'admin' });
