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

const STATUS_LABELS = { draft: 'مسودة', pending_review: 'بانتظار المراجعة', published: 'منشورة', paused: 'موقوفة', rejected: 'مرفوضة' };
const KIND_LABELS = { offer: 'عرض', service: 'خدمة', package: 'باقة' };

const state = { offers: [], filter: 'all', category: '', search: '' };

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

function fmtValue(offer) {
  if (offer.discountPercent) return `خصم ${offer.discountPercent}%`;
  if (offer.priceMinor !== null && offer.priceMinor !== undefined) {
    const amount = Number(offer.priceMinor) / 100;
    return new Intl.NumberFormat('ar-YE-u-nu-latn', { maximumFractionDigits: 2 }).format(amount) + ' ' + (offer.currencyCode ?? '');
  }
  return '—';
}

function renderSummary(data) {
  const root = $('#offers-summary');
  root.replaceChildren();
  const byStatus = data.byStatus || {};
  const cards = [
    { key: 'total', label: 'كل العروض', value: data.total ?? 0 },
    { key: 'pending_review', label: 'بانتظار المراجعة', value: byStatus.pending_review ?? 0 },
    { key: 'published', label: 'منشورة', value: byStatus.published ?? 0 },
    { key: 'featured', label: 'مميزّة', value: data.featured ?? 0 },
    { key: 'paused', label: 'موقوفة', value: byStatus.paused ?? 0 }
  ];
  for (const card of cards) {
    const el = element('div', 'summary-card');
    el.dataset.key = card.key;
    el.append(element('span', 'summary-label', card.label), element('strong', 'summary-value', String(card.value)));
    root.append(el);
  }
}

function openNoteDialog({ title, message, submitLabel, requireNote = true, onSubmit }) {
  const dialog = element('dialog', 'form-dialog');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.append(element('h2', '', title));
  if (message) form.append(element('p', 'muted', message));
  const wrap = element('div', 'field full');
  const label = element('label', '', requireNote ? 'ملاحظة القرار (8 أحرف على الأقل)' : 'ملاحظة (اختياري)');
  label.htmlFor = 'note-input';
  const note = document.createElement('textarea');
  note.id = 'note-input';
  note.rows = 3;
  note.maxLength = 500;
  if (requireNote) { note.required = true; note.minLength = 8; }
  wrap.append(label, note);
  form.append(wrap);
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
  dialog.append(form);
  document.body.append(dialog);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const noteText = note.value.trim();
    if (requireNote && noteText.length < 8) { feedback.textContent = 'يجب ألا تقل الملاحظة عن 8 أحرف.'; return; }
    submit.disabled = true;
    try {
      await onSubmit(noteText);
      dialog.close();
    } catch (error) {
      feedback.textContent = error.message || 'تعذّر حفظ القرار.';
      submit.disabled = false;
    }
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
  setTimeout(() => note.focus(), 0);
}

function renderRow(offer) {
  const row = element('tr');
  const main = element('td');
  main.append(element('strong', 'cell-main', offer.title));
  main.append(element('small', 'cell-sub', `${KIND_LABELS[offer.kind] || offer.kind}${offer.entity?.categoryName ? ' · ' + offer.entity.categoryName : ''}`));
  const entity = element('td');
  entity.append(element('span', '', offer.entity?.businessName || '—'));
  const value = element('td');
  value.append(document.createTextNode(fmtValue(offer)));
  const status = element('td');
  const chip = element('span', `badge status-${offer.status}`);
  chip.classList.add('badge');
  chip.textContent = STATUS_LABELS[offer.status] || offer.status;
  status.append(chip);
  if (offer.isFeatured) {
    const star = element('span', 'featured-star');
    star.append(icon('star'), document.createTextNode(' مميزة'));
    status.append(star);
  }
  const order = element('td', 'numeric');
  order.textContent = offer.displayOrder ?? 0;
  const actions = element('td', 'table-actions');

  if (offer.status === 'pending_review') {
    actions.append(button('اعتماد ونشر', 'primary', () => openNoteDialog({
      title: 'اعتماد ونشر العرض', message: `${offer.title} — ${offer.entity?.businessName}`, submitLabel: 'اعتماد ونشر',
      onSubmit: async note => { await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body: { action: 'approve', note } }); setMessage('تم اعتماد العرض ونشره.'); await loadOffers(); }
    })));
    actions.append(button('رفض', 'danger', () => openNoteDialog({
      title: 'رفض العرض', message: `${offer.title} — ${offer.entity?.businessName}`, submitLabel: 'رفض العرض',
      onSubmit: async note => { await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body: { action: 'reject', note } }); setMessage('تم رفض العرض.'); await loadOffers(); }
    })));
  }
  if (offer.status === 'paused') {
    actions.append(button('إعادة نشر', 'primary', () => openNoteDialog({
      title: 'إعادة نشر العرض', message: `${offer.title} — ${offer.entity?.businessName}`, submitLabel: 'إعادة النشر', requireNote: false,
      onSubmit: async note => { await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body: { action: 'publish', note } }); setMessage('تم إعادة نشر العرض.'); await loadOffers(); }
    })));
  }
  if (offer.status === 'published') {
    actions.append(button('إيقاف', 'warning', () => openNoteDialog({
      title: 'إيقاف العرض', message: `${offer.title} — ${offer.entity?.businessName}`, submitLabel: 'إيقاف العرض', requireNote: false,
      onSubmit: async note => { await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body: { action: 'pause', note } }); setMessage('تم إيقاف العرض.'); await loadOffers(); }
    })));
    actions.append(button(offer.isFeatured ? 'إلغاء التمييز' : 'تمييز', 'secondary', async () => {
      try {
        await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body: { action: 'featured', isFeatured: !offer.isFeatured } });
        setMessage(offer.isFeatured ? 'تم إلغاء تمييز العرض.' : 'تم تمييز العرض.');
        await loadOffers();
      } catch (error) { setMessage(error.message || 'تعذّر تحديث التمييز.', true); }
    }));
  }
  if (offer.status === 'draft') {
    actions.append(button('نشر مباشرة', 'secondary', () => openNoteDialog({
      title: 'نشر العرض مباشرة', message: `${offer.title} — ${offer.entity?.businessName}`, submitLabel: 'نشر العرض', requireNote: false,
      onSubmit: async note => { await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body: { action: 'publish', note } }); setMessage('تم نشر العرض.'); await loadOffers(); }
    })));
  }
  if (['draft', 'pending_review', 'paused'].includes(offer.status)) {
    actions.append(button('تعديل', 'secondary', () => openOfferEditDialog(offer)));
  }
  if (offer.status === 'rejected') {
    actions.append(element('span', 'muted', 'مرفوضة'));
  }

  row.append(main, entity, value, status, order, actions);
  return row;
}

