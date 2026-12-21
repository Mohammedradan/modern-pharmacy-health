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

const state = {
  branchId: null,
  roles: [],
  grants: {},
  canManageRoles: false,
  canManageStaff: false,
  canAssignRoles: false,
  canManageAccounts: false,
  staff: []
};

const ROLE_LABELS = {
  owner: 'مالك النظام', branch_manager: 'مدير الفرع', pharmacist: 'صيدلي',
  cashier: 'أمين الصندوق', inventory_officer: 'مسؤول المخزون', accountant: 'محاسب',
  courier: 'مندوب توصيل', support_agent: 'موظف الدعم', customer: 'عميل'
};
const roleLabel = code => ROLE_LABELS[code] || code;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tag(text, className = '') {
  return element('span', `tag ${className}`.trim(), text);
}

/* ---------- Generic dialog builder (no framework) ---------- */
function buildDialog({ title, fields, submitLabel, wide = false, onSubmit }) {
  const dialog = element('dialog', `form-dialog${wide ? ' wide' : ''}`);
  const form = document.createElement('form');
  form.method = 'dialog';
  form.append(element('h2', '', title));
  const grid = element('div', 'dialog-grid');
  const inputs = {};
  for (const field of fields) {
    if (field.type === 'check') {
      const row = element('div', 'check-field');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = `dlg-${field.name}`;
      input.checked = Boolean(field.value);
      const label = element('label', '', field.label);
      label.htmlFor = input.id;
      row.append(input, label);
      inputs[field.name] = input;
      form.append(row);
      continue;
    }
    const wrap = element('div', 'field');
    const label = element('label', '', field.label);
    label.htmlFor = `dlg-${field.name}`;
    let input;
    if (field.type === 'select') {
      input = document.createElement('select');
      for (const option of field.options) {
        const opt = document.createElement('option');
        opt.value = option.value;
        opt.textContent = option.label;
        input.append(opt);
      }
      if (field.value !== undefined) input.value = field.value;
    } else {
      input = document.createElement('input');
      input.type = field.type || 'text';
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.value !== undefined) input.value = field.value;
      if (field.minlength) input.minLength = field.minlength;
      if (field.autocomplete) input.autocomplete = field.autocomplete;
      if (field.required) input.required = true;
    }
    input.id = `dlg-${field.name}`;
    input.name = field.name;
    inputs[field.name] = input;
    wrap.append(label, input);
    grid.append(wrap);
  }
  if (grid.children.length) form.append(grid);
  const feedback = element('p', 'form-feedback');
  feedback.setAttribute('role', 'status');
  const actions = element('div', 'dialog-actions');
  const submit = element('button', 'primary', submitLabel);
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
    feedback.classList.remove('ok');
    try {
      await onSubmit(Object.fromEntries(
        Object.entries(inputs).map(([name, input]) =>
          [name, input.type === 'checkbox' ? input.checked : input.value.trim()])
      ), inputs);
      dialog.close();
    } catch (error) {
      feedback.textContent = error.message || 'تعذر حفظ البيانات.';
      submit.disabled = false;
    }
  });
  dialog.append(form);
  document.body.append(dialog);
  dialog.addEventListener('close', () => { submit.disabled = false; });
  return {
    open() {
      feedback.textContent = '';
      submit.disabled = false;
      dialog.showModal();
      dialog.querySelector('input, select')?.focus();
    },
    setValues(values) {
      for (const [name, value] of Object.entries(values)) {
        const input = inputs[name];
        if (!input) continue;
        if (input.type === 'checkbox') input.checked = Boolean(value);
        else input.value = value ?? '';
      }
    },
    inputs
  };
}

