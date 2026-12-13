import { api, startWorkspace } from './platform-shell.js';
import { createTreatmentChat } from './treatment-chat.js';

/**
 * Patient treatment-request workspace: three intake modes (private image,
 * medicine name, symptom consultation), the "my requests" list with the status
 * rail, pharmacist quote review and the embedded conversation.
 *
 * All user/system text is written through textContent: this module never uses
 * raw markup, so pharmacist replies and patient notes cannot inject anything.
 */

const $ = id => document.getElementById(id);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const TYPE_LABELS = {
  prescription_image: 'صورة وصفة أو علبة دواء',
  medicine_name: 'اسم دواء',
  symptom_consultation: 'استشارة أعراض'
};
const STATUS_LABELS = {
  submitted: 'تم الإرسال', under_review: 'قيد مراجعة الصيدلي', needs_info: 'يحتاج توضيحاً',
  quoted: 'التسعيرة جاهزة لموافقتك', approved: 'تم الاعتماد', converted_to_order: 'تم التحويل لطلب',
  rejected: 'مرفوض', cancelled: 'ملغى'
};
const STEPS = [
  ['submitted', 'تم الإرسال'],
  ['under_review', 'قيد المراجعة'],
  ['quoted', 'التسعيرة جاهزة'],
  ['converted_to_order', 'تم التحويل لطلب']
];
const CLOSED = new Set(['rejected', 'cancelled', 'converted_to_order']);
const AWAITING_REVIEW = new Set(['submitted', 'needs_info']);

const state = {
  mode: 'prescription_image',
  attachment: null,
  attachmentPreviewUrl: null,
  requests: [],
  openId: null,
  chat: null,
  chatHost: null,
  chatRequestId: null,
  busy: false,
  catalog: [],
  branches: [],
  address: { region: '', neighborhood: '', address: '' },
  deliveryMethod: 'pickup'
};

function notify(text, error = false) {
  const box = $('#message');
  box.textContent = text;
  box.className = 'message visible' + (error ? ' error' : '');
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { box.textContent = ''; box.className = 'message'; }, 6000);
}
function formStatus(text, kind = '') {
  const box = $('form-status');
  box.textContent = text;
  box.className = 'tr-status' + (kind ? ' ' + kind : '');
}
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
function svgIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '/icons.svg#' + name);
  svg.append(use);
  return svg;
}
function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('ar-YE', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  } catch { return String(value); }
}
function currencyName(code) {
  return ({ YER: 'ريال يمني', SAR: 'ريال سعودي', USD: 'دولار أمريكي' })[code] || code || '';
}
function formatMinor(value, scale = 2, currency = 'YER') {
  try {
    const amount = BigInt(value);
    const divisor = 10n ** BigInt(scale);
    const whole = amount / divisor;
    const fraction = (amount % divisor).toString().padStart(scale, '0');
    return (scale ? whole.toString() + '.' + fraction : whole.toString()) + ' ' + currencyName(currency);
  } catch { return String(value) + ' ' + currencyName(currency); }
}
function newKey() {
  return 'tr-' + crypto.randomUUID();
}

