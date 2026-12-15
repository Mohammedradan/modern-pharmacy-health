import { api, icon, startWorkspace } from './platform-shell.js';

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

const STATUS_LABELS = { pending: 'بانتظار الاعتماد', approved: 'معتمدة', suspended: 'موقوفة', rejected: 'مرفوضة' };

const state = { profiles: [], filter: 'all', category: '', search: '' };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function renderSummary(data) {
  const root = $('#entities-summary');
  root.replaceChildren();
  const byStatus = data.byStatus || {};
  const cards = [
    { key: 'total', label: 'إجمالي الجهات', value: data.total ?? 0 },
    { key: 'pending', label: 'بانتظار الاعتماد', value: byStatus.pending ?? 0 },
    { key: 'approved', label: 'معتمدة', value: byStatus.approved ?? 0 },
    { key: 'suspended', label: 'موقوفة', value: byStatus.suspended ?? 0 },
    { key: 'rejected', label: 'مرفوضة', value: byStatus.rejected ?? 0 }
  ];
  for (const card of cards) {
    const el = element('div', 'summary-card');
    el.dataset.key = card.key;
    el.append(element('span', 'summary-label', card.label), element('strong', 'summary-value', String(card.value)));
    root.append(el);
  }
}

function openDecisionDialog(profile, decision) {
  const dialog = element('dialog', 'form-dialog');
  const form = document.createElement('form');
  form.method = 'dialog';
  const titles = {
    approve: 'اعتماد الجهة',
    reject: 'رفض الجهة',
    suspend: 'تعليق الجهة',
    reactivate: 'إعادة تفعيل الجهة'
  };
  form.append(element('h2', '', titles[decision] || 'قرار إدارة'));
  form.append(element('p', 'muted', `${profile.businessName} — ${STATUS_LABELS[profile.status] || profile.status}`));
  const wrap = element('div', 'field full');
  const label = element('label', '', decision === 'reactivate' ? 'ملاحظة اختيارية' : 'ملاحظة القرار (8 أحرف على الأقل)');
  label.htmlFor = 'decision-note';
  const note = document.createElement('textarea');
  note.id = 'decision-note';
  note.name = 'note';
  note.rows = 3;
  note.maxLength = 500;
  note.required = decision !== 'reactivate';
  note.minLength = 8;
  wrap.append(label, note);
  form.append(wrap);
  const feedback = element('p', 'form-feedback');
  feedback.setAttribute('role', 'status');
  const actions = element('div', 'dialog-actions');
  const submit = element('button', 'primary', decision === 'approve' ? 'اعتماد الجهة' : decision === 'reject' ? 'رفض الجهة' : decision === 'suspend' ? 'تعليق الجهة' : 'إعادة التفعيل');
  submit.type = 'submit';
  const cancel = element('button', 'secondary', 'إلغاء');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  actions.append(submit, cancel);
  form.append(feedback, actions);
  dialog.append(form);
  document.body.append(dialog);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const noteText = note.value.trim();
    if (decision !== 'reactivate' && noteText.length < 8) {
      feedback.textContent = 'ملاحظة القرار يجب ألا تقل عن 8 أحرف.';
      return;
    }
    submit.disabled = true;
    try {
      await api.request(`/admin/entities/${encodeURIComponent(profile.profileId)}`, {
        method: 'PATCH',
        body: { decision, note: noteText }
      });
      dialog.close();
      setMessage('تم حفظ قرار الإدارة بنجاح.');
      await loadProfiles();
    } catch (error) {
      feedback.textContent = error.message || 'تعذّر حفظ القرار.';
      submit.disabled = false;
    }
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
  setTimeout(() => note.focus(), 0);
}

function renderRow(profile) {
  const row = element('tr');
  const name = element('td', '');
  name.append(element('strong', '', profile.businessName));
  name.append(element('small', 'muted', profile.categoryName));
  const owner = element('td', '');
  owner.append(element('span', '', profile.ownerName || '—'));
  owner.append(element('small', 'muted', profile.phone || ''));
  const status = element('td', '');
  const chip = element('span', `badge status-${profile.status}`);
  chip.textContent = STATUS_LABELS[profile.status] || profile.status;
  status.append(chip);
  const offers = element('td', 'numeric');
  offers.append(document.createTextNode(`${profile.offersCount ?? 0} (${profile.publishedOffersCount ?? 0} منشورة)`));
  const actions = element('td', 'table-actions');
  if (profile.status === 'pending') {
    actions.append(button('اعتماد', 'primary', () => openDecisionDialog(profile, 'approve')));
    actions.append(button('رفض', 'danger', () => openDecisionDialog(profile, 'reject')));
  }
  if (profile.status === 'approved') {
    actions.append(button('تعليق', 'warning', () => openDecisionDialog(profile, 'suspend')));
  }
  if (profile.status === 'suspended') {
    actions.append(button('إعادة تفعيل', 'primary', () => openDecisionDialog(profile, 'reactivate')));
  }
  if (profile.status === 'rejected') {
    actions.append(element('span', 'muted', 'مرفوضة نهائياً'));
  }
  row.append(name, owner, status, offers, actions);
  return row;
}

function renderTable() {
  const root = $('#entities-table');
  const search = state.search.toLowerCase();
  const filtered = state.profiles.filter(profile => {
    if (state.category && profile.categoryCode !== state.category) return false;
    if (search) {
      const haystack = `${profile.businessName} ${profile.ownerName || ''} ${profile.phone || ''} ${profile.categoryName}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
  root.replaceChildren();
  if (!filtered.length) {
    root.append(element('p', 'empty with-icon', 'لا توجد جهات مطابقة للتصفية الحالية.'));
    return;
  }
  const table = element('table', 'data-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['الجهة', 'المالك/الهاتف', 'الحالة', 'العروض', 'الإجراء']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement('tbody');
  for (const profile of filtered) tbody.append(renderRow(profile));
  table.append(tbody);
  root.append(table);
}

async function loadProfiles() {
  const data = await api.request(`/admin/entities?status=${encodeURIComponent(state.filter)}&limit=200`);
  state.profiles = data.profiles || [];
  renderSummary(data);
  const select = $('#entity-category-filter');
  const current = state.category;
  const categories = new Map();
  for (const profile of data.profiles) categories.set(profile.categoryCode, profile.categoryName);
  select.replaceChildren(new Option('كل الفئات', ''));
  for (const [code, name] of categories) select.add(new Option(name, code));
  select.value = current;
  renderTable();
}

startWorkspace(async () => {
  try {
    await loadProfiles();
  } catch (error) {
    setMessage(error.message || 'تعذّر تحميل الجهات.', true);
    $('#entities-table').replaceChildren(element('p', 'empty with-icon', 'تعذّر تحميل الجهات.'));
    return;
  }

  $('#entity-status-filter').addEventListener('change', event => {
    state.filter = event.target.value;
    loadProfiles().catch(error => setMessage(error.message || 'تعذّر التصفية.', true));
  });
  $('#entity-category-filter').addEventListener('change', event => {
    state.category = event.target.value;
    renderTable();
  });
  $('#entity-search').addEventListener('input', event => {
    state.search = event.target.value.trim();
    renderTable();
  });
  $('#refresh-entities').addEventListener('click', () => {
    loadProfiles().then(() => setMessage('تم تحديث قائمة الجهات.'))
      .catch(error => setMessage(error.message || 'تعذّر التحديث.', true));
  });
}, { shell: 'admin' });