async function openOfferEditDialog(offer) {
  const dialog = element('dialog', 'form-dialog wide');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.append(element('h2', '', 'تعديل العرض: ' + offer.title));
  const grid = element('div', 'dialog-grid');
  const inputs = {};
  function addInput(name, label, { type = 'text', maxlength, value, required, full, placeholder, textarea } = {}) {
    const wrap = element('div', full ? 'field full' : 'field');
    const lbl = element('label', '', label);
    const input = textarea ? document.createElement('textarea') : document.createElement('input');
    if (!textarea) input.type = type;
    input.name = name;
    input.id = 'offer-edit-' + name;
    if (maxlength) input.maxLength = maxlength;
    if (required) input.required = true;
    if (placeholder) input.placeholder = placeholder;
    if (textarea) input.rows = 3;
    if (value !== undefined && value !== null) input.value = value;
    lbl.htmlFor = input.id;
    wrap.append(lbl, input);
    grid.append(wrap);
    inputs[name] = input;
    return input;
  }
  addInput('title', 'العنوان', { maxlength: 160, value: offer.title, required: true });
  addInput('description', 'الوصف', { maxlength: 1000, value: offer.description || '', full: true, textarea: true });
  // kind
  const kindWrap = element('div', 'field');
  const kindLabel = element('label', '', 'النوع');
  const kindInput = document.createElement('select');
  kindInput.id = 'offer-edit-kind';
  kindInput.name = 'kind';
  for (const [value, label] of [['offer', 'عرض'], ['service', 'خدمة'], ['package', 'باقة']]) {
    const option = document.createElement('option');
    option.value = value; option.textContent = label;
    if (offer.kind === value) option.selected = true;
    kindInput.append(option);
  }
  kindLabel.htmlFor = kindInput.id;
  kindWrap.append(kindLabel, kindInput);
  grid.append(kindWrap);
  inputs.kind = kindInput;
  // price / discount / dates / targets
  addInput('priceMinor', 'السعر (بالعملة الأساسية)', { type: 'number', value: offer.priceMinor !== null && offer.priceMinor !== undefined ? (Number(offer.priceMinor) / 100).toFixed(2) : '', placeholder: 'اختياري' });
  addInput('discountPercent', 'نسبة الخصم ٪', { type: 'number', value: offer.discountPercent ?? '', placeholder: 'اختياري', maxlength: 3 });
  addInput('startsAt', 'تاريخ البداية', { type: 'datetime-local', value: toLocalInput(offer.startsAt), required: true });
  addInput('endsAt', 'تاريخ النهاية (اختياري)', { type: 'datetime-local', value: toLocalInput(offer.endsAt) });
  addInput('targetCategories', 'الفئات المستهدفة (مفصولة بفواصل)', { value: (offer.targetCategories || []).join(', '), placeholder: 'مثال: pharmacy, company' });
  form.append(grid);
  const feedback = element('p', 'form-feedback');
  feedback.setAttribute('role', 'status');
  form.append(feedback);
  const actions = element('div', 'dialog-actions');
  const submit = element('button', 'primary', 'حفظ التعديلات');
  submit.type = 'submit';
  const cancel = element('button', 'secondary', 'إلغاء');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  actions.append(submit, cancel);
  form.append(actions);
  dialog.append(form);
  document.body.append(dialog);

  function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const title = inputs.title.value.trim();
    const startValue = inputs.startsAt.value;
    if (!title) { feedback.textContent = 'أدخل عنوان العرض.'; return; }
    if (!startValue) { feedback.textContent = 'أدخل تاريخ البداية.'; return; }
    const priceRaw = inputs.priceMinor.value.trim();
    const discountRaw = inputs.discountPercent.value.trim();
    let priceMinor = null;
    if (priceRaw !== '') {
      const n = Number(priceRaw);
      if (!Number.isFinite(n) || n < 0) { feedback.textContent = 'السعر غير صالح.'; return; }
      priceMinor = Math.round(n * 100);
    }
    let discountPercent = null;
    if (discountRaw !== '') {
      const n = Number(discountRaw);
      if (!Number.isInteger(n) || n < 1 || n > 100) { feedback.textContent = 'الخصم يجب أن يكون بين 1 و 100.'; return; }
      discountPercent = n;
    }
    if (priceMinor === null && discountPercent === null) { feedback.textContent = 'أدخل سعراً أو نسبة خصم.'; return; }
    const startsAt = new Date(startValue).toISOString();
    let endsAt = null;
    const endValue = inputs.endsAt.value;
    if (endValue) {
      const endDate = new Date(endValue);
      if (!Number.isFinite(endDate.getTime())) { feedback.textContent = 'تاريخ النهاية غير صالح.'; return; }
      endsAt = endDate.toISOString();
    }
    if (endsAt && endsAt < startsAt) { feedback.textContent = 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية.'; return; }
    const targetCategories = inputs.targetCategories.value.split(',').map(v => v.trim()).filter(Boolean);
    const body = {
      action: 'edit', title, description: inputs.description.value.trim(), kind: inputs.kind.value,
      priceMinor, discountPercent, startsAt, endsAt, targetCategories
    };
    submit.disabled = true;
    feedback.textContent = '';
    try {
      await api.request(`/admin/offers/${encodeURIComponent(offer.offerId)}`, { method: 'PATCH', body });
      dialog.close();
      setMessage('تم تحديث العرض.');
      await loadOffers();
    } catch (error) {
      feedback.textContent = error.message || 'تعذر حفظ التعديلات.';
      submit.disabled = false;
    }
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
  setTimeout(() => inputs.title.focus(), 0);
}

function renderTable() {
  const root = $('#offers-table');
  const search = state.search.toLowerCase();
  const filtered = state.offers.filter(offer => {
    if (state.category && offer.entity?.categoryCode !== state.category) return false;
    if (search) {
      const haystack = `${offer.title} ${offer.entity?.businessName || ''}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
  root.replaceChildren();
  if (!filtered.length) {
    root.append(element('p', 'empty with-icon', 'لا توجد عروض مطابقة للتصفية الحالية.'));
    return;
  }
  const table = element('table', 'data-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['العرض', 'الجهة', 'السعر/الخصم', 'الحالة', 'ترتيب', 'الإجراء']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement('tbody');
  for (const offer of filtered) tbody.append(renderRow(offer));
  table.append(tbody);
  root.append(table);
}

async function loadOffers() {
  const data = await api.request(`/admin/offers?status=${encodeURIComponent(state.filter)}&limit=200`);
  state.offers = data.offers || [];
  renderSummary(data);
  const select = $('#offer-category-filter');
  const current = state.category;
  const categories = new Map();
  for (const offer of data.offers) {
    const code = offer.entity?.categoryCode;
    if (code) categories.set(code, offer.entity?.categoryName || code);
  }
  select.replaceChildren(new Option('كل الفئات', ''));
  for (const [code, name] of categories) select.add(new Option(name, code));
  select.value = current;
  renderTable();
}

startWorkspace(async () => {
  try {
    await loadOffers();
  } catch (error) {
    setMessage(error.message || 'تعذّر تحميل العروض.', true);
    $('#offers-table').replaceChildren(element('p', 'empty with-icon', 'تعذّر تحميل العروض.'));
    return;
  }

  $('#offer-status-filter').addEventListener('change', event => {
    state.filter = event.target.value;
    loadOffers().catch(error => setMessage(error.message || 'تعذّر التصفية.', true));
  });
  $('#offer-category-filter').addEventListener('change', event => {
    state.category = event.target.value;
    renderTable();
  });
  $('#offer-search').addEventListener('input', event => {
    state.search = event.target.value.trim();
    renderTable();
  });
  $('#refresh-offers').addEventListener('click', () => {
    loadOffers().then(() => setMessage('تم تحديث قائمة العروض.'))
      .catch(error => setMessage(error.message || 'تعذّر التحديث.', true));
  });
}, { shell: 'admin' });
