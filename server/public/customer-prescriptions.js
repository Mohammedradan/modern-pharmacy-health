import { api, startWorkspace } from './platform-shell.js';

const $ = id => document.getElementById(id);
const labels = Object.freeze({
  pending_review: 'بانتظار مراجعة الصيدلي',
  in_review: 'قيد المراجعة الصيدلانية',
  approved: 'تمت الموافقة',
  rejected: 'تحتاج إلى إعادة الإرسال'
});
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png']);
const state = {
  items: [],
  selectedFile: null,
  previewUrl: null,
  viewerUrl: null,
  uploading: false
};

function commandKey(form) {
  if (!form.dataset.idempotencyKey) form.dataset.idempotencyKey = crypto.randomUUID();
  return form.dataset.idempotencyKey;
}
function resetCommandKey(form) { delete form.dataset.idempotencyKey; }
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function notify(text, error = false) {
  const box = $('message');
  box.textContent = text;
  box.className = 'message visible' + (error ? ' error' : '');
}
function feedback(text, error = false) {
  const node = $('feedback');
  node.textContent = text;
  node.classList.toggle('error', error);
}
function formatDate(value) {
  if (!value) return '—';
  try {
    const stamp = new Date(value);
    if (!Number.isFinite(stamp.getTime())) return '—';
    return new Intl.DateTimeFormat('ar-YE-u-nu-latn', {
      dateStyle: 'medium', timeStyle: 'short'
    }).format(stamp);
  } catch { return '—'; }
}
function formatSize(bytes) {
  return new Intl.NumberFormat('ar-YE-u-nu-latn', { maximumFractionDigits: 1 })
    .format(bytes / 1024) + ' كيلوبايت';
}
function statusLabel(status) { return labels[status] || 'حالة غير معروفة'; }

const uploadForm = $('upload-form');
const galleryInput = $('image-gallery');
const cameraInput = $('image-camera');
const submitButton = $('submit-upload');
const pickerButtons = [
  $('choose-camera'), $('choose-gallery'), $('replace-camera'), $('replace-gallery'), $('remove-image')
];

function clearPreviewUrl() {
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = null;
}
function clearSelectedFile() {
  state.selectedFile = null;
  clearPreviewUrl();
  galleryInput.value = '';
  cameraInput.value = '';
  $('image-selection').hidden = true;
  $('image-preview').removeAttribute('src');
  $('selected-file-name').textContent = '—';
  $('selected-file-size').textContent = '';
  submitButton.disabled = true;
  resetCommandKey(uploadForm);
}
function setPickerBusy(busy) {
  for (const button of pickerButtons) button.disabled = busy;
  submitButton.disabled = busy || !state.selectedFile;
}
function setSelectedFile(file) {
  if (!file) return;
  if (!ALLOWED_IMAGE_TYPES.has(file.type) || file.size <= 0 || file.size > MAX_FILE_BYTES) {
    clearSelectedFile();
    feedback('الصورة غير مقبولة. اختر JPG أو PNG بحجم أكبر من صفر ولا يتجاوز 5 ميغابايت.', true);
    return;
  }
  clearPreviewUrl();
  state.selectedFile = file;
  state.previewUrl = URL.createObjectURL(file);
  $('image-preview').src = state.previewUrl;
  $('selected-file-name').textContent = file.name || 'صورة الوصفة';
  $('selected-file-size').textContent = formatSize(file.size);
  $('image-selection').hidden = false;
  submitButton.disabled = state.uploading;
  feedback('تم اختيار الصورة. راجع المعاينة قبل الإرسال.');
  resetCommandKey(uploadForm);
}

function openPicker(kind) {
  if (state.uploading) return;
  const input = kind === 'camera' ? cameraInput : galleryInput;
  input.click();
}
$('choose-camera').addEventListener('click', () => openPicker('camera'));
$('replace-camera').addEventListener('click', () => openPicker('camera'));
$('choose-gallery').addEventListener('click', () => openPicker('gallery'));
$('replace-gallery').addEventListener('click', () => openPicker('gallery'));
$('remove-image').addEventListener('click', () => {
  if (state.uploading) return;
  clearSelectedFile();
  feedback('تمت إزالة الصورة. اختر صورة أخرى قبل الإرسال.');
});
$('order-id').addEventListener('change', () => resetCommandKey(uploadForm));
for (const input of [galleryInput, cameraInput]) {
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (!file) return; // Picker cancelled: keep the previous valid selection.
    setSelectedFile(file);
    for (const other of [galleryInput, cameraInput]) {
      if (other !== input) other.value = '';
    }
  });
  input.addEventListener('input', () => resetCommandKey(uploadForm));
}