/* ---------- Staff table ---------- */
function renderStaff() {
  const root = $('#staff-table');
  root.replaceChildren();
  if (!state.staff.length) {
    root.append(element('p', 'empty with-icon', 'لا يوجد موظفون مطابقون للفلاتر الحالية.'));
    return;
  }
  const table = element('table', 'data-table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['الموظف', 'الأدوار', 'الحالة', 'إجراءات']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  head.append(headRow);
  const body = document.createElement('tbody');
  for (const member of state.staff) {
    const row = document.createElement('tr');

    const person = document.createElement('td');
    person.append(element('span', 'cell-main', member.displayName));
    const contactParts = [member.email, member.phone].filter(Boolean);
    if (contactParts.length) {
      const contact = element('span', 'cell-sub');
      contactParts.forEach((part, index) => {
        if (index) contact.append(document.createTextNode(' · '));
        contact.append(element('bdi', '', part));
      });
      person.append(contact);
    }
    if (member.userId === state.currentUserId) person.append(element('span', 'cell-sub', 'هذا هو حسابك'));

    const roles = document.createElement('td');
    if (member.roleCodes.length) {
      for (const code of member.roleCodes) roles.append(tag(roleLabel(code), 'role'));
    } else {
      roles.append(element('span', 'cell-sub', 'بدون دور'));
    }

    const status = document.createElement('td');
    status.append(tag(member.accountActive && member.memberActive ? 'نشط' : 'موقوف',
      member.accountActive && member.memberActive ? 'on' : 'off'));
    if (!member.accountActive) status.append(tag('الحساب معطّل', 'off'));
    else if (!member.memberActive) status.append(tag('العضوية موقوفة', 'warn'));

    const actions = document.createElement('td');
    const rowActions = element('div', 'row-actions');
    if (state.canManageStaff) {
      rowActions.append(button('تعديل', 'secondary', () => openEditDialog(member)));
      rowActions.append(button('كلمة المرور', 'secondary', () => openPasswordDialogFor(member)));
      const toggle = button(member.memberActive ? 'إيقاف العضوية' : 'تفعيل العضوية',
        member.memberActive ? 'danger' : 'secondary', () => toggleMembership(member));
      rowActions.append(toggle);
    }
    if (state.canManageAccounts && member.memberActive) {
      rowActions.append(button(member.accountActive ? 'تعطيل الحساب' : 'تفعيل الحساب',
        member.accountActive ? 'danger' : 'secondary', () => toggleAccount(member)));
    }
    if (state.canAssignRoles && member.memberActive) {
      rowActions.append(button('الأدوار', 'ghost', () => openRoleDialog(member)));
    }
    actions.append(rowActions);
    row.append(person, roles, status, actions);
    body.append(row);
  }
  table.append(head, body);
  root.append(table);
}

function button(label, className, onClick) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/* ---------- Actions ---------- */
async function loadStaff() {
  const params = new URLSearchParams();
  const search = $('#staff-search').value.trim();
  const role = $('#role-filter').value;
  const status = $('#status-filter').value;
  if (search) params.set('search', search);
  if (role) params.set('role', role);
  if (status) params.set('status', status);
  const query = params.toString();
  const data = await api.request('/admin/staff' + (query ? `?${query}` : ''));
  state.staff = data.staff;
  renderStaff();
}

let editDialog, passwordDialog, createDialog, roleDialog;

function openEditDialog(member) {
  editDialog.setValues({
    displayName: member.displayName, phone: member.phone || '', email: member.email || ''
  });
  editDialog._member = member;
  editDialog.open();
}

function openPasswordDialogFor(member) {
  passwordDialog.setValues({ password: '', confirmPassword: '' });
  passwordDialog._member = member;
  passwordDialog.open();
}

async function toggleMembership(member) {
  const warning = member.memberActive
    ? `سيتم إيقاف عضوية ${member.displayName} في الفرع؛ لن يتمكن من الوصول إلى بيانات الفرع. هل تريد المتابعة؟`
    : `سيتم تفعيل عضوية ${member.displayName} في الفرع. هل تريد المتابعة؟`;
  if (!(await confirmDialog(warning, { title: 'تغيير حالة العضوية' }))) return;
  try {
    await api.request(`/branches/${encodeURIComponent(state.branchId)}/users/${encodeURIComponent(member.userId)}/status`, {
      method: 'PATCH', body: { isActive: !member.memberActive }
    });
    setMessage(member.memberActive ? 'تم إيقاف عضوية الموظف في الفرع.' : 'تم تفعيل عضوية الموظف في الفرع.');
    await loadStaff();
  } catch (error) {
    setMessage(error.message || 'تعذر تغيير حالة العضوية.', true);
  }
}

async function toggleAccount(member) {
  const warning = member.accountActive
    ? `سيتم تعطيل الحساب الخاص بـ ${member.displayName} وإنهاء جلساته فوراً. هل تريد المتابعة؟`
    : `سيتم تفعيل حساب ${member.displayName}. هل تريد المتابعة؟`;
  if (!(await confirmDialog(warning, { title: 'تغيير حالة الحساب' }))) return;
  try {
    await api.request(`/users/${encodeURIComponent(member.userId)}/status`, {
      method: 'PATCH', body: { isActive: !member.accountActive }
    });
    setMessage(member.accountActive ? 'تم تعطيل حساب الموظف وإنهاء جلساته.' : 'تم تفعيل حساب الموظف.');
    await loadStaff();
  } catch (error) {
    setMessage(error.message || 'تعذر تغيير حالة الحساب.', true);
  }
}

function openRoleDialog(member) {
  roleDialog._member = member;
  roleDialog.render();
  roleDialog.open();
}

/* ---------- Roles matrix ---------- */
function renderRoleOptions() {
  const filter = $('#role-filter');
  const matrixSelect = $('#matrix-role');
  const createSelect = createDialog?.inputs?.roleCode;
  const assignable = state.roles.filter(role => role.code !== 'owner' && role.isActive);
  for (const select of [filter, matrixSelect]) {
    const current = select.value;
    while (select.options.length > 1) select.remove(1);
    for (const role of state.roles) {
      const option = document.createElement('option');
      option.value = role.code;
      option.textContent = roleLabel(role.code);
      select.append(option);
    }
    if ([...select.options].some(option => option.value === current)) select.value = current;
  }
  if (createSelect) {
    createSelect.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'بدون دور';
    createSelect.append(none);
    for (const role of assignable) {
      const option = document.createElement('option');
      option.value = role.code;
      option.textContent = roleLabel(role.code);
      createSelect.append(option);
    }
  }
}

function renderMatrix() {
  const root = $('#matrix-container');
  const roleCode = $('#matrix-role').value;
  const save = $('#save-matrix');
  save.hidden = !state.canManageRoles || !roleCode;
  $('#matrix-readonly').hidden = state.canManageRoles;
  if (!roleCode) {
    root.replaceChildren(element('p', 'empty', 'اختر دوراً لعرض مصفوفة الصلاحيات.'));
    return;
  }
  const granted = new Set(state.grants[roleCode] || []);
  const wrap = element('div', 'matrix-wrap');
  const table = element('table', 'data-table matrix-table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  const roleTh = document.createElement('th');
  roleTh.className = 'permission-col';
  roleTh.scope = 'col';
  roleTh.textContent = 'الصلاحية';
  const grantTh = document.createElement('th');
  grantTh.scope = 'col';
  grantTh.textContent = 'مسموحة';
  headRow.append(roleTh, grantTh);
  head.append(headRow);
  const body = document.createElement('tbody');
  const checkboxes = [];
  for (const permission of state.permissions) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.className = 'permission-cell';
    cell.append(element('span', 'cell-main', permission.code));
    cell.append(element('span', 'permission-desc', permission.description));
    const grantCell = document.createElement('td');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = granted.has(permission.code);
    checkbox.disabled = !state.canManageRoles;
    checkbox.dataset.permission = permission.code;
    if (roleCode === 'owner') checkbox.disabled = true;
    checkboxes.push(checkbox);
    const grantLabel = document.createElement('label');
    grantLabel.className = 'grant-label';
    grantLabel.append(checkbox);
    grantCell.append(grantLabel);
    row.append(cell, grantCell);
    body.append(row);
  }
  table.append(head, body);
  wrap.append(table);
  root.replaceChildren(wrap);
  save.onclick = async () => {
    save.disabled = true;
    $('#matrix-status').textContent = '';
    try {
      const permissionCodes = checkboxes.filter(box => box.checked).map(box => box.dataset.permission);
      await api.request(`/admin/roles-matrix/${encodeURIComponent(roleCode)}`, {
        method: 'PATCH', body: { permissionCodes }
      });
      state.grants[roleCode] = permissionCodes;
      $('#matrix-status').textContent = 'تم حفظ الصلاحيات وتسجيلها في سجل الرقابة.';
      setMessage(`تم تحديث صلاحيات دور ${roleLabel(roleCode)}.`);
    } catch (error) {
      $('#matrix-status').textContent = error.message || 'تعذر حفظ الصلاحيات.';
    } finally {
      save.disabled = false;
    }
  };
}

/* ---------- Bootstrap ---------- */
startWorkspace(async (user, pages) => {
  const permissions = new Set(user.permissions || []);
  state.currentUserId = user.id;
  state.canManageStaff = permissions.has('users.manage');
  state.canAssignRoles = permissions.has('roles.assign');
  state.canManageAccounts = permissions.has('users.account.manage');
  state.canManageRoles = permissions.has('roles.manage');

  $('#create-staff').hidden = !state.canManageStaff;

  const context = await api.request('/admin/branch-context');
  state.branchId = context.activeBranchId;

  if (permissions.has('roles.read') || state.canManageRoles) {
    try {
      const matrix = await api.request('/admin/roles-matrix');
      state.roles = matrix.roles;
      state.permissions = matrix.permissions;
      state.grants = matrix.grants;
      state.canManageRoles = state.canManageRoles || matrix.canManage;
      $('#role-filter-field').hidden = false;
      renderRoleOptions();
      renderMatrix();
    } catch {
      $('#matrix-panel').hidden = true;
    }
  }

  buildDialogs();
  renderRoleOptions();

  $('#matrix-role').addEventListener('change', renderMatrix);
  $('#search-staff').addEventListener('click', () => loadStaff().catch(error => setMessage(error.message, true)));
  $('#staff-search').addEventListener('keydown', event => {
    if (event.key === 'Enter') loadStaff().catch(error => setMessage(error.message, true));
  });
  $('#refresh-staff').addEventListener('click', () => loadStaff().then(() => setMessage('تم تحديث القائمة.')).catch(error => setMessage(error.message, true)));
  $('#create-staff').addEventListener('click', () => {
    createDialog.setValues({ displayName: '', phone: '', email: '', password: '', roleCode: '' });
    createDialog.open();
  });

  await loadStaff();
}, { shell: 'admin' });

function buildDialogs() {
  createDialog = buildDialog({
    title: 'موظف جديد في الفرع النشط',
    submitLabel: 'إنشاء الحساب',
    fields: [
      { name: 'displayName', label: 'الاسم الكامل', required: true, minlength: 2 },
      { name: 'phone', label: 'الهاتف', type: 'tel', placeholder: '7xxxxxxxx' },
      { name: 'email', label: 'البريد الإلكتروني', type: 'email' },
      { name: 'password', label: 'كلمة المرور (12 حرفاً على الأقل)', type: 'password', required: true, minlength: 12, autocomplete: 'new-password' },
      { name: 'roleCode', label: 'الدور', type: 'select', options: [{ value: '', label: 'بدون دور' }] }
    ],
    onSubmit: async values => {
      if (!values.phone && !values.email) throw new Error('أدخل رقم هاتف أو بريداً إلكترونياً.');
      await api.request('/admin/staff', { method: 'POST', body: values });
      setMessage('تم إنشاء حساب الموظف.');
      await loadStaff();
    }
  });

  editDialog = buildDialog({
    title: 'تعديل بيانات الموظف',
    submitLabel: 'حفظ التعديلات',
    fields: [
      { name: 'displayName', label: 'الاسم الكامل', required: true, minlength: 2 },
      { name: 'phone', label: 'الهاتف', type: 'tel' },
      { name: 'email', label: 'البريد الإلكتروني', type: 'email' }
    ],
    onSubmit: async values => {
      const member = editDialog._member;
      await api.request(`/admin/staff/${encodeURIComponent(member.userId)}`, {
        method: 'PATCH', body: values
      });
      setMessage('تم تحديث بيانات الموظف.');
      await loadStaff();
    }
  });

  passwordDialog = buildDialog({
    title: 'إعادة تعيين كلمة المرور',
    submitLabel: 'تعيين كلمة المرور الجديدة',
    fields: [
      { name: 'password', label: 'كلمة المرور الجديدة (12 حرفاً على الأقل)', type: 'password', required: true, minlength: 12, autocomplete: 'new-password' },
      { name: 'confirmPassword', label: 'تأكيد كلمة المرور', type: 'password', required: true, minlength: 12, autocomplete: 'new-password' }
    ],
    onSubmit: async values => {
      if (values.password !== values.confirmPassword) throw new Error('كلمتا المرور غير متطابقتين.');
      const member = passwordDialog._member;
      const result = await api.request(`/admin/staff/${encodeURIComponent(member.userId)}/password`, {
        method: 'POST', body: { password: values.password }
      });
      setMessage(`تم تعيين كلمة المرور الجديدة وإنهاء ${result.result.revokedSessions} جلسة سابقة.`);
      await loadStaff();
    }
  });

  roleDialog = buildDialog({
    title: 'إدارة أدوار الموظف',
    submitLabel: 'إسناد الدور',
    fields: [
      { name: 'roleCode', label: 'الدور', type: 'select', options: [{ value: '', label: 'اختر دوراً' }] }
    ],
    onSubmit: async values => {
      if (!values.roleCode) throw new Error('اختر دوراً لإسناده.');
      const member = roleDialog._member;
      await api.request(
        `/branches/${encodeURIComponent(state.branchId)}/users/${encodeURIComponent(member.userId)}/roles`,
        { method: 'POST', body: { action: 'assign', roleCode: values.roleCode } }
      );
      setMessage(`تم إسناد دور ${roleLabel(values.roleCode)}.`);
      await loadStaff();
      roleDialog.render();
    }
  });

  roleDialog.render = () => {
    const member = roleDialog._member;
    if (!member) return;
    const form = roleDialog.inputs.roleCode?.closest('form');
    let current = form.querySelector('.current-roles');
    if (!current) {
      current = element('div', 'current-roles');
      current.style.display = 'grid';
      current.style.gap = '8px';
      form.insertBefore(current, form.querySelector('.dialog-actions'));
    }
    current.replaceChildren(element('p', 'muted', 'الأدوار الحالية:'));
    const row = element('div');
    row.style.display = 'flex';
    row.style.flexWrap = 'wrap';
    row.style.gap = '6px';
    for (const code of member.roleCodes) {
      const chip = element('span', 'tag role', roleLabel(code));
      if (state.canAssignRoles) {
        const revoke = button('×', 'ghost', async () => {
          try {
            await api.request(
              `/branches/${encodeURIComponent(state.branchId)}/users/${encodeURIComponent(member.userId)}/roles`,
              { method: 'POST', body: { action: 'revoke', roleCode: code } }
            );
            setMessage(`تم سحب دور ${roleLabel(code)}.`);
            await loadStaff();
            roleDialog.render();
          } catch (error) {
            setMessage(error.message || 'تعذر سحب الدور.', true);
          }
        });
        revoke.style.minHeight = '24px';
        revoke.style.padding = '0 8px';
        chip.append(revoke);
      }
      row.append(chip);
    }
    if (!member.roleCodes.length) row.append(element('span', 'cell-sub', 'لا يوجد أدوار'));
    current.append(row);

    const select = roleDialog.inputs.roleCode;
    select.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'اختر دوراً';
    select.append(placeholder);
    for (const role of state.roles) {
      if (role.code === 'owner' || !role.isActive || member.roleCodes.includes(role.code)) continue;
      const option = document.createElement('option');
      option.value = role.code;
      option.textContent = roleLabel(role.code);
      select.append(option);
    }
    select.disabled = !state.canAssignRoles;
  };
}