/* ------------------------------------------------------------------ modes */
function selectMode(mode) {
  state.mode = mode;
  for (const tab of document.querySelectorAll('.tr-mode')) {
    const active = tab.dataset.mode === mode;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  const panels = {
    prescription_image: 'panel-image', medicine_name: 'panel-name', symptom_consultation: 'panel-symptoms'
  };
  for (const [key, id] of Object.entries(panels)) $(id).hidden = key !== mode;
  formStatus('');
}
document.querySelectorAll('.tr-mode').forEach((tab, index, tabs) => {
  tab.addEventListener('click', () => selectMode(tab.dataset.mode));
  tab.addEventListener('keydown', event => {
    const next = { ArrowLeft: index + 1, ArrowRight: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    selectMode(target.dataset.mode);
    target.focus();
  });
});

/* --------------------------------------------------------------- uploads */
function clearAttachment() {
  state.attachment = null;
  if (state.attachmentPreviewUrl) URL.revokeObjectURL(state.attachmentPreviewUrl);
  state.attachmentPreviewUrl = null;
  $('image-preview').hidden = true;
  $('image-preview-frame').replaceChildren();
  $('camera-input').value = '';
  $('gallery-input').value = '';
}

async function uploadAttachment(file) {
  if (!file) return;
  if (!ALLOWED_TYPES.includes(file.type)) {
    formStatus('المرفقات المسموحة: JPG أو PNG أو WebP أو PDF.', 'error');
    return;
  }
  if (!file.size || file.size > MAX_ATTACHMENT_BYTES) {
    formStatus('الحد الأقصى لحجم الملف 5 ميغابايت.', 'error');
    return;
  }
  formStatus('جارٍ رفع الصورة إلى الملفات المحمية…', 'info');
  try {
    const result = await api.request('/customer/treatment-requests/attachments', {
      method: 'POST', rawBody: file, contentType: file.type
    });
    state.attachment = result.attachment;
    const frame = $('image-preview-frame');
    frame.replaceChildren();
    if (file.type === 'application/pdf') {
      frame.append(el('p', 'tr-pdf', 'مستند PDF محمي جاهز للإرسال · ' + Math.ceil(file.size / 1024) + ' كيلوبايت'));
    } else {
      if (state.attachmentPreviewUrl) URL.revokeObjectURL(state.attachmentPreviewUrl);
      state.attachmentPreviewUrl = URL.createObjectURL(file);
      const image = el('img');
      image.src = state.attachmentPreviewUrl;
      image.alt = 'معاينة الصورة المرفقة';
      frame.append(image);
    }
    $('image-preview').hidden = false;
    $('drop-zone').hidden = true;
    formStatus('تم رفع الصورة. اضغط إرسال للصيدلي لإكمال الطلب.', 'info');
  } catch (error) {
    formStatus(error.message || 'تعذر رفع الصورة.', 'error');
  }
}

$('camera-input').addEventListener('change', event => uploadAttachment(event.target.files?.[0]));
$('gallery-input').addEventListener('change', event => uploadAttachment(event.target.files?.[0]));
$('take-photo').addEventListener('click', () => $('camera-input').click());
$('choose-file').addEventListener('click', () => $('gallery-input').click());
$('replace-image').addEventListener('click', () => {
  clearAttachment();
  $('drop-zone').hidden = false;
  $('gallery-input').click();
});
$('remove-image').addEventListener('click', () => {
  clearAttachment();
  $('drop-zone').hidden = false;
  formStatus('تم حذف المرفق المحلي؛ لم يُرسل أي شيء للصيدلي.', 'info');
});
const dropZone = $('drop-zone');
for (const type of ['dragenter', 'dragover']) {
  dropZone.addEventListener(type, event => { event.preventDefault(); dropZone.classList.add('is-dragging'); });
}
for (const type of ['dragleave', 'drop']) {
  dropZone.addEventListener(type, event => { event.preventDefault(); dropZone.classList.remove('is-dragging'); });
}
dropZone.addEventListener('drop', event => uploadAttachment(event.dataTransfer?.files?.[0]));

/* ------------------------------------------------------- medicine search */
let searchTimer = null;
function renderSuggestions(list) {
  const root = $('medicine-suggestions');
  root.replaceChildren();
  for (const product of list) {
    const item = el('li');
    const button = el('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.append(el('strong', '', product.name),
      el('small', '', (product.genericName ? product.genericName + ' · ' : '') + (product.categoryName || product.sku || '')));
    if (product.requiresPrescription) button.append(el('span', 'tr-x', 'يتطلب وصفة طبية'));
    button.addEventListener('click', () => {
      $('medicine-search').value = product.name;
      root.replaceChildren();
      formStatus('تم اختيار الصنف من دليل الصيدلية: ' + product.name, 'info');
    });
    item.append(button);
    root.append(item);
  }
}
async function searchCatalog(term) {
  if (!state.branchId) return;
  try {
    const result = await api.request('/storefront/branches/' + encodeURIComponent(state.branchId) + '/products?limit=8&search=' + encodeURIComponent(term));
    state.catalog = result.products || [];
    renderSuggestions(state.catalog.slice(0, 8));
  } catch {
    renderSuggestions([]);
  }
}
$('medicine-search').addEventListener('input', event => {
  clearTimeout(searchTimer);
  const term = event.target.value.trim();
  if (term.length < 2) { renderSuggestions([]); return; }
  searchTimer = setTimeout(() => searchCatalog(term), 220);
});
document.addEventListener('click', event => {
  if (!event.target.closest('.tr-suggest-wrap')) $('medicine-suggestions').replaceChildren();
});

/* ------------------------------------------------------------ submit form */
$('request-form').addEventListener('reset', () => {
  clearTimeout(searchTimer);
  clearAttachment();
  $('drop-zone').hidden = false;
  renderSuggestions([]);
  selectMode('prescription_image');
  formStatus('');
});

$('request-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.busy) return;
  const payload = { requestType: state.mode };
  if (state.mode === 'prescription_image') {
    if (!state.attachment) { formStatus('أرفق صورة الوصفة أو علبة الدواء أولاً.', 'error'); return; }
    payload.attachment = state.attachment;
    payload.patientNote = $('name-note')?.value.trim() || null;
  } else if (state.mode === 'medicine_name') {
    const name = $('medicine-search').value.trim();
    if (!name) { formStatus('اكتب اسم الدواء المطلوب.', 'error'); return; }
    payload.medicineName = name;
    payload.dosageQuantity = $('dosage-quantity').value.trim() || null;
    payload.patientNote = $('name-note').value.trim() || null;
  } else {
    const symptoms = $('symptoms-description').value.trim();
    if (symptoms.length < 5) { formStatus('اشرح الأعراض بخمسة أحرف على الأقل.', 'error'); return; }
    payload.symptomsDescription = symptoms;
    payload.symptomDuration = $('symptom-duration').value.trim() || null;
    payload.ageGroup = $('age-group').value || null;
    payload.allergies = $('allergies').value.trim() || null;
    payload.chronicConditions = $('chronic-conditions').value.trim() || null;
    payload.patientNote = $('symptoms-note').value.trim() || null;
  }
  state.busy = true;
  $('submit-request').disabled = true;
  formStatus('جارٍ إرسال الطلب للصيدلي…', 'info');
  try {
    const result = await api.request('/customer/treatment-requests', {
      method: 'POST', body: payload, idempotencyKey: newKey()
    });
    clearAttachment();
    $('request-form').reset();
    selectMode('prescription_image');
    state.busy = false;
    $('submit-request').disabled = false;
    // Open the freshly created request (with its embedded conversation) first so
    // the detail panel is rendered, then let the list refresh around it.
    if (result?.request?.id) {
      state.requests = [result.request, ...state.requests.filter(item => item.id !== result.request.id)];
      state.openId = result.request.id;
      renderRequests();
      await openRequest(result.request.id, { keepOpen: true });
    }
    await loadRequests();
    notify('تم إرسال طلب العلاج. سيراجعه الصيدلي ويتواصل معك داخل الطلب.');
  } catch (error) {
    formStatus(error.message || 'تعذر إرسال طلب العلاج.', 'error');
    state.busy = false;
    $('submit-request').disabled = false;
  }
});

/* --------------------------------------------------------- requests list */
function statusBadge(request) {
  const badge = el('span', 'tr-badge');
  const label = STATUS_LABELS[request.status] || request.status;
  badge.textContent = label;
  if (request.status === 'quoted') badge.classList.add('gold');
  else if (request.status === 'converted_to_order') badge.classList.add('teal');
  else if (request.status === 'rejected') badge.classList.add('unread');
  else if (request.status === 'submitted') badge.classList.add('muted');
  return badge;
}

function statusRail(request) {
  const list = el('ol', 'tr-steps');
  const order = ['submitted', 'under_review', 'needs_info', 'quoted', 'converted_to_order'];
  const currentIndex = order.indexOf(request.status);
  const rejected = request.status === 'rejected' || request.status === 'cancelled';
  for (const [key, label] of STEPS) {
    const step = el('li', 'tr-step', label);
    const index = order.indexOf(key);
    if (rejected) {
      if (key === 'converted_to_order') { step.classList.add('terminal-rejected'); step.textContent = STATUS_LABELS[request.status]; }
    } else if (index < currentIndex) step.classList.add('done');
    else if (index === currentIndex || (request.status === 'needs_info' && key === 'under_review')) step.classList.add('current');
    list.append(step);
  }
  return list;
}

function summaryText(request) {
  if (request.requestType === 'medicine_name') return request.medicineName || '';
  if (request.requestType === 'symptom_consultation') return request.symptomsDescription || '';
  return request.patientNote || 'صورة وصفة مرفقة';
}

function quoteTable(request) {
  const table = el('table', 'tr-quote-table');
  const head = el('thead');
  const headRow = el('tr');
  for (const label of ['الصنف', 'الكمية', 'السعر', 'الإجمالي', 'تعليمات الجرعة']) headRow.append(el('th', '', label));
  head.append(headRow);
  const body = el('tbody');
  for (const item of request.items) {
    const row = el('tr');
    const nameCell = el('td');
    nameCell.append(el('span', '', item.name));
    if (item.isAlternative) nameCell.append(el('span', 'tr-alt-flag', 'بديل مقترح'));
    if (item.requiresPrescription) nameCell.append(el('span', 'tr-rx-flag', 'يتطلب وصفة'));
    const quantity = item.quantityDenominator === '1' ? item.quantityNumerator : item.quantityNumerator + '/' + item.quantityDenominator;
    row.append(nameCell, el('td', '', String(quantity)), el('td', '', formatMinor(item.unitPriceMinor, 2, request.currencyCode)),
      el('td', '', formatMinor(item.lineTotalMinor, 2, request.currencyCode)),
      el('td', '', item.dosageNote || '—'));
    body.append(row);
  }
  table.append(head, body);
  return table;
}

function deliveryRow(request, actions) {
  const wrapper = el('div', 'tr-grid-2');
  const methodField = el('div', 'tr-field');
  const methodLabel = el('label', '', 'طريقة الاستلام');
  const method = el('select');
  method.name = 'deliveryMethod';
  for (const [value, label] of [['pickup', 'استلام من الفرع'], ['delivery', 'توصيل إلى العنوان']]) {
    const option = el('option', '', label);
    option.value = value;
    method.append(option);
  }
  method.value = state.deliveryMethod;
  methodField.append(methodLabel, method);

  const addressField = el('div', 'tr-field');
  addressField.append(el('label', '', 'عنوان التوصيل (عند اختيار التوصيل)'));
  const region = el('input'); region.placeholder = 'المنطقة'; region.maxLength = 100; region.value = state.address.region;
  const neighborhood = el('input'); neighborhood.placeholder = 'الحي'; neighborhood.maxLength = 100; neighborhood.value = state.address.neighborhood;
  const detail = el('textarea'); detail.rows = 2; detail.maxLength = 700; detail.placeholder = 'الشارع وأقرب معلم';
  detail.value = state.address.address;
  addressField.append(region, neighborhood, detail);
  addressField.hidden = method.value !== 'delivery';
  method.addEventListener('change', () => {
    state.deliveryMethod = method.value;
    addressField.hidden = method.value !== 'delivery';
  });
  wrapper.append(methodField, addressField);

  const approve = el('button', 'primary');
  approve.type = 'button';
  approve.append(svgIcon('check'), 'اعتماد وإتمام الطلب');
  approve.addEventListener('click', async () => {
    if (approve.disabled) return;
    const methodValue = method.value;
    let address = null;
    if (methodValue === 'delivery') {
      state.address = { region: region.value.trim(), neighborhood: neighborhood.value.trim(), address: detail.value.trim() };
      address = [state.address.region, state.address.neighborhood, state.address.address].filter(Boolean).join('، ');
      if (address.length < 5) { notify('أدخل عنوان توصيل واضحاً أولاً.', true); return; }
    }
    approve.disabled = true;
    try {
      const result = await api.request('/customer/treatment-requests/' + encodeURIComponent(request.id) + '/approve', {
        method: 'POST', idempotencyKey: newKey(),
        body: { deliveryMethod: methodValue, deliveryAddress: address, deliveryNotes: null }
      });
      notify('تم اعتماد التسعيرة وتحويل الطلب إلى طلب شراء رقم ' + (result.orderNumber || '') + '.');
      await loadRequests();
      openRequest(request.id);
    } catch (error) {
      notify(error.message || 'تعذر اعتماد التسعيرة.', true);
      approve.disabled = false;
    }
  });
  actions.append(approve);
  return wrapper;
}

function requestCard(request) {
  const card = el('article', 'tr-card');
  card.dataset.requestId = request.id;
  const head = el('div', 'tr-card-head');
  const title = el('div');
  title.append(el('h3', '', TYPE_LABELS[request.requestType] || 'طلب علاج'),
    el('p', 'tr-card-meta', 'أُرسل ' + formatDate(request.createdAt) + ' · ' + (request.branchName || '')));
  const badges = el('div', 'tr-actions');
  badges.append(statusBadge(request));
  if (request.unreadCount > 0) {
    const unread = el('span', 'tr-badge unread');
    unread.append(svgIcon('chat'), String(request.unreadCount) + ' رسالة جديدة');
    badges.append(unread);
  }
  head.append(title, badges);
  const summary = el('p', 'muted', summaryText(request));
  card.append(head, summary, statusRail(request));

  const actions = el('div', 'tr-actions');
  const open = el('button', 'secondary');
  open.type = 'button';
  open.append(svgIcon('chat'), request.unreadCount > 0 ? 'فتح الطلب والمحادثة' : 'عرض التفاصيل والمحادثة');
  open.addEventListener('click', () => openRequest(request.id));
  actions.append(open);
  if (AWAITING_REVIEW.has(request.status)) {
    const cancel = el('button', 'tr-danger');
    cancel.type = 'button';
    cancel.textContent = 'إلغاء الطلب';
    cancel.addEventListener('click', async () => {
      if (!window.confirm('هل تريد إلغاء طلب العلاج؟ لا يمكن التراجع بعد الإلغاء.')) return;
      cancel.disabled = true;
      try {
        await api.request('/customer/treatment-requests/' + encodeURIComponent(request.id) + '/cancel', {
          method: 'POST', body: { reason: 'إلغاء من المريض' }
        });
        notify('تم إلغاء طلب العلاج.');
        await loadRequests();
      } catch (error) {
        notify(error.message || 'تعذر إلغاء الطلب.', true);
        cancel.disabled = false;
      }
    });
    actions.append(cancel);
  }
  card.append(actions);
  if (state.openId === request.id) card.append(detailPanel(request));
  return card;
}

function detailPanel(request) {
  const panel = el('div', 'tr-review');
  panel.dataset.detailFor = request.id;

  const facts = el('div', 'tr-patient-grid');
  const push = (label, value) => {
    if (value === null || value === undefined || value === '') return;
    const cell = el('div', 'tr-cell');
    cell.append(el('small', '', label), el('strong', '', String(value)));
    facts.append(cell);
  };
  push('نوع الطلب', TYPE_LABELS[request.requestType]);
  push('اسم الدواء', request.medicineName);
  push('الكمية أو التركيز', request.dosageQuantity);
  push('مدة الأعراض', request.symptomDuration);
  push('الفئة العمرية', ({ child: 'طفل', teen: 'مراهق', adult: 'بالغ', elderly: 'كبير سن' })[request.ageGroup]);
  push('الحساسية الدوائية', request.allergies);
  push('الأمراض المزمنة', request.chronicConditions);
  if (facts.childElementCount) panel.append(facts);
  if (request.symptomsDescription) panel.append(el('p', '', 'الأعراض: ' + request.symptomsDescription));
  if (request.patientNote && request.requestType !== 'symptom_consultation') panel.append(el('p', 'muted', request.patientNote));

  if (request.attachment) {
    const viewer = el('div', 'tr-viewer');
    const stage = el('div', 'tr-viewer-stage');
    stage.append(el('p', 'tr-pdf', request.attachment.mimeType === 'application/pdf'
      ? 'مستند PDF محمي مرفق بالطلب (' + Math.ceil(request.attachment.sizeBytes / 1024) + ' كيلوبايت).'
      : 'جارٍ تحميل الصورة المحمية…'));
    const tools = el('div', 'tr-viewer-tools');
    const show = el('button', 'secondary');
    show.type = 'button';
    show.append(svgIcon('eye'), 'عرض الصورة المحمية');
    show.addEventListener('click', async () => {
      try {
        const blob = await api.request('/customer/treatment-requests/' + encodeURIComponent(request.id) + '/attachment', { responseType: 'blob' });
        if (request.attachment.mimeType === 'application/pdf') {
          const url = URL.createObjectURL(blob);
          window.open(url, '_blank', 'noopener');
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          return;
        }
        const previous = stage.querySelector('img');
        if (previous) stage.replaceChildren();
        const image = el('img');
        image.src = URL.createObjectURL(blob);
        image.alt = 'صورة الوصفة أو علبة الدواء المحمية';
        stage.replaceChildren(image);
      } catch (error) {
        notify(error.message || 'تعذر عرض الصورة.', true);
      }
    });
    tools.append(show);
    viewer.append(stage, tools);
    panel.append(viewer);
  }

  if (request.items?.length) {
    const quote = el('div', 'tr-card');
    quote.append(el('h4', '', 'تسعيرة الصيدلي المقترحة'));
    quote.append(quoteTable(request));
    const total = el('div', 'tr-quote-total');
    total.append(el('span', '', 'الإجمالي'), el('strong', '', formatMinor(request.quotedTotalMinor, 2, request.currencyCode)));
    quote.append(total);
    if (request.pharmacistNotes) quote.append(el('p', 'muted', 'ملاحظات الصيدلي: ' + request.pharmacistNotes));
    if (request.usageInstructions) quote.append(el('p', 'notice', 'تعليمات الاستخدام: ' + request.usageInstructions));
    if (request.hasPrescriptionItems) {
      quote.append(el('p', 'muted', request.prescriptionVerifiedAt
        ? 'الصيدلي أشّر بمطابقة الوصفة الطبية مع الأصناف.'
        : 'يشمل العرض صنفاً يتطلب وصفة؛ لن يُعتمد الطلب قبل تأشير الصيدلي بمطابقة الوصفة.'));
    }
    panel.append(quote);
    if (request.status === 'quoted' || request.status === 'approved') {
      const actions = el('div', 'tr-actions');
      panel.append(deliveryRow(request, actions));
      panel.append(actions);
    }
  }

  if (request.rejectionReason) {
    panel.append(el('p', 'tr-safety', 'سبب الرفض: ' + request.rejectionReason));
  }
  if (request.status === 'converted_to_order' && request.orderId) {
    const done = el('p', 'notice', 'تم تحويل هذا الطلب إلى طلب شراء فعلي. تبقى المحادثة محفوظة كمرجع طبي ضمن الطلب.');
    panel.append(done);
  }

  // The chat element is created once per opened request and re-parented into the
  // freshly rendered detail panel, so a status refresh never tears down an active
  // conversation or drops the composer state.
  if (!state.chatHost) state.chatHost = el('div', 'tr-chat');
  panel.append(state.chatHost);
  return panel;
}

function closeChat() {
  if (state.chat) { state.chat.destroy(); state.chat = null; }
  state.chatRequestId = null;
  state.chatHost = null;
}

async function openRequest(id, { keepOpen = false } = {}) {
  state.openId = keepOpen ? id : (state.openId === id ? null : id);
  if (!state.openId || state.chatRequestId !== state.openId) closeChat();
  renderRequests();
  const request = state.requests.find(item => item.id === state.openId);
  if (!request || !state.chatHost) return;
  if (!state.chat) {
    state.chatRequestId = request.id;
    state.chat = createTreatmentChat({
      api, root: state.chatHost, viewer: 'patient', requestId: request.id,
      closed: CLOSED.has(request.status),
      onStatus: status => { if (status) refreshOne(request.id); },
      onMessageCount: () => loadRequests().catch(() => {})
    });
  }
  await state.chat.start();
  await refreshOne(request.id);
}

async function refreshOne(id) {
  try {
    const result = await api.request('/customer/treatment-requests/' + encodeURIComponent(id));
    const fresh = result.request;
    const index = state.requests.findIndex(item => item.id === id);
    if (index >= 0) state.requests[index] = fresh;
    renderRequests();
    if (state.chat && state.openId === id) state.chat.setClosed(CLOSED.has(fresh.status));
    else closeChat();
    renderUnreadSummary();
  } catch { /* the list refresh will surface authorization changes */ }
}

function renderUnreadSummary() {
  const total = state.requests.reduce((sum, item) => sum + (item.unreadCount || 0), 0);
  $('unread-summary').textContent = total > 0 ? total + ' رسالة غير مقروءة' : 'لا رسائل غير مقروءة';
}

function renderRequests() {
  const root = $('requests');
  root.replaceChildren();
  if (!state.requests.length) {
    const empty = el('div', 'tr-empty');
    empty.append(svgIcon('clipboard'), el('p', '', 'لا توجد طلبات علاج بعد. أرسل أول طلب من الأعلى.'));
    root.append(empty);
    renderUnreadSummary();
    return;
  }
  for (const request of state.requests) root.append(requestCard(request));
  renderUnreadSummary();
}

async function loadRequests() {
  const result = await api.request('/customer/treatment-requests');
  state.requests = result.requests || [];
  if (state.openId && !state.requests.some(item => item.id === state.openId)) {
    state.openId = null;
    if (state.chat) { state.chat.destroy(); state.chat = null; }
  }
  renderRequests();
}

/* ----------------------------------------------------------- storefront */
async function loadBranches() {
  try {
    const result = await api.request('/storefront/branches');
    state.branches = result.branches || [];
    state.branchId = state.branches[0]?.id || null;
    if (state.branches[0]) {
      state.deliveryMethod = state.branches[0].allowPickup ? 'pickup' : 'delivery';
    }
  } catch {
    state.branches = [];
  }
}

/* ------------------------------------------------------------ lifecycle */
$('refresh-all').addEventListener('click', () => {
  loadRequests().then(() => state.chat?.refresh()).catch(error => notify(error.message, true));
});

window.addEventListener('pagehide', () => {
  if (state.chat) state.chat.destroy();
  state.chat = null;
  if (state.attachmentPreviewUrl) URL.revokeObjectURL(state.attachmentPreviewUrl);
});

loadBranches().catch(() => {});
selectMode('prescription_image');

startWorkspace(async () => {
  await loadRequests();
});
=======
import {api,startWorkspace} from './platform-shell.js';
const $=id=>document.getElementById(id),state={mode:'prescription_image',requests:[],selected:null,afterId:0,poll:null,previewUrl:null};
const labels={submitted:'تم الإرسال',under_review:'قيد مراجعة الصيدلي',needs_info:'بانتظار توضيحك',quoted:'التسعيرة جاهزة لموافقتك',approved:'تمت الموافقة',converted_to_order:'تم التحويل إلى طلب',rejected:'مرفوض',cancelled:'ملغى'};
const el=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
function notify(t,error=false){const n=$('page-message');n.textContent=t;n.className='message visible'+(error?' error':'');}
function dataUrl(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('تعذر قراءة الملف.'));reader.readAsDataURL(file);});}
function selectMode(mode){state.mode=mode;$('treatment-form').elements.requestType.value=mode;document.querySelectorAll('.mode-tab').forEach(b=>b.classList.toggle('active',b.dataset.mode===mode));document.querySelectorAll('.mode-panel').forEach(p=>p.hidden=p.dataset.panel!==mode);document.querySelectorAll('.mode-panel').forEach(p=>p.querySelectorAll('input,textarea,select').forEach(x=>x.disabled=p.hidden));}
document.querySelectorAll('.mode-tab').forEach(b=>b.addEventListener('click',()=>selectMode(b.dataset.mode)));
const medicineInput=document.querySelector('[name="medicineName"]');
medicineInput.addEventListener('input',()=>{clearTimeout(state.catalogTimer);const search=medicineInput.value.trim();if(search.length<2){$('medicine-suggestions').replaceChildren();return;}state.catalogTimer=setTimeout(async()=>{try{const result=await api.request('/customer/treatment-requests/catalog?search='+encodeURIComponent(search)+'&limit=12');const list=$('medicine-suggestions');list.replaceChildren();for(const product of result.products||[]){const option=document.createElement('option');option.value=product.name;if(product.genericName)option.label=product.genericName;list.append(option);}}catch{}},250);});

