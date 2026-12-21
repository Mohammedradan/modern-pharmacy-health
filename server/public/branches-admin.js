import { api, confirmDialog, icon, startWorkspace } from './platform-shell.js';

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

const state = { branches: [], activeBranchId: null };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tag(text, className = '') {
  return element('span', `tag ${className}`.trim(), text);
}

function button(label, className, onClick) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function buildDialog() {
  const dialog = element('dialog', 'form-dialog wide');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.append(element('h2', '', 'بيانات الفرع'));
  const grid = element('div', 'dialog-grid');
  const inputs = {};
  const fields = [
    { name: 'code', label: 'كود الفرع (أحرف إنجليزية)', required: true, placeholder: 'MAIN' },
    { name: 'name', label: 'اسم الفرع', required: true, minlength: 2 },
    { name: 'phone', label: 'الهاتف', type: 'tel' },
    { name: 'hoursText', label: 'ساعات العمل', placeholder: 'السبت – الخميس: 8 ص – 10 م' },
    { name: 'addressText', label: 'العنوان', full: true }
  ];
  for (const field of fields) {
    const wrap = element('div', field.full ? 'field full' : 'field');
    const label = element('label', '', field.label);
    label.htmlFor = `branch-${field.name}`;
    const input = document.createElement('input');
    input.type = 'text';
    input.id = `branch-${field.name}`;
    input.name = field.name;
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.required) input.required = true;
    if (field.minlength) input.minLength = field.minlength;
    inputs[field.name] = input;
    wrap.append(label, input);
    grid.append(wrap);
  }
  const checks = element('div');
  checks.style.display = 'flex';
  checks.style.gap = '18px';
  checks.style.flexWrap = 'wrap';
  for (const field of [
    { name: 'isActive', label: 'الفرع مفعّل' },
    { name: 'isDefault', label: 'الفرع الافتراضي للنظام' }
  ]) {
    const row = element('div', 'check-field');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = `branch-${field.name}`;
    input.name = field.name;
    const label = element('label', '', field.label);
    label.htmlFor = input.id;
    inputs[field.name] = input;
    row.append(input, label);
    checks.append(row);
  }
  form.append(grid, checks);
  const feedback = element('p', 'form-feedback');
  feedback.setAttribute('role', 'status');
  const actions = element('div', 'dialog-actions');
  const submit = element('button', 'primary', 'حفظ الفرع');
  submit.type = 'submit';
  const cancel = element('button', 'secondary', 'إلغاء');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  actions.append(submit, cancel);
  form.append(feedback, actions);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    feedback.textContent = '';
    try {
      const values = Object.fromEntries(Object.entries(inputs).map(([name, input]) =>
        [name, input.type === 'checkbox' ? input.checked : input.value.trim()]));
      await dialog._submit(values);
      dialog.close();
    } catch (error) {
      feedback.textContent = error.message || 'تعذر حفظ الفرع.';
      submit.disabled = false;
    }
  });
  dialog.append(form);
  document.body.append(dialog);
  return {
    open(values, submit) {
      feedback.textContent = '';
      submit && (dialog._submit = submit);
      for (const [name, input] of Object.entries(inputs)) {
        if (input.type === 'checkbox') input.checked = Boolean(values[name]);
        else input.value = values[name] ?? '';
      }
      dialog.showModal();
      inputs.code.focus();
    },
    close: () => dialog.close()
  };
}

function visibleBranches() {
  const query = ($('#branch-search')?.value || '').trim().toLocaleLowerCase();
  if (!query) return state.branches;
  return state.branches.filter(branch => [branch.name, branch.code, branch.phone, branch.addressText, branch.hoursText]
    .some(value => String(value || '').toLocaleLowerCase().includes(query)));
}

