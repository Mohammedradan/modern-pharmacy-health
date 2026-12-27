import { confirmDialog } from './platform-shell.js';
import { createTreatmentChat } from './treatment-chat.js';
import { treatmentReviewStages } from './treatment-stages.js';

/**
 * Pharmacist treatment-request review workspace, mounted inside
 * prescriptions.html as a second tab.
 *
 * Layout (split workspace):
 *   queue + filters  |  patient facts + protected image viewer
 *                    |  tabs: pricing/alternatives  ·  live conversation
 *
 * Every DOM text write goes through textContent, so patient-supplied notes,
 * medicine names and messages cannot inject markup into the staff console.
 */

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const TYPE_LABELS = {
  prescription_image: 'صورة وصفة', medicine_name: 'اسم دواء', symptom_consultation: 'استشارة أعراض'
};
const STATUS_LABELS = {
  submitted: 'جديد', under_review: 'قيد المراجعة', needs_info: 'يحتاج توضيحاً', quoted: 'بانتظار موافقة المريض',
  approved: 'معتمد', converted_to_order: 'مكتمل', rejected: 'مرفوض', cancelled: 'ملغى'
};
const FILTERS = [
  ['all', 'الكل'], ['new', 'جديد'], ['unread', 'رسائل غير مقروءة'],
  ['awaiting_patient', 'بانتظار موافقة المريض'], ['needs_info', 'يحتاج توضيح'], ['completed', 'مكتمل']
];
const QUICK_REPLIES = [
  'يرجى توضيح العمر أو الوزن لتأكيد الجرعة.',
  'الصنف الأصلي غير متوفر حالياً وأضفنا لك بديلاً مطابقاً بنفس المادة الفعالة.',
  'يرجى إرسال صورة أوضح لاسم الدواء بالروشتة.',
  'تم تثبيت الجرعة المطلوبة؛ يرجى مراجعة التسعيرة واعتمادها.'
];
const CLOSED = new Set(['rejected', 'cancelled', 'converted_to_order']);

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
  try { return new Intl.DateTimeFormat('ar-YE-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }).format(date); }
  catch { return String(value); }
}
function bidiLtr(value) {
  const node = el('bdi');
  node.dir = 'ltr';
  node.textContent = String(value ?? '');
  return node;
}
function formatPhone(value) {
  const compact = String(value || '').trim().replace(/[\s()-]/g, '');
  const match = /^\+(\d{3})(\d{3})(\d{3})(\d{3})$/.exec(compact);
  return match ? '+' + match[1] + ' ' + match[2] + ' ' + match[3] + ' ' + match[4] : compact;
}
function formatCompactDate(value, withYear = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  const day = pad(date.getDate()) + '/' + pad(date.getMonth() + 1) + (withYear ? '/' + date.getFullYear() : '');
  return day + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}
function currencyName(code) { return ({ YER: 'ريال يمني', SAR: 'ريال سعودي', USD: 'دولار أمريكي' })[code] || code || ''; }
function formatMinor(value, scale = 2, currency = 'YER') {
  try {
    const amount = BigInt(value);
    const divisor = 10n ** BigInt(scale);
    const whole = amount / divisor;
    const fraction = (amount % divisor).toString().padStart(scale, '0');
    return (scale ? whole.toString() + '.' + fraction : whole.toString()) + ' ' + currencyName(currency);
  } catch { return String(value ?? '') + ' ' + currencyName(currency); }
}

export function createTreatmentReviewBoard({ api, root, notify = () => {}, canReview = false, canRoutePartner = false, onCounts, onDetail, hostStages = false, confirm = confirmDialog }) {
  if (typeof api?.request !== 'function') throw new TypeError('A platform API client is required.');
  if (!root || typeof root.replaceChildren !== 'function') throw new TypeError('A review root element is required.');

  const state = {
    filter: 'all', type: 'all', search: '',
    requests: [], selectedId: null, detail: null,
    quote: [], catalog: [], branchId: null,
    chat: null, chatChannel: null, objectUrl: null,
    zoom: 1, rotation: 0, busy: false, tab: 'pricing', summary: null
  };

  /* -------------------------------------------------------------- layout */
  const toolbar = el('div', 'toolbar');
  const filterRow = el('div', 'tr-filter-row');
  const chips = new Map();
  for (const [key, label] of FILTERS) {
    const chip = el('button', 'tr-chip');
    chip.type = 'button';
    chip.dataset.filter = key;
    chip.setAttribute('aria-pressed', String(key === 'all'));
    chip.append(el('span', 'tr-chip-label', label), el('span', 'tr-count', '0'));
    chip.addEventListener('click', () => {
      applyFilter(key).catch(error => notify(error.message, true));
    });
    chips.set(key, chip);
    filterRow.append(chip);
  }
  const searchField = el('input');
  searchField.type = 'search';
  searchField.placeholder = 'ابحث بالاسم أو الدواء…';
  searchField.setAttribute('aria-label', 'بحث في طابور طلبات العلاج');
  let searchTimer = null;
  searchField.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = searchField.value.trim(); loadQueue().catch(() => {}); }, 260);
  });
  const typeField = el('select');
  typeField.setAttribute('aria-label', 'تصفية حسب نوع الطلب');
  for (const [value, label] of [['all', 'كل الأنواع'], ['prescription_image', 'صورة وصفة'],
    ['medicine_name', 'اسم دواء'], ['symptom_consultation', 'استشارة أعراض']]) {
    const option = el('option', '', label);
    option.value = value;
    typeField.append(option);
  }
  typeField.addEventListener('change', () => { state.type = typeField.value; loadQueue().catch(() => {}); });
  const toolbarRow = el('div', 'tr-grid-2 tr-filter-fields');
  toolbarRow.append(searchField, typeField);
  toolbar.append(filterRow, toolbarRow);

  const workspace = el('div', 'tr-workspace');
  const queuePanel = el('section', 'panel tr-queue-panel');
  const queueHead = el('div', 'section-heading');
  const refresh = el('button', 'secondary tr-refresh-btn');
  refresh.type = 'button';
  refresh.append(svgIcon('refresh'), 'تحديث');
  refresh.addEventListener('click', () => loadQueue().catch(error => notify(error.message, true)));
  queueHead.append(el('h2', '', 'طابور الطلبات'), refresh);
  const queue = el('div', 'tr-queue');
  queuePanel.append(queueHead, queue);

  const detailPanel = el('section', 'panel tr-detail-panel');
  const detailRoot = el('div', 'tr-review');
  detailPanel.append(detailRoot);
  workspace.append(queuePanel, detailPanel);
  root.replaceChildren(toolbar, workspace);

  function detailPlaceholder(text) {
    const empty = el('div', 'tr-empty');
    empty.append(svgIcon('clipboard'), el('p', '', text));
    detailRoot.replaceChildren(empty);
  }
  detailPlaceholder('اختر طلب علاج من الطابور لبدء المراجعة والمحادثة.');

  /* --------------------------------------------------------------- queue */
  function renderQueue() {
    queue.replaceChildren();
    if (!state.requests.length) {
      const empty = el('div', 'tr-empty');
      empty.append(svgIcon('inbox'), el('p', '', 'لا توجد طلبات مطابقة للمرشح الحالي.'));
      queue.append(empty);
      return;
    }
    for (const item of state.requests) {
      const button = el('button', 'tr-queue-item');
      button.type = 'button';
      button.setAttribute('aria-current', String(item.id === state.selectedId));
      const statusText = STATUS_LABELS[item.status] || item.status;
      const top = el('strong', 'tr-q-top');
      top.append(el('span', 'tr-q-person', item.customerName || 'مريض'));
      if (item.unreadStaffMessages > 0) top.append(el('span', 'tr-badge unread', String(item.unreadStaffMessages)));
      const statusRow = el('div', 'tr-q-badges');
      statusRow.append(el('span', 'tr-badge st-' + item.status, statusText));
      if (item.partnerReturnBadge) statusRow.append(el('span', 'tr-badge tr-partner-return', item.partnerReturnBadge));

      const medicine = item.medicineName
        || (item.requestType === 'prescription_image' ? 'صورة وصفة طبية' : item.requestType === 'symptom_consultation' ? 'استشارة أعراض' : TYPE_LABELS[item.requestType]);
      const detailText = medicine + (item.dosageQuantity ? ' · ' + item.dosageQuantity : '');
      const detail = el('small', 'tr-q-detail', detailText);

      const foot = el('small', 'tr-q-foot');
      const phoneNode = bidiLtr(formatPhone(item.customerPhone || '—'));
      phoneNode.classList.add('tr-q-phone');
      const timeNode = bidiLtr(formatCompactDate(item.lastMessageAt || item.updatedAt));
      timeNode.classList.add('tr-q-time');
      foot.append(phoneNode, document.createTextNode(' · '), timeNode);

      button.setAttribute('aria-label',
        (item.customerName || 'مريض') + '، ' + statusText + '، ' + medicine
        + (item.unreadStaffMessages > 0 ? '، ' + item.unreadStaffMessages + ' رسالة غير مقروءة' : ''));
      button.append(top, detail, statusRow, foot);
      button.addEventListener('click', () => select(item.id, true).catch(error => notify(error.message, true)));
      queue.append(button);
    }
  }

  function renderChips() {
    const counts = { all: state.requests.length };
    for (const item of state.requests) {
      if (item.status === 'submitted') counts.new = (counts.new || 0) + 1;
      if (item.status === 'quoted') counts.awaiting_patient = (counts.awaiting_patient || 0) + 1;
      if (item.status === 'needs_info') counts.needs_info = (counts.needs_info || 0) + 1;
      if (item.status === 'converted_to_order') counts.completed = (counts.completed || 0) + 1;
      if (item.unreadStaffMessages > 0) counts.unread = (counts.unread || 0) + 1;
    }
    for (const [key, chip] of chips) {
      const count = counts[key] || 0;
      chip.querySelector('.tr-count').textContent = String(count);
      chip.disabled = false;
    }
  }

  function applyFilter(key) {
    if (!FILTERS.some(([name]) => name === key)) return Promise.resolve();
    state.filter = key;
    for (const [name, other] of chips) other.setAttribute('aria-pressed', String(name === key));
    return loadQueue();
  }

  async function loadQueue() {
    const params = new URLSearchParams({ filter: state.filter, limit: '100' });
    if (state.type !== 'all') params.set('type', state.type);
    if (state.search) params.set('search', state.search);
    const result = await api.request('/treatment-requests?' + params.toString());
    state.requests = result.requests || [];
    state.summary = result.summary && typeof result.summary === 'object' ? result.summary : null;
    state.branchId = result.branchId || state.branchId;
    if (state.selectedId && !state.requests.some(item => item.id === state.selectedId)) {
      state.selectedId = null;
      state.detail = null;
      teardownChat();
      detailPlaceholder('اختر طلب علاج من الطابور لبدء المراجعة والمحادثة.');
    }
    renderQueue();
    renderChips();
    if (typeof onCounts === 'function') onCounts(state.summary);
  }

  /* --------------------------------------------------------- detail view */
  function teardownChat() {
    if (state.chat) { state.chat.destroy(); state.chat = null; }
    state.chatChannel = null;
  }
  function revokePreview() {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }

  async function select(id, scrollToDetail = false) {
    revokePreview();
    teardownChat();
    state.selectedId = id;
    state.quote = [];
    state.zoom = 1;
    state.rotation = 0;
    state.tab = 'pricing';
    const result = await api.request('/treatment-requests/' + encodeURIComponent(id));
    state.detail = result.request;
    state.quote = (result.request.items || []).map(item => ({ ...item }));
    renderQueue();
    renderDetail();
    const index = state.requests.findIndex(item => item.id === id);
    if (index >= 0) state.requests[index] = { ...state.requests[index], unreadStaffMessages: 0 };
    renderChips();
    if (scrollToDetail && typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 1060px)').matches) {
      detailPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function reloadDetail() {
    if (!state.selectedId) return;
    const result = await api.request('/treatment-requests/' + encodeURIComponent(state.selectedId));
    state.detail = result.request;
    renderDetail();
  }

  /**
   * Five-step linear stepper from treatment-stages.js. Step 2's live stock
   * and alternative checks render in the availability/pricing sections below;
   * step 4 gains a reminder action while the patient approval is pending.
   */
  function stageStepper(request) {
    const wrap = el('section', 'tr-stages-wrap');
    wrap.setAttribute('aria-label', 'مراحل معالجة طلب العلاج');
    const list = el('ol', 'tr-stages');
    treatmentReviewStages(request).forEach((stage, index) => {
      const item = el('li', 'tr-stage');
      item.dataset.state = stage.state;
      item.dataset.stage = stage.key;
      if (stage.state === 'current') item.setAttribute('aria-current', 'step');
      const dot = el('span', 'tr-stage-dot');
      dot.setAttribute('aria-hidden', 'true');
      if (stage.state === 'done') dot.append(svgIcon('check'));
      else dot.textContent = String(index + 1);
      const text = el('span', 'tr-stage-text');
      const hint = stage.hint ? ' · ' + stage.hint : '';
      text.append(el('strong', '', stage.label), el('small', '', hint.trim()));
      item.append(dot, text);
      list.append(item);
    });
    wrap.append(list);
    if (canReview && request.status === 'quoted') {
      const row = el('div', 'tr-remind-row');
      const remind = el('button', 'secondary tr-remind-btn');
      remind.type = 'button';
      remind.append(svgIcon('send'), 'إرسال تذكير للمريض');
      remind.addEventListener('click', async () => {
        remind.disabled = true;
        try {
          await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/remind', { method: 'POST', body: {} });
          notify('تم إرسال تذكير للمريض بانتظار اعتماد التسعيرة.');
          await Promise.all([loadQueue(), reloadDetail(), state.chat?.refresh()]);
        } catch (error) {
          notify(error.message || 'تعذر إرسال التذكير.', true);
          remind.disabled = false;
        }
      });
      row.append(remind);
      if (request.quotedAt) row.append(el('small', 'tr-remind-hint', 'بانتظار الموافقة منذ ' + formatDate(request.quotedAt)));
      wrap.append(row);
    }
    return wrap;
  }

  function patientFacts(request) {
    const wrap = el('div', 'tr-patient-card');
    const head = el('div', 'tr-card-head');
    const title = el('div', 'tr-card-title');
    const meta = el('p', 'tr-card-meta');
    meta.append(el('span', '', 'أُرسل في'), bidiLtr(formatCompactDate(request.createdAt, true)));
    title.append(el('h2', '', request.customer?.name || 'مريض'), meta);
    head.append(title, el('span', 'tr-badge st-' + request.status, STATUS_LABELS[request.status] || request.status));
    if (request.partnerReturnBadge) head.append(el('span', 'tr-badge tr-partner-return', request.partnerReturnBadge));
    wrap.append(head);

    if (canRoutePartner && !CLOSED.has(request.status)) {
      const route = el('button', 'tr-route-partner-btn');
      route.type = 'button';
      route.append('تحويل إلى صيدلي شريك');
      route.addEventListener('click', () => openPartnerRouteDialog(request).catch(error => notify(error.message, true)));
      wrap.append(route);
    }
    if (canReview && request.status === 'submitted') {
      const claim = el('button', 'primary tr-claim-btn');
      claim.type = 'button';
      claim.append(svgIcon('clipboard'), 'استلام المراجعة');
      claim.addEventListener('click', async () => {
        claim.disabled = true;
        try {
          await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/review', { method: 'POST', body: {} });
          notify('تم استلام المراجعة وإشعار المريض أن الصيدلي يراجع الطلب الآن.');
          await Promise.all([loadQueue(), reloadDetail()]);
        } catch (error) {
          notify(error.message || 'تعذر استلام المراجعة.', true);
          claim.disabled = false;
        }
      });
      wrap.append(claim);
    }

    const grid = el('div', 'tr-patient-grid');
    const push = (label, value, ltr = false) => {
      if (value === null || value === undefined || value === '') return;
      const cell = el('div', 'tr-cell');
      const strong = el('strong');
      if (ltr) strong.append(bidiLtr(value)); else strong.textContent = String(value);
      cell.append(el('small', '', label), strong);
      grid.append(cell);
    };
    push('هاتف المريض', formatPhone(request.customer?.phone || request.customer?.normalizedPhone || '') || '—', true);
    push('نوع الطلب', TYPE_LABELS[request.requestType]);
    push('اسم الدواء', request.medicineName);
    push('الكمية أو التركيز', request.dosageQuantity);
    push('مدة الأعراض', request.symptomDuration);
    push('الفئة العمرية', ({ child: 'طفل', teen: 'مراهق', adult: 'بالغ', elderly: 'كبير سن' })[request.ageGroup]);
    push('الحساسية الدوائية', request.allergies || 'لا يوجد');
    push('الأمراض المزمنة', request.chronicConditions || 'لا يوجد');
    push('مطابقة الوصفة', request.prescriptionVerifiedAt ? 'مؤشرة ومطابقة' : 'لم تُؤشر بعد');
    wrap.append(grid);
    if (request.symptomsDescription) {
      wrap.append(el('p', 'tr-fact-note', 'الأعراض: ' + request.symptomsDescription));
    }
    if (request.patientNote) wrap.append(el('p', 'tr-fact-note', 'ملاحظة المريض: ' + request.patientNote));
    if (request.rejectionReason) wrap.append(el('p', 'tr-safety', 'سبب الرفض: ' + request.rejectionReason));
    if (request.order) {
      wrap.append(el('p', 'tr-order-note', 'تم تحويل الطلب إلى أمر شراء ' + request.order.orderNumber + ' · الحالة ' + request.order.status + '.'));
    }
    return wrap;
  }

  function imageViewer(request) {
    const viewer = el('div', 'tr-viewer');
    const stage = el('div', 'tr-viewer-stage');
    const tools = el('div', 'tr-viewer-tools');
    const pdf = request.attachment?.mimeType === 'application/pdf';
    let image = null;

    if (!request.attachment) {
      viewer.classList.add('no-attachment');
      const none = el('p', 'tr-pdf');
      none.append(svgIcon('info'), el('span', '', 'لا يوجد مرفق مرئي لهذا الطلب.'));
      stage.append(none);
    } else if (pdf) {
      const open = el('button', 'secondary');
      open.type = 'button';
      open.append(svgIcon('download'), 'فتح مستند PDF المحمي');
      open.addEventListener('click', async () => {
        try {
          const blob = await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/attachment', { responseType: 'blob' });
          const url = URL.createObjectURL(blob);
          window.open(url, '_blank', 'noopener');
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (error) { notify(error.message || 'تعذر فتح المستند.', true); }
      });
      stage.append(el('p', 'tr-pdf', 'مستند PDF محمي · ' + Math.ceil(request.attachment.sizeBytes / 1024) + ' كيلوبايت'));
      tools.append(open);
    } else {
      const prompt = el('p', 'tr-pdf');
      prompt.append(svgIcon('prescription'), el('span', '', 'اضغط «عرض الصورة المحمية» للاطلاع على الوصفة المرفقة.'));
      stage.append(prompt);
      const zoomOut = el('button', 'secondary');
      zoomOut.type = 'button'; zoomOut.append(svgIcon('zoom-out'), 'تصغير');
      const zoomIn = el('button', 'secondary');
      zoomIn.type = 'button'; zoomIn.append(svgIcon('zoom-in'), 'تكبير');
      const rotate = el('button', 'secondary');
      rotate.type = 'button'; rotate.append(svgIcon('rotate'), 'تدوير');
      const scale = el('span', 'tr-viewer-scale', '100%');
      const reset = el('button', 'secondary');
      reset.type = 'button'; reset.append(svgIcon('refresh'), 'إعادة ضبط');
      const apply = () => {
        if (!image) return;
        image.style.transform = 'rotate(' + state.rotation + 'deg) scale(' + state.zoom + ')';
        scale.textContent = Math.round(state.zoom * 100) + '%';
      };
      zoomIn.addEventListener('click', () => { state.zoom = Math.min(4, state.zoom + 0.25); apply(); });
      zoomOut.addEventListener('click', () => { state.zoom = Math.max(0.5, state.zoom - 0.25); apply(); });
      rotate.addEventListener('click', () => { state.rotation = (state.rotation + 90) % 360; apply(); });
      reset.addEventListener('click', () => { state.zoom = 1; state.rotation = 0; apply(); });
      tools.append(zoomIn, zoomOut, rotate, reset, scale);

      const load = el('button', 'primary');
      load.type = 'button';
      load.append(svgIcon('eye'), 'عرض الصورة المحمية');
      load.addEventListener('click', async () => {
        load.disabled = true;
        try {
          const blob = await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/attachment', { responseType: 'blob' });
          revokePreview();
          state.objectUrl = URL.createObjectURL(blob);
          image = el('img');
          image.src = state.objectUrl;
          image.alt = 'صورة الوصفة المحمية';
          stage.replaceChildren(image);
          apply();
        } catch (error) {
          notify(error.message || 'تعذر عرض الصورة.', true);
          load.disabled = false;
        }
      });
      tools.prepend(load);
    }
    viewer.append(stage, tools);

    // A rejected or cancelled request can no longer be verified; an earlier verification stays visible.
    const verifiable = request.prescriptionVerifiedAt || !['rejected', 'cancelled'].includes(request.status);
    if (canReview && verifiable && request.attachment && ['prescription_image', 'medicine_name', 'symptom_consultation'].includes(request.requestType)) {
      const verify = el('button', 'secondary');
      verify.type = 'button'; verify.className = 'secondary tr-verify-btn'; verify.append(svgIcon('check'), request.prescriptionVerifiedAt ? 'مطابقة الوصفة مؤشرة' : 'تأشير مطابقة الوصفة');
      verify.disabled = Boolean(request.prescriptionVerifiedAt);
      verify.addEventListener('click', async () => {
        verify.disabled = true;
        try {
          await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/verify-prescription', {
            method: 'POST', body: { note: 'أشّر الصيدلي مطابقة الوصفة مع الأصناف المطلوبة.' }
          });
          notify('تم تسجيل تأشير مطابقة الوصفة في سجل التدقيق.');
          await reloadDetail();
        } catch (error) {
          notify(error.message || 'تعذر تسجيل التأشير.', true);
          verify.disabled = false;
        }
      });
      viewer.append(verify);
    }
    return viewer;
  }

  async function openPartnerRouteDialog(request) {
    const queue = await api.request('/partner/routing-queue?limit=50');
    const partners = queue.partners || [];
    if (!partners.length) { notify('لا توجد صيدليات شريكة معتمدة حالياً.', true); return; }
    const dialog = el('dialog', 'form-dialog');
    dialog.setAttribute('aria-label', 'تحويل طلب العلاج إلى صيدلي شريك');
    const form = el('form');
    form.append(el('h2', '', 'تحويل إلى صيدلي شريك'));
    form.append(el('p', 'tr-note-banner', 'لا تُشارك إلا بيانات الدواء أو خطوط التسعير. الأعراض والحساسية والأمراض المزمنة والمرفقات الطبية لا تُرسل للشريك أبداً.'));
    const label = el('label', '', 'الصيدلية الشريكة المعتمدة');
    const select = el('select');
    for (const partner of partners) {
      const option = el('option', '', partner.businessName + (partner.areaText ? ' · ' + partner.areaText : ''));
      option.value = partner.profileId;
      select.append(option);
    }
    label.append(select);
    form.append(label);
    const consentLabel = el('label', '', 'أؤكد وجود موافقة صريحة من المريض على المشاركة الخارجية');
    const consent = el('input');
    consent.type = 'checkbox';
    consentLabel.prepend(consent);
    form.append(consentLabel);
    const actions = el('div', 'dialog-actions');
    const submit = el('button', 'primary', 'إرسال إلى الشريك');
    submit.type = 'submit';
    const cancel = el('button', 'secondary', 'إلغاء');
    cancel.type = 'button';
    cancel.addEventListener('click', () => dialog.close());
    actions.append(submit, cancel);
    form.append(actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!consent.checked) { notify('يلزم موافقة صريحة من المريض قبل التحويل.', true); return; }
      submit.disabled = true;
      try {
        await api.request('/partner/route', { method: 'POST', body: {
          sourceType: 'treatment_request', sourceId: request.id,
          partnerProfileId: select.value, consentGranted: true
        } });
        dialog.close();
        notify('تم تحويل طلب العلاج إلى الشريك (مهلة الرد 4 ساعات).');
        await Promise.all([loadQueue(), reloadDetail()]);
      } catch (error) {
        notify(error.message || 'تعذر تحويل الطلب.', true);
        submit.disabled = false;
      }
    });
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }

  /* ------------------------------------------------------------- pricing */
  function pricingPanel(request) {
    const panel = el('div', 'tr-panel tr-pricing-panel');
    panel.id = 'tr-panel-pricing';
    if (!canReview) {
      panel.append(el('p', 'tr-note-banner', 'حسابك يقرأ طلبات العلاج فقط؛ التسعير والتأشير والرد الصيدلاني تتطلب صلاحية treatment_requests.review.'));
      if (request.quote?.items?.length) panel.append(el('p', 'muted', 'التسعيرة الحالية محفوظة لدى الصيدلي المختص.'));
      return panel;
    }
    if (CLOSED.has(request.status)) {
      panel.append(el('p', 'tr-note-banner', request.status === 'converted_to_order'
        ? 'تم اعتماد هذا الطلب وتحويله إلى أمر شراء. التسعيرة والمحادثة محفوظتان كمرجع.'
        : 'الطلب مغلق؛ لا يمكن تعديل التسعيرة أو إرسال عرض جديد.'));
      // The server refuses every pricing action from here on, so only show what was saved.
      panel.append(...savedQuote(request));
      return panel;
    }

    const searchWrap = el('div', 'tr-field tr-suggest-wrap');
    const label = el('label', '', 'إضافة صنف من دليل الصيدلية');
    const search = el('input');
    search.type = 'search';
    search.placeholder = 'ابحث باسم الصنف أو المادة الفعالة';
    search.setAttribute('aria-label', 'بحث أصناف الصيدلية لإضافتها للتسعيرة');
    const suggestions = el('ul', 'tr-suggest');
    suggestions.setAttribute('role', 'listbox');
    search.addEventListener('input', () => {
      clearTimeout(search._timer);
      const term = search.value.trim();
      search._timer = setTimeout(() => loadCatalog(term).catch(() => {}), 220);
    });
    search.addEventListener('focus', () => {
      loadCatalog(search.value.trim()).catch(() => {});
    });
    search.addEventListener('keydown', event => {
      if (event.key === 'Escape') { suggestions.replaceChildren(); }
    });
    searchWrap.addEventListener('focusout', event => {
      if (!searchWrap.contains(event.relatedTarget)) suggestions.replaceChildren();
    });
    searchWrap.append(label, search, suggestions);
    panel.append(searchWrap);

    const cartList = el('div', 'tr-cart-list');
    const totalRow = el('div', 'tr-total-row');
    const totalValue = el('strong', '', '—');
    totalRow.append(el('span', '', 'إجمالي العرض'), totalValue);
    const notesField = el('div', 'tr-field');
    const notes = el('textarea');
    notes.rows = 2; notes.maxLength = 1500;
    notes.placeholder = 'ملاحظات الصيدلي الظاهرة للمريض (اختياري)';
    notes.value = request.pharmacistNotes || '';
    notesField.append(el('label', '', 'ملاحظات الصيدلي'), notes);
    const usageField = el('div', 'tr-field');
    const usage = el('textarea');
    usage.rows = 2; usage.maxLength = 1500;
    usage.placeholder = 'تعليمات الاستخدام والجرعة';
    usage.value = request.usageInstructions || '';
    usageField.append(el('label', '', 'تعليمات الاستخدام'), usage);

    const actionRow = el('div', 'tr-actions');
    const sendQuote = el('button', 'primary');
    sendQuote.type = 'button';
    sendQuote.append(svgIcon('send'), 'إرسال التسعيرة للمريض');
    const askInfo = el('button', 'secondary');
    askInfo.type = 'button';
    askInfo.append(svgIcon('chat'), 'طلب توضيح من المريض');
    const reject = el('button', 'tr-danger');
    reject.type = 'button';
    reject.append(svgIcon('close'), 'رفض الطلب');
    actionRow.append(sendQuote, askInfo, reject);
    const reasonField = el('div', 'tr-field');
    const reason = el('textarea');
    reason.rows = 2; reason.maxLength = 1000;
    reason.placeholder = 'سبب الرفض (إلزامي، 8 أحرف على الأقل)';
    reasonField.append(el('label', '', 'سبب الرفض'), reason);
    reasonField.hidden = true;

    reject.addEventListener('click', async () => {
      if (reasonField.hidden) { reasonField.hidden = false; reason.focus(); return; }
      if (reason.value.trim().length < 8) { notify('اكتب سبب رفض واضحاً من 8 أحرف على الأقل.', true); return; }
      if (!(await confirm('تأكيد رفض طلب العلاج؟ ستُغلق المحادثة للقراءة فقط.',{title:'رفض طلب العلاج',confirmLabel:'تأكيد الرفض',destructive:true}))) return;
      try {
        await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/reject', {
          method: 'POST', body: { reason: reason.value.trim() }
        });
        notify('تم رفض الطلب وإشعار المريض بالسبب.');
        await Promise.all([loadQueue(), reloadDetail()]);
      } catch (error) { notify(error.message || 'تعذر رفض الطلب.', true); }
    });

    askInfo.addEventListener('click', async () => {
      const message = state.chatChannel?.getDraft?.() || '';
      if (message.trim().length < 3) { notify('اكتب سؤال التوضيح في حقل المحادثة أولاً.', true); return; }
      try {
        await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/request-info', {
          method: 'POST', body: { message: message.trim() }
        });
        state.chatChannel?.clearDraft?.();
        notify('تم طلب توضيح من المريض وتحديث حالة الطلب.');
        await Promise.all([loadQueue(), reloadDetail(), state.chat?.refresh()]);
      } catch (error) { notify(error.message || 'تعذر طلب التوضيح.', true); }
    });

    sendQuote.addEventListener('click', async () => {
      if (!state.quote.length) { notify('أضف صنفاً واحداً على الأقل قبل إرسال التسعيرة.', true); return; }
      sendQuote.disabled = true;
      try {
        await api.request('/treatment-requests/' + encodeURIComponent(request.id) + '/quote', {
          method: 'POST',
          body: {
            items: state.quote.map(line => ({
              productId: line.productId, productUnitId: line.productUnitId,
              quantityNumerator: line.quantityNumerator, quantityDenominator: line.quantityDenominator || '1',
              isAlternative: Boolean(line.isAlternative), dosageNote: line.dosageNote || null
            })),
            pharmacistNotes: notes.value.trim() || null,
            usageInstructions: usage.value.trim() || null
          }
        });
        notify('تم إرسال التسعيرة للمريض وإضافة رسالة نظام داخل المحادثة.');
        state.quote = [];
        await Promise.all([loadQueue(), reloadDetail(), state.chat?.refresh()]);
      } catch (error) {
        notify(error.message || 'تعذر إرسال التسعيرة.', true);
      } finally { sendQuote.disabled = false; }
    });

    panel.append(cartList, totalRow, notesField, usageField, actionRow, reasonField);
    state.pricing = { panel, cartList, totalValue, notes, usage };
    renderQuoteCart();
    return panel;
  }

  /** Read-only copy of the last sent quote; unsent edits are never shown as saved. */
  function savedQuote(request) {
    const nodes = [];
    const items = request.items || [];
    if (items.length) {
      const list = el('div', 'tr-cart-list');
      let total = 0n;
      for (const line of items) {
        const row = el('div', 'tr-cart-row');
        const info = el('div', 'tr-cart-info');
        const title = el('strong', '', line.name);
        if (line.isAlternative) title.append(el('span', 'tr-alt-flag', 'بديل'));
        const divisor = String(line.quantityDenominator || '1');
        const quantity = String(line.quantityNumerator) + (divisor === '1' ? '' : '/' + divisor);
        info.append(title,
          // The Latin SKU goes last so it cannot pull the price away from its currency.
          el('small', '', 'الكمية: ' + quantity + ' · ' + formatMinor(line.unitPriceMinor, 2, request.currencyCode) + ' · ' + line.sku));
        if (line.dosageNote) info.append(el('small', '', 'الجرعة: ' + line.dosageNote));
        row.append(info);
        list.append(row);
        try { total += BigInt(line.lineTotalMinor); } catch {}
      }
      const totalRow = el('div', 'tr-total-row');
      totalRow.append(el('span', '', 'إجمالي العرض'),
        el('strong', '', formatMinor(request.quotedTotalMinor ?? total.toString(), 2, request.currencyCode || 'YER')));
      nodes.push(list, totalRow);
    }
    if (request.pharmacistNotes) nodes.push(el('p', 'muted', 'ملاحظات الصيدلي: ' + request.pharmacistNotes));
    if (request.usageInstructions) nodes.push(el('p', 'muted', 'تعليمات الاستخدام: ' + request.usageInstructions));
    return nodes;
  }

  // The catalogue panel is long-lived: adding a product only repaints the cart, so
  // the search box, focus and any in-progress quantity edits survive the click.
  function renderQuoteCart() {
    const parts = state.pricing;
    if (!parts) return;
    const { cartList, totalValue } = parts;
    cartList.replaceChildren();
    if (!state.quote.length) {
      cartList.append(el('p', 'tr-cart-empty', 'لم تُضف أصنافاً بعد. ابحث في الدليل وأضف الصنف أو البديل مع الجرعة.'));
      totalValue.textContent = '—';
      return;
    }
    let total = 0n;
    state.quote.forEach((line, index) => {
      const row = el('div', 'tr-cart-row');
      const info = el('div', 'tr-cart-info');
      const title = el('strong', '', line.name);
      if (line.isAlternative) title.append(el('span', 'tr-alt-flag', 'بديل'));
      info.append(title, el('small', '', line.sku + ' · ' + formatMinor(line.unitPriceMinor, 2, state.detail.currencyCode)));
      try {
        total += BigInt(line.lineTotalMinor);
      } catch {}
      const controls = el('div', 'tr-cart-line');
      const qty = el('input');
      qty.type = 'number'; qty.min = '1'; qty.max = '999'; qty.step = '1';
      qty.setAttribute('aria-label', 'الكمية');
      qty.value = String(line.quantityNumerator);
      qty.addEventListener('change', () => {
        const next = Math.max(1, Math.min(999, Number(qty.value) || 1));
        line.quantityNumerator = String(next);
        line.quantityDenominator = '1';
        line.lineTotalMinor = (BigInt(line.unitPriceMinor) * BigInt(next)).toString();
        renderQuoteCart();
      });
      const remove = el('button', 'tr-remove');
      remove.type = 'button'; remove.textContent = 'حذف';
      remove.addEventListener('click', () => { state.quote.splice(index, 1); renderQuoteCart(); });
      controls.append(qty, remove);
      row.append(info, controls);
      const dose = el('div', 'tr-field');
      const doseInput = el('input');
      doseInput.placeholder = 'تعليمات الجرعة لهذا الصنف';
      doseInput.maxLength = 300;
      doseInput.value = line.dosageNote || '';
      doseInput.addEventListener('input', () => { line.dosageNote = doseInput.value.trim() || null; });
      const alt = el('label', 'tr-inline-note');
      const altBox = el('input');
      altBox.type = 'checkbox';
      altBox.checked = Boolean(line.isAlternative);
      altBox.addEventListener('change', () => { line.isAlternative = altBox.checked; renderQuoteCart(); });
      alt.append(altBox, ' بديل مقترح بنفس المادة الفعالة');
      dose.append(doseInput, alt);
      row.append(dose);
      cartList.append(row);
    });
    totalValue.textContent = formatMinor(total.toString(), 2, state.detail.currencyCode || 'YER');
  }

  async function loadCatalog(term) {
    const branch = state.branchId;
    if (!branch) return;
    const result = await api.request('/storefront/branches/' + encodeURIComponent(branch) + '/products?limit=8&search=' + encodeURIComponent(term || ''));
    state.catalog = result.products || [];
    const list = detailRoot.querySelector('#tr-panel-pricing .tr-suggest');
    if (!list) return;
    list.replaceChildren();
    for (const product of state.catalog.slice(0, 8)) {
      const unit = product.units?.find(item => item.isAvailable) || product.units?.[0];
      if (!unit) continue;
      const li = el('li');
      const button = el('button');
      button.type = 'button';
      button.setAttribute('role', 'option');
      button.append(el('strong', '', product.name),
        el('small', '', (product.genericName ? product.genericName + ' · ' : '') + formatMinor(unit.price.amountMinor, 2, unit.price.currencyCode)),
        el('small', '', unit.isAvailable ? 'متوفر · ' + unit.name : 'غير متوفر حالياً · ' + unit.name));
      if (product.requiresPrescription) button.append(el('span', 'tr-rx-flag', 'يتطلب وصفة'));
      button.addEventListener('click', () => {
        const existing = state.quote.find(line => line.productId === product.id && line.productUnitId === unit.productUnitId);
        if (existing) {
          existing.quantityNumerator = String(Number(existing.quantityNumerator) + 1);
          existing.lineTotalMinor = (BigInt(existing.unitPriceMinor) * BigInt(existing.quantityNumerator)).toString();
        } else {
          state.quote.push({
            productId: product.id, productUnitId: unit.productUnitId, name: product.name,
            sku: product.sku || '', unitPriceMinor: unit.price.amountMinor,
            quantityNumerator: '1', quantityDenominator: '1',
            lineTotalMinor: unit.price.amountMinor, requiresPrescription: Boolean(product.requiresPrescription),
            isAlternative: false, dosageNote: null
          });
        }
        list.replaceChildren();
        renderQuoteCart();
        showTab('pricing');
      });
      li.append(button);
      list.append(li);
    }
  }

  /* ------------------------------------------------------- stock check */
  /**
   * Sellable-unit availability for the requested medicine and the quoted
   * items, read from the same public catalog contract the pricing panel
   * already uses. It exposes only the boolean `isAvailable` flag the API
   * returns — never raw stock quantities.
   */
  function availabilitySection(request) {
    const itemTerms = [...new Set((request.items || [])
      .map(item => String(item.name || '').trim()).filter(Boolean))].slice(0, 10);
    const wanted = String(request.medicineName || '').trim();
    if ((!itemTerms.length && !wanted) || !state.branchId) return null;
    const section = el('section', 'tr-stock');
    section.append(el('h3', '', 'توفر المخزون'));
    const list = el('div', 'tr-stock-list');
    list.append(el('p', 'tr-stock-hint', 'جارٍ فحص توفر الأصناف…'));
    section.append(list);
    const requestId = request.id;
    const catalog = term => api.request('/storefront/branches/' + encodeURIComponent(state.branchId) +
      '/products?limit=8&search=' + encodeURIComponent(term))
      .then(result => result.products || []).catch(() => []);
    Promise.all([
      Promise.all(itemTerms.map(catalog)),
      wanted ? catalog(wanted) : Promise.resolve([])
    ]).then(([itemGroups, wantedProducts]) => {
      if (state.selectedId !== requestId || state.detail !== request) return;
      const byId = new Map();
      for (const group of [...itemGroups, wantedProducts]) {
        for (const product of group) if (!byId.has(product.id)) byId.set(product.id, product);
      }
      const quotedIds = new Set((request.items || []).map(item => item.productId));
      const rows = [];
      for (const item of request.items || []) {
        rows.push({ label: item.name, product: byId.get(item.productId) || null, unitId: item.productUnitId, tag: 'في التسعيرة' });
      }
      for (const product of wantedProducts) {
        if (!quotedIds.has(product.id)) rows.push({ label: product.name, product, unitId: null, tag: 'الصنف المطلوب' });
      }
      list.replaceChildren();
      if (!rows.length) {
        list.append(el('p', 'tr-stock-hint', 'لا توجد أصناف مطابقة في دليل المتجر.'));
        return;
      }
      for (const row of rows.slice(0, 12)) {
        const line = el('div', 'tr-stock-row');
        line.append(el('strong', '', row.label), el('small', '', row.tag));
        if (!row.product) {
          line.append(el('span', 'tr-stock-unit none', 'غير مدرج في دليل المتجر'));
        } else {
          const units = row.unitId
            ? row.product.units.filter(unit => unit.productUnitId === row.unitId)
            : row.product.units.slice(0, 3);
          if (!units.length) line.append(el('span', 'tr-stock-unit none', 'لا وحدات بيع'));
          for (const unit of units) {
            line.append(el('span', 'tr-stock-unit ' + (unit.isAvailable ? 'on' : 'off'),
              unit.name + ': ' + (unit.isAvailable ? 'متوفر' : 'غير متوفر')));
          }
        }
        list.append(line);
      }
    });
    return section;
  }

  /* ---------------------------------------------------------------- tabs */
  function showTab(tab) {
    state.tab = tab;
    for (const button of detailRoot.querySelectorAll('.tr-tab')) {
      button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    }
    detailRoot.querySelector('#tr-panel-pricing').hidden = tab !== 'pricing';
    const chatPanelEl = detailRoot.querySelector('#tr-panel-chat');
    chatPanelEl.hidden = tab !== 'chat';
    if (tab === 'chat') {
      // Initial chat history can arrive while this tab is still hidden (scrollHeight === 0);
      // jump to the latest message once the stream is laid out and visible.
      const stream = chatPanelEl.querySelector('.tr-chat-stream');
      const jumpToLatest = () => { if (stream && detailRoot.contains(stream)) stream.scrollTop = stream.scrollHeight; };
      jumpToLatest();
      setTimeout(jumpToLatest, 60);
      setTimeout(jumpToLatest, 320);
    }
  }

  function renderDetail() {
    const request = state.detail;
    if (!request) {
      if (typeof onDetail === 'function') onDetail(null);
      return detailPlaceholder('اختر طلب علاج من الطابور لبدء المراجعة والمحادثة.');
    }
    // Re-rendering the workspace must not leave an orphaned poller behind.
    teardownChat();
    state.pricing = null;
    detailRoot.replaceChildren();
    // The React shell (hostStages) renders the same stepper itself from the
    // onDetail callback; standalone legacy pages keep the board-drawn one.
    if (!hostStages) detailRoot.append(stageStepper(request));
    detailRoot.append(patientFacts(request), imageViewer(request));
    if (typeof onDetail === 'function') onDetail(request);
    const stock = availabilitySection(request);
    if (stock) detailRoot.append(stock);

    const tabs = el('div', 'tr-tabs');
    tabs.setAttribute('role', 'tablist');
    const pricingTab = el('button', 'tr-tab');
    pricingTab.type = 'button'; pricingTab.dataset.tab = 'pricing';
    pricingTab.setAttribute('role', 'tab');
    pricingTab.append(svgIcon('pill'), 'التسعير والبدائل');
    const chatTab = el('button', 'tr-tab');
    chatTab.type = 'button'; chatTab.dataset.tab = 'chat';
    chatTab.setAttribute('role', 'tab');
    chatTab.append(svgIcon('chat'), 'المحادثة المباشرة');
    pricingTab.addEventListener('click', () => showTab('pricing'));
    chatTab.addEventListener('click', () => showTab('chat'));
    tabs.append(pricingTab, chatTab);

    const pricing = pricingPanel(request);
    const chatPanel = el('div', 'tr-panel tr-chat-panel');
    chatPanel.id = 'tr-panel-chat';
    chatPanel.hidden = true;
    const quick = el('div', 'tr-quick-replies');
    // Quick replies fill the composer, which a closed conversation no longer has.
    if (canReview && !CLOSED.has(request.status)) for (const text of QUICK_REPLIES) {
      const button = el('button', '');
      button.type = 'button';
      button.textContent = text;
      button.addEventListener('click', () => {
        state.chatChannel?.setDraft?.(text);
        showTab('chat');
      });
      quick.append(button);
    }
    if (canReview && quick.childNodes.length) {
      chatPanel.append(el('p', 'tr-section-caption', 'ردود سريعة للمريض'), quick);
    }
    const chatHost = el('div', 'tr-chat');
    chatPanel.append(chatHost);
    if ((request.history || []).length) {
      const historyBox = el('details', 'tr-history-box');
      const summaryRow = el('summary', '');
      summaryRow.append(el('span', '', 'سجل حالة الطلب'), el('bdi', 'tr-history-count', String(request.history.length)));
      summaryRow.querySelector('bdi').dir = 'ltr';
      const history = el('ul', 'tr-history');
      for (const eventRow of request.history || []) {
        const li = el('li');
        li.append(el('strong', '', (eventRow.actorName || '') + ' · ' + (STATUS_LABELS[eventRow.eventType] || eventRow.eventType)),
          el('small', '', formatDate(eventRow.occurredAt) + (eventRow.note ? ' · ' + eventRow.note : '')));
        history.append(li);
      }
      historyBox.append(summaryRow, history);
      chatPanel.append(historyBox);
    }

    detailRoot.append(tabs, pricing, chatPanel);
    showTab(state.tab === 'chat' ? 'chat' : 'pricing');

    state.chat = createTreatmentChat({
      api, root: chatHost, viewer: 'staff', requestId: request.id,
      closed: CLOSED.has(request.status),
      onStatus: () => { reloadDetail().catch(() => {}); }
    });
    // A tiny draft bridge lets the quick replies and the "طلب توضيح" action
    // reuse the composer instead of duplicating it.
    state.chatChannel = {
      getDraft: () => chatHost.querySelector('textarea')?.value || '',
      setDraft: text => { const field = chatHost.querySelector('textarea'); if (field) { field.value = text; field.focus(); } },
      clearDraft: () => { const field = chatHost.querySelector('textarea'); if (field) field.value = ''; }
    };
    state.chat.start().catch(() => {});
  }

  return Object.freeze({
    async start() {
      // Deep links from omni-search and notifications carry `?request=` and
      // `?unread=`; the hash only selects the care tab, never a request id.
      const params = new URLSearchParams(location.search);
      const initialFilter = params.get('unread') === 'true' ? 'unread' : params.get('filter');
      if (initialFilter && FILTERS.some(([name]) => name === initialFilter)) await applyFilter(initialFilter);
      else await loadQueue();
      const target = params.get('request') || location.hash.slice(1);
      if(target && state.requests.some(item=>item.id===target)) {
        await select(target);
        detailRoot.scrollIntoView();
      }
      return api;
    },
    refresh: () => loadQueue(),
    reloadDetail: () => reloadDetail(),
    setFilter: key => applyFilter(key).catch(error => notify(error.message, true)),
    destroy() {
      teardownChat();
      revokePreview();
    },
    state
  });
}