$('medical-image').addEventListener('change',()=>{const file=$('medical-image').files[0],root=$('file-preview');if(state.previewUrl){URL.revokeObjectURL(state.previewUrl);state.previewUrl=null;}root.replaceChildren();root.hidden=!file;if(!file)return;if(file.size>5*1024*1024){notify('الحد الأقصى لحجم الملف 5 ميغابايت.',true);$('medical-image').value='';root.hidden=true;return;}if(file.type.startsWith('image/')){const img=el('img');state.previewUrl=URL.createObjectURL(file);img.src=state.previewUrl;img.alt='معاينة المرفق';root.append(img);}root.append(el('span','',file.name),el('span','muted',Math.ceil(file.size/1024)+' KB'));const remove=el('button','secondary','إزالة');remove.type='button';remove.addEventListener('click',()=>{$('medical-image').value='';if(state.previewUrl){URL.revokeObjectURL(state.previewUrl);state.previewUrl=null;}root.replaceChildren();root.hidden=true;});root.append(remove);});
$('treatment-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=$('submit-request'),fd=new FormData(form),body={requestType:state.mode};for(const k of ['medicineName','requestedQuantity','concentration','symptoms','symptomDuration','ageGroup','allergies','chronicConditions','note']){const v=fd.get(k);if(v)body[k]=v;}try{button.disabled=true;if(state.mode==='prescription_image'){const file=$('medical-image').files[0];if(!file)throw new Error('أرفق صورة الوصفة أو الدواء أولاً.');body.attachmentBase64=await dataUrl(file);}const r=await api.request('/customer/treatment-requests',{method:'POST',body});form.reset();if(state.previewUrl){URL.revokeObjectURL(state.previewUrl);state.previewUrl=null;}$('file-preview').replaceChildren();$('file-preview').hidden=true;selectMode('prescription_image');notify('تم إرسال طلب العلاج إلى الصيدلي.');await loadRequests();openRequest(r.request.id);}catch(err){notify(err.message||'تعذر إرسال الطلب.',true);}finally{button.disabled=false;}});
async function loadRequests(){const r=await api.request('/customer/treatment-requests');state.requests=r.requests||[];const root=$('request-list');root.replaceChildren();if(!state.requests.length){root.append(el('p','empty-state','لا توجد طلبات علاجية حتى الآن.'));return;}for(const item of state.requests){const card=el('article','request-card'),head=el('div','request-card-head');head.append(el('strong','',item.medicineName||({prescription_image:'طلب من صورة مرفقة',symptom_consultation:'استشارة صيدلانية'}[item.requestType]||'طلب علاج')),el('span','status-chip',labels[item.status]||item.status));const open=el('button','secondary','فتح الطلب'+(item.unreadPatient?' · '+item.unreadPatient+' رسائل جديدة':''));open.type='button';open.addEventListener('click',()=>openRequest(item.id));card.append(head,el('p','muted',new Date(item.createdAt).toLocaleString('ar-YE')),open);root.append(card);}}
function progress(status){const steps=[['submitted','تم الإرسال'],['under_review','قيد مراجعة الصيدلي'],['quoted','التسعيرة جاهزة لموافقتك'],['converted_to_order','تم التحويل إلى طلب']];const idx=steps.findIndex(x=>x[0]===status);const root=$('request-progress');root.replaceChildren();for(const [i,s] of steps.entries()){const n=el('span','progress-step'+(i<=idx?' done':''),s[1]);root.append(n);}}
async function openRequest(id){state.selected=id;const r=await api.request('/customer/treatment-requests/'+encodeURIComponent(id));const item=r.request;$('request-detail').hidden=false;$('detail-title').textContent=item.medicineName||'طلب علاج';$('detail-status').textContent=labels[item.status]||item.status;progress(item.status);const quote=$('quote-area');quote.replaceChildren();if(item.attachmentStorageKey){const attachment=el('a','',item.requestType==='prescription_image'?'عرض صورة الوصفة':'عرض المرفق');attachment.href='/api/v1/customer/treatment-requests/'+encodeURIComponent(id)+'/attachments/'+item.attachmentStorageKey;attachment.target='_blank';attachment.rel='noopener';quote.append(attachment);}if(item.items?.length){const table=el('table','quote-table'),thead=el('tr');for(const t of ['الصنف','الكمية','السعر','ملاحظة'])thead.append(el('th','',t));table.append(thead);let total=0;for(const x of item.items){const tr=el('tr');tr.append(el('td','',x.productName+(x.isAlternative?' (بديل مقترح)':'')),el('td','',x.quantityNumerator+'/'+x.quantityDenominator),el('td','',x.unitPriceMinor+' '+x.currencyCode),el('td','',x.dosageNote||''));table.append(tr);total+=Number(x.unitPriceMinor)*Number(x.quantityNumerator)/Number(x.quantityDenominator);}quote.append(table,el('p','', 'الإجمالي التقديري: '+Math.round(total)+' '+(item.items[0]?.currencyCode||'')));if(item.usageInstructions)quote.append(el('p','notice',item.usageInstructions));if(item.status==='quoted'){const actions=el('div','quote-actions'),method=document.createElement('select');for(const [value,label] of [['pickup','استلام من الفرع'],['delivery','توصيل']]){const option=document.createElement('option');option.value=value;option.textContent=label;method.append(option);}const address=el('input');address.placeholder='عنوان التوصيل عند الاختيار';const approve=el('button','primary','اعتماد وإتمام الطلب');approve.type='button';approve.addEventListener('click',async()=>{try{approve.disabled=true;const out=await api.request('/customer/treatment-requests/'+encodeURIComponent(id)+'/approve',{method:'POST',body:{deliveryMethod:method.value,deliveryAddress:method.value==='delivery'?address.value:null}});notify('تم إنشاء الطلب '+out.order.orderNumber);await loadRequests();await openRequest(id);}catch(e){notify(e.message,true);approve.disabled=false;}});actions.append(method,address,approve);quote.append(actions);}}
if(item.status==='rejected'||item.status==='cancelled')quote.append(el('p','notice',item.rejectionReason||'انتهى هذا الطلب.'));
if(['submitted','under_review','needs_info'].includes(item.status)){const cancel=el('button','secondary','إلغاء الطلب');cancel.type='button';cancel.addEventListener('click',async()=>{try{await api.request('/customer/treatment-requests/'+encodeURIComponent(id)+'/cancel',{method:'POST',body:{}});await loadRequests();await openRequest(id);}catch(e){notify(e.message,true);}});quote.append(cancel);}
state.afterId=0;await loadMessages(true);startPolling();}
async function loadMessages(initial=false){if(!state.selected)return;const r=await api.request('/customer/treatment-requests/'+encodeURIComponent(state.selected)+'/messages?after_id='+state.afterId);const root=$('chat-messages');if(initial)root.replaceChildren();for(const m of r.messages||[]){state.afterId=Math.max(state.afterId,Number(m.id));const bubble=el('article','chat-message '+m.senderRole);bubble.append(el('strong','',m.senderRole==='patient'?'أنت':m.senderRole==='pharmacist'?'الصيدلي':'تحديث النظام'),el('p','',m.body),el('small','muted',new Date(m.createdAt).toLocaleString('ar-YE')));if(m.attachmentStorageKey){const a=el('a','','عرض المرفق');a.href='/api/v1/customer/treatment-requests/'+encodeURIComponent(state.selected)+'/attachments/'+m.attachmentStorageKey;a.target='_blank';a.rel='noopener';bubble.append(a);}root.append(bubble);}root.scrollTop=root.scrollHeight;}
function startPolling(){stopPolling();state.poll=setInterval(()=>{if(!document.hidden&&state.selected)loadMessages().catch(()=>{});},10000);}
function stopPolling(){if(state.poll)clearInterval(state.poll);state.poll=null;}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPolling();else if(state.selected){loadMessages().catch(()=>{});startPolling();}});
$('chat-form').addEventListener('submit',async e=>{e.preventDefault();if(!state.selected)return;const f=e.currentTarget,button=f.querySelector('button'),file=f.elements.attachment.files[0],body={body:f.elements.body.value.trim()};try{button.disabled=true;if(file){if(file.size>5*1024*1024)throw new Error('الحد الأقصى للمرفق 5 ميغابايت.');body.attachmentBase64=await dataUrl(file);}await api.request('/customer/treatment-requests/'+encodeURIComponent(state.selected)+'/messages',{method:'POST',body});f.reset();await loadMessages();}catch(err){notify(err.message,true);}finally{button.disabled=false;}});
$('refresh-requests').addEventListener('click',()=>loadRequests().catch(e=>notify(e.message,true)));
$('close-detail').addEventListener('click',()=>{$('request-detail').hidden=true;state.selected=null;stopPolling();});
window.addEventListener('pagehide',()=>{stopPolling();if(state.previewUrl)URL.revokeObjectURL(state.previewUrl);});
selectMode('prescription_image');startWorkspace(()=>loadRequests());