async function loadOrders() {
  const result = await api.request('/customer/orders');
  const select = $('order-id');
  select.replaceChildren(new Option('بدون طلب مرتبط', ''));
  for (const order of result.orders || []) {
    select.add(new Option(order.orderNumber + ' · ' + order.status, order.id));
  }
}

async function loadPrescriptions() {
  const result = await api.request('/customer/prescriptions');
  state.items = result.prescriptions || [];
  render();
}

function render() {
  const root = $('prescriptions');
  root.replaceChildren();
  if (!state.items.length) {
    root.append(el('p', 'empty-state', 'لا توجد وصفات مرفوعة حتى الآن.'));
    return;
  }
  for (const [index, item] of state.items.entries()) {
    const card = el('article', 'ticket-card');
    const heading = el('div', 'ticket-heading');
    heading.append(
      el('strong', '', 'الوصفة رقم ' + (index + 1)),
      el('span', 'status-chip', statusLabel(item.status))
    );
    card.append(heading, el('p', 'muted',
      formatDate(item.submittedAt) + ' · ' +
      (item.mimeType === 'image/png' ? 'PNG' : 'JPG') + ' · ' +
      formatSize(item.sizeBytes)));
    const button = el('button', 'secondary', 'عرض الصورة');
    button.type = 'button';
    button.setAttribute('aria-label', 'عرض صورة الوصفة رقم ' + (index + 1));
    button.addEventListener('click', () => viewImage(item.id));
    card.append(button);
    root.append(card);
  }
}

async function viewImage(id) {
  try {
    const blob = await api.request(
      '/customer/prescriptions/' + encodeURIComponent(id) + '/image',
      { responseType: 'blob' }
    );
    closeImage();
    state.viewerUrl = URL.createObjectURL(blob);
    $('prescription-image').src = state.viewerUrl;
    $('image-viewer').hidden = false;
  } catch (error) {
    notify(error.message || 'تعذر عرض صورة الوصفة.', true);
  }
}

function closeImage() {
  $('image-viewer').hidden = true;
  $('prescription-image').removeAttribute('src');
  if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
  state.viewerUrl = null;
}

uploadForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (state.uploading) return;
  const file = state.selectedFile;
  if (!file) {
    feedback('اختر صورة بالكاميرا أو من المعرض أولاً.', true);
    return;
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.type) || file.size <= 0 || file.size > MAX_FILE_BYTES) {
    clearSelectedFile();
    feedback('اختر صورة JPG أو PNG لا تتجاوز 5 ميغابايت.', true);
    return;
  }

  state.uploading = true;
  setPickerBusy(true);
  feedback('جارٍ إرسال الصورة للمراجعة الصيدلانية…');
  try {
    const orderId = String(new FormData(uploadForm).get('orderId') || '');
    const result = await api.request(
      '/customer/prescriptions' + (orderId ? '?orderId=' + encodeURIComponent(orderId) : ''),
      {
        method: 'POST',
        rawBody: file,
        contentType: file.type,
        idempotencyKey: commandKey(uploadForm)
      }
    );
    resetCommandKey(uploadForm);
    clearSelectedFile();
    uploadForm.reset();
    feedback(result.replayed
      ? 'تم تأكيد إرسال الوصفة السابقة.'
      : 'تم إرسال الوصفة إلى قائمة المراجعة الصيدلانية بنجاح.');
    try {
      await loadPrescriptions();
    } catch {
      notify('تم إرسال الوصفة، لكن تعذر تحديث السجل. استخدم زر التحديث لمراجعة الحالة.', true);
    }
  } catch (error) {
    feedback(error.message || 'تعذر إرسال الوصفة. يمكنك إعادة المحاولة بالصورة نفسها.', true);
  } finally {
    state.uploading = false;
    setPickerBusy(false);
  }
});

$('refresh').addEventListener('click', () => {
  loadPrescriptions().catch(error => notify(error.message || 'تعذر تحديث سجل الوصفات.', true));
});
$('close-image').addEventListener('click', closeImage);
window.addEventListener('pagehide', () => {
  clearPreviewUrl();
  if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
  state.viewerUrl = null;
});

startWorkspace(() => Promise.all([loadOrders(), loadPrescriptions()]));