function render() {
  const root = $('#branches-table');
  const visible = visibleBranches();
  const count = $('#branch-count');
  if (count) count.textContent = visible.length === state.branches.length
    ? `${state.branches.length} فرع`
    : `${visible.length} من ${state.branches.length} فرع`;
  root.replaceChildren();
  if (!visible.length) {
    const empty = element('p', 'empty with-icon', state.branches.length ? 'لا توجد فروع مطابقة للبحث.' : 'لا توجد فروع.');
    empty.prepend(icon('branches'));
    root.append(empty);
    return;
  }
  const table = element('table', 'data-table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['الفرع', 'العنوان والهاتف', 'ساعات العمل', 'الأعضاء', 'الحالة', 'إجراءات']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  head.append(headRow);
  const body = document.createElement('tbody');
  for (const branch of visible) {
    const row = document.createElement('tr');

    const identity = document.createElement('td');
    identity.append(element('span', 'cell-main', `${branch.name} — ${branch.code}`));
    if (branch.isDefault) identity.append(tag('افتراضي', 'on'));

    const contact = document.createElement('td');
    contact.append(element('span', 'cell-sub', branch.addressText || 'بدون عنوان'));
    if (branch.phone) contact.append(element('bdi', 'cell-sub', branch.phone));

    const hours = document.createElement('td');
    hours.textContent = branch.hoursText || '—';

    const members = document.createElement('td');
    members.textContent = new Intl.NumberFormat('ar-YE-u-nu-latn').format(branch.memberCount);

    const status = document.createElement('td');
    status.append(tag(branch.isActive ? 'مفعّل' : 'معطّل', branch.isActive ? 'on' : 'off'));

    const actions = document.createElement('td');
    const rowActions = element('div', 'row-actions');
    rowActions.append(button('تعديل', 'secondary', () => openDialog(branch)));
    if (!branch.isDefault && branch.isActive) {
      rowActions.append(button('تعيين كافتراضي', 'ghost', () => setDefault(branch)));
    }
    if (branch.isActive && !branch.isDefault) {
      rowActions.append(button('تعطيل', 'danger', () => toggleActive(branch, false)));
    } else if (!branch.isActive) {
      rowActions.append(button('تفعيل', 'secondary', () => toggleActive(branch, true)));
    }
    actions.append(rowActions);
    row.append(identity, contact, hours, members, status, actions);
    body.append(row);
  }
  table.append(head, body);
  root.append(table);
}

async function loadBranches() {
  const data = await api.request('/admin/branches');
  state.branches = data.branches;
  render();
}

function openDialog(branch) {
  const values = branch ? {
    code: branch.code, name: branch.name, phone: branch.phone,
    hoursText: branch.hoursText, addressText: branch.addressText,
    isActive: branch.isActive, isDefault: branch.isDefault
  } : { code: '', name: '', phone: '', hoursText: '', addressText: '', isActive: true, isDefault: false };
  dialog.open(values, async payload => {
    if (branch) {
      await api.request(`/admin/branches/${encodeURIComponent(branch.id)}`, {
        method: 'PATCH', body: payload
      });
      setMessage('تم تحديث الفرع.');
    } else {
      await api.request('/admin/branches', { method: 'POST', body: payload });
      setMessage('تم إنشاء الفرع الجديد.');
    }
    await loadBranches();
  });
}

async function setDefault(branch) {
  if (!(await confirmDialog(`سيُعيَّن ${branch.name} كفرع افتراضي للنظام. هل تريد المتابعة؟`, { title: 'تعيين الفرع الافتراضي' }))) return;
  try {
    await api.request(`/admin/branches/${encodeURIComponent(branch.id)}`, {
      method: 'PATCH', body: { isDefault: true }
    });
    setMessage(`تم تعيين ${branch.name} كفرع افتراضي.`);
    await loadBranches();
  } catch (error) {
    setMessage(error.message || 'تعذر تعيين الفرع الافتراضي.', true);
  }
}

async function toggleActive(branch, isActive) {
  const warning = isActive
    ? `سيتم تفعيل ${branch.name}. هل تريد المتابعة؟`
    : `سيتم تعطيل ${branch.name}. سيفقد الأعضاء الوصول إلى هذا الفرع. هل تريد المتابعة؟`;
  if (!(await confirmDialog(warning, { title: 'تغيير حالة الفرع' }))) return;
  try {
    await api.request(`/admin/branches/${encodeURIComponent(branch.id)}`, {
      method: 'PATCH', body: { isActive }
    });
    setMessage(isActive ? `تم تفعيل ${branch.name}.` : `تم تعطيل ${branch.name}.`);
    await loadBranches();
  } catch (error) {
    setMessage(error.message || 'تعذر تغيير حالة الفرع.', true);
  }
}

let dialog;

startWorkspace(async () => {
  dialog = buildDialog();
  $('#create-branch').addEventListener('click', () => openDialog(null));
  $('#branch-search')?.addEventListener('input', () => render());
  $('#refresh-branches').addEventListener('click', () =>
    loadBranches().then(() => setMessage('تم تحديث قائمة الفروع.'))
      .catch(error => setMessage(error.message, true)));
  try {
    const context = await api.request('/admin/branch-context');
    state.activeBranchId = context.activeBranchId;
  } catch { state.activeBranchId = null; }
  await loadBranches();
}, { shell: 'admin' });
