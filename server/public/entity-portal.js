import { api, confirmDialog, icon, startWorkspace } from './platform-shell.js';

const $ = (selector) => document.querySelector(selector);

const STATUS_LABELS = Object.freeze({
  pending: 'بانتظار الموافقة',
  approved: 'معتمدة',
  rejected: 'مرفوضة',
  suspended: 'معلّقة',
  draft: 'مسودة',
  pending_review: 'بانتظار المراجعة',
  published: 'منشورة',
  paused: 'موقوفة'
});

const KIND_LABELS = { offer: 'عرض', service: 'خدمة', package: 'باقة' };

const PAGE_SIZE = 12;
const state = { profile: null, offers: null, editingOfferId: null, offset: 0, filter: 'all' };

function fmtMoney(minor, currencyCode) {
  if (minor === null || minor === undefined) return '—';
  const amount = Number(minor) / 100;
  try {
    return new Intl.NumberFormat('ar-YE-u-nu-latn', { maximumFractionDigits: 2 }).format(amount) + ' ' + (currencyCode ?? '');
  } catch {
    return amount + ' ' + (currencyCode ?? '');
  }
}

function fmtDate(value) {
  if (!value) return '—';
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return value;
  try {
    return new Intl.DateTimeFormat('ar-YE-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(stamp));
  } catch {
    return value;
  }
}

function safeIcon(name) {
  const KNOWN = new Set(['building','bank','store','gift','star','user','customers','branches','dashboard','globe','settings','support','pause','play','prescription','courier','purchasing','inventory','catalog']);
  const aliases = { pharmacy:'store', hospital:'building', clinic:'building', medicine:'prescription', pill:'prescription', company:'building', supplier:'purchasing', delivery:'courier' };
  const key = aliases[String(name || '').toLowerCase()] || String(name || '').toLowerCase();
  const safe = KNOWN.has(key) ? key : 'building';
  return icon(safe);
}

function chip(label, status) {
  const span = document.createElement('span');
  span.className = 'badge-status';
  span.dataset.status = status;
  span.textContent = label;
  return span;
}

async function loadProfile() {
  const result = await api.request('/entity/profile');
  return result.profile;
}

function loadOffers(filter, offset) {
  const params = new URLSearchParams({status: filter, offset, limit: PAGE_SIZE});
  return api.request('/entity/offers?' + params);
}

function notify(text, error = false) {
  const message = $('#portal-message');
  message.classList.toggle('error', error);
  message.textContent = text;
}

function activateEntityTab(name, focus = false) {
  const buttons = [...document.querySelectorAll('[data-entity-tab]')];
  const target = buttons.find(button => button.dataset.entityTab === name && !button.hidden);
  if (!target) return;
  for (const button of buttons) {
    const selected = button === target;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  for (const panel of document.querySelectorAll('[data-entity-panel]')) {
    panel.hidden = panel.dataset.entityPanel !== name;
  }
  if (focus) target.focus();
  if (name === 'offers') {
    if (state.offers) renderOffers();
    else void refreshOffers('all', 0);
  }
}

function setupEntityTabs(profile) {
  const enabled = new Set(profile.enabledModules || []);
  const offersTab = $('[data-entity-tab="offers"]');
  offersTab.hidden = profile.status !== 'approved' || !enabled.has('offers');
  for (const button of document.querySelectorAll('[data-entity-tab]')) {
    button.addEventListener('click', () => activateEntityTab(button.dataset.entityTab));
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const visible = [...document.querySelectorAll('[data-entity-tab]:not([hidden])')];
      const current = visible.indexOf(button);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
        : (current + (event.key === 'ArrowLeft' ? 1 : visible.length - 1)) % visible.length;
      event.preventDefault();
      activateEntityTab(visible[next].dataset.entityTab, true);
    });
  }
  activateEntityTab('profile');
}

function setupShortcuts() {
  const dock = document.querySelector('.care-dock');
  if (!dock) return;
  dock.classList.add('entity-dock');
  const more = dock.querySelector('button');
  function action(label, glyph, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.append(icon(glyph), label);
    button.addEventListener('click', run);
    dock.insertBefore(button, more);
  }
  action('الرئيسية', 'dashboard', () => { activateEntityTab('profile'); window.scrollTo(0, 0); });
  if (!$('[data-entity-tab="offers"]').hidden) {
    action('العروض', 'gift', () => activateEntityTab('offers'));
    action('عرض جديد', 'plus', () => {
      activateEntityTab('offers');
      $('#add-offer').click();
    });
  }
  action('الطلبات', 'orders', () => activateEntityTab('requests'));
  if (!$('#edit-profile').hidden) action('بياناتي', 'building', () => {
    activateEntityTab('profile');
    $('#edit-profile').click();
  });
}

function renderProfile(profile) {
  $('#portal-title').textContent = `بوابة ${profile.categoryName}`;
  $('#portal-business-name').textContent = profile.businessName || '—';
  $('#portal-role').textContent = `حساب جهة · ${profile.categoryName}`;
  const chip = $('#status-chip');
  chip.hidden = false;
  chip.dataset.status = profile.status;
  chip.textContent = profile.status === 'approved' ? 'جهة معتمدة' : statusLabel(profile.status);

  const notice = $('#status-notice');
  if (profile.status === 'pending') {
    notice.hidden = false;
    notice.textContent = 'حسابك بانتظار اعتماد إدارة المنصة. لن تستطيع إدارة بياناتك أو عروضك حتى الموافقة.';
  } else if (profile.status === 'suspended') {
    notice.hidden = false;
    notice.textContent = 'تم تعليق حسابك مؤقتاً من إدارة المنصة. يرجى التواصل مع الإدارة.';
  } else if (profile.status === 'rejected') {
    notice.hidden = false;
    notice.textContent = 'تم رفض اعتماد حسابك من إدارة المنصة. يرجى التواصل مع الإدارة للتوضيح.';
  } else notice.hidden = true;

  $('#business-name').textContent = profile.businessName || '—';
  $('#entity-meta').textContent = `${profile.categoryName} · ${profile.status === 'approved' ? 'جهة معتمدة' : statusLabel(profile.status)}`;
  $('#detail-license').textContent = profile.licenseNumber || '—';
  $('#detail-address').textContent = profile.addressText || '—';
  $('#detail-phone').textContent = profile.contactPhone || '—';
  $('#profile-business').value = profile.businessName || '';
  $('#profile-license').value = profile.licenseNumber || '';
  $('#profile-address').value = profile.addressText || '';
  $('#profile-contact').value = profile.contactPhone || '';
  $('#detail-phone').parentElement.hidden = !profile.contactPhone;

  const badge = $('#entity-badge');
  badge.replaceChildren();
  badge.append(safeIcon(profile.icon || 'building'));

  const enabled = new Set(profile.enabledModules || []);
  for (const section of document.querySelectorAll('section[data-module]')) {
    const module = section.dataset.module;
    const active = enabled.has(module) && profile.status === 'approved';
    section.hidden = !active;
  }
  $('#edit-profile').hidden = !enabled.has('profile') || profile.status !== 'approved';
  const offersPanel = $('#panel-offers');
  if (enabled.has('offers') && profile.status === 'approved') {
    offersPanel.hidden = false;
    $('#offers-subtitle').textContent = profile.autoPublishOffers
      ? 'عروضك تُنشر تلقائياً فوراً للجمهور.'
      : 'ستذهب عروضك لمراجعة الإدارة قبل النشر.';
  }
  if (profile.status !== 'approved') {
    $('#no-modules').hidden = false;
    $('#no-modules').textContent = profile.status === 'pending' ? 'حسابك بانتظار اعتماد الإدارة؛ ستُفعّل الوحدات بعد الاعتماد.' : 'لا توجد وحدات فعّالة حالياً. راجع إدارة المنصة.';
  } else if (enabled.size === 0) {
    $('#no-modules').hidden = false;
    $('#no-modules').textContent = 'الفئة المعتمدة لا تملك وحدات مفعّلة بعد. راقب لوحة الإدارة.';
  } else {
    $('#no-modules').hidden = true;
  }

  // UI audit P2: inject the category accent only when it clears WCAG AA
  // (4.5:1 against white in both directions — white text on the solid brand
  // and the brand as text on white); otherwise keep the default brand.
  if (profile.themeAccent) {
    const accent = readableAccent(profile.themeAccent);
    if (accent) document.documentElement.style.setProperty('--brand', accent);
  }
}

function readableAccent(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return null;
  const channel = value => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const n = parseInt(match[1], 16);
  const luminance = 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  return 1.05 / (luminance + 0.05) >= 4.5 ? hex : null;
}

function statusLabel(status) {
  return STATUS_LABELS[status] || 'حالة غير معروفة';
}

function renderRequestPanel(profile) {
  const status = STATUS_LABELS[profile.status] ? profile.status : 'unknown';
  const chip = $('#request-status');
  chip.dataset.status = status;
  chip.textContent = statusLabel(profile.status);
  $('#request-business').textContent = profile.businessName || '—';
  $('#request-category').textContent = profile.categoryName || '—';
  $('#request-created').textContent = fmtDate(profile.createdAt);
  const guidance = {
    pending: 'تم استلام طلب الانضمام، وهو بانتظار مراجعة إدارة المنصة.',
    approved: 'تم اعتماد الجهة. يمكنك استخدام الوحدات المفعّلة في ملفك.',
    rejected: 'لم تتم الموافقة على طلب الانضمام. يرجى التواصل مع إدارة المنصة لمعرفة الإجراء التالي.',
    suspended: 'حساب الجهة معلّق حالياً، وقد أوقفت الإدارة الوصول إلى وحداته.'
  };
  $('#request-guidance').textContent = guidance[profile.status] || 'تعذّر تحديد حالة طلب الانضمام الحالية.';
}

function renderStats(offers) {
  const byStatus = offers.byStatus || {};
  $('#stat-total').textContent = offers.total ?? 0;
  $('#stat-published').textContent = byStatus.published ?? 0;
  $('#stat-pending').textContent = byStatus.pending_review ?? 0;
  $('#stat-paused').textContent = byStatus.paused ?? 0;
}

function currentOffers() {
  return state.offers?.offers ?? [];
}

function renderOffers() {
  const root = $('#offers-list');
  root.replaceChildren();
  const offers = currentOffers();
  if (!offers.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = state.filter === 'all' ? 'لا توجد عروض بعد. أضف عرضك الأول.' : 'لا توجد عروض بهذه الحالة.';
    root.append(empty);
    return;
  }
  offers.forEach(offer => root.append(offerRow(offer)));
}

function offerRow(offer) {
  const row = document.createElement('article');
  row.className = 'offer-row';

  const iconBox = document.createElement('span');
  iconBox.className = 'offer-row-icon';
  iconBox.append(safeIcon(offer.kind === 'service' ? 'support' : offer.kind === 'package' ? 'gift' : 'gift'));
  row.append(iconBox);

  const body = document.createElement('div');
  body.className = 'offer-row-body';
  const title = document.createElement('div');
  title.className = 'offer-row-title';
  title.append(document.createTextNode(offer.title));
  if (offer.isFeatured) {
    const star = document.createElement('span');
    star.className = 'star';
    star.append(icon('star'));
    star.title = 'عرض مميز';
    title.append(star);
  }
  title.append(chip(statusLabel(offer.status), offer.status));
  const meta = document.createElement('div');
  meta.className = 'offer-row-meta';
  meta.append(document.createTextNode(`${KIND_LABELS[offer.kind] || 'نوع غير معروف'} · ${fmtDate(offer.startsAt)}${offer.endsAt ? ' → ' + fmtDate(offer.endsAt) : ''}`));
  if (offer.targetCategories?.length) meta.append(document.createTextNode(' · مستهدف: ' + offer.targetCategories.join('، ')));
  body.append(title, meta);
  row.append(body);

  const value = document.createElement('div');
  value.className = 'offer-row-value';
  value.textContent = offer.discountPercent ? `خصم ${offer.discountPercent}%` : fmtMoney(offer.priceMinor, offer.currencyCode);
  row.append(value);

  const actions = document.createElement('div');
  actions.className = 'offer-row-actions';
  if (offer.status !== 'rejected') {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'mini-btn';
    edit.textContent = 'تعديل';
    edit.addEventListener('click', () => beginEditOffer(offer));
    actions.append(edit);
  }
  if (offer.status === 'draft') {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mini-btn danger';
    del.textContent = 'حذف المسودة';
    del.addEventListener('click', async () => {
      if (!(await confirmDialog('سيتم حذف هذه المسودة نهائياً. هل تريد المتابعة؟',{title:'حذف مسودة العرض',confirmLabel:'حذف المسودة'}))) return;
      notify('');
      try {
        await api.request(`/entity/offers/${encodeURIComponent(offer.offerId)}`, { method: 'DELETE' });
        notify('تم حذف المسودة.');
        await refreshOffers();
      } catch (error) {
        notify(error.message || 'تعذّر حذف المسودة.', true);
      }
    });
    actions.append(del);
  }
  if (offer.status === 'published' || offer.status === 'pending_review') {
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.className = 'mini-btn';
    pause.textContent = 'إيقاف مؤقت';
    pause.addEventListener('click', async () => {
      if (!(await confirmDialog('سيتم إيقاف هذا العرض مؤقتاً وعدم إظهاره للجمهور. هل تريد المتابعة؟',{title:'إيقاف العرض مؤقتاً'}))) return;
      offerAction(offer.offerId, 'pause');
    });
    actions.append(pause);
  } else if (offer.status === 'paused') {
    const resume = document.createElement('button');
    resume.type = 'button';
    resume.className = 'mini-btn';
    resume.textContent = 'الاستئناف';
    resume.addEventListener('click', () => offerAction(offer.offerId, 'resume'));
    actions.append(resume);
  }
  row.append(actions);
  return row;
}

async function offerAction(offerId, action) {
  notify('');
  try {
    await api.request(`/entity/offers/${encodeURIComponent(offerId)}/status`, { method: 'PATCH', body: { action } });
    notify(action === 'pause' ? 'تم إيقاف العرض مؤقتاً.' : 'تم استئناف العرض.');
    await refreshOffers();
  } catch (error) {
    notify(error.message || 'تعذّر تحديث حالة العرض.', true);
  }
}

function beginEditOffer(offer) {
  state.editingOfferId = offer.offerId;
  $('#offer-title').value = offer.title;
  $('#offer-kind').value = offer.kind;
  $('#offer-price').value = offer.priceMinor !== null && offer.priceMinor !== undefined ? (Number(offer.priceMinor) / 100).toFixed(2) : '';
  $('#offer-discount').value = offer.discountPercent ?? '';
  $('#offer-start').value = offer.startsAt ? toLocal(offer.startsAt) : '';
  $('#offer-end').value = offer.endsAt ? toLocal(offer.endsAt) : '';
  $('#offer-targets').value = (offer.targetCategories || []).join(', ');
  $('#offer-description').value = offer.description || '';
  showOfferEditor();
}

function showOfferEditor() {
  $('#editor-title').textContent = state.editingOfferId ? 'تعديل العرض' : 'عرض جديد';
  $('#offer-form .primary').textContent = state.editingOfferId ? 'حفظ التغييرات' : 'إضافة العرض';
  $('#offer-message').textContent = '';
  $('#offer-editor').showModal();
  $('#offer-title').focus();
}

function clearEditForm() {
  state.editingOfferId = null;
  $('#offer-form').reset();
  $('#offer-message').textContent = '';
}

function toLocal(iso) {
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch { return ''; }
}

function setSaving(form, saving) {
  form.closest('dialog').setAttribute('aria-busy', String(saving));
  for (const button of form.querySelectorAll('button')) button.disabled = saving;
  const submit = form.querySelector('[type=submit]');
  if (submit) {
    if (saving) submit.setAttribute('aria-busy', 'true');
    else submit.removeAttribute('aria-busy');
  }
}

let latestRequest = 0;
async function refreshOffers(filter = state.filter, offset = state.offset) {
  const request = ++latestRequest;
  const list = $('#offers-list');
  list.setAttribute('aria-busy', 'true');
  try {
    const result = await loadOffers(filter, offset);
    if (request !== latestRequest) return;
    const count = filter === 'all' ? result.total : result.byStatus[filter] ?? 0;
    if (offset && offset >= count) return refreshOffers(filter, 0);
    Object.assign(state, {filter, offset, offers: result});
    $('#offer-filter').value = filter;
    $('#offer-count').textContent = count ? `${offset + 1} – ${offset + result.offers.length} من ${count}` : '';
    $('.offer-pager').hidden = count <= PAGE_SIZE;
    $('#previous-page').disabled = offset === 0;
    $('#next-page').disabled = offset + PAGE_SIZE >= count || offset + PAGE_SIZE > 10000;
    renderStats(result);
    if (!$('#panel-offers').hidden) renderOffers();
  } catch (error) {
    if (request !== latestRequest) return;
    $('#offer-filter').value = state.filter;
    notify(error.message || 'تعذّر تحميل العروض. أعد المحاولة.', true);
  } finally {
    if (request === latestRequest) list.removeAttribute('aria-busy');
  }
}

startWorkspace(async () => {
  const profile = await loadProfile();
  if (!profile) throw new Error('لا توجد بيانات جهة مرتبطة بهذا الحساب.');
  state.profile = profile;
  renderProfile(profile);
  renderRequestPanel(profile);
  setupEntityTabs(profile);
  setupShortcuts();
  if (profile.status !== 'approved') return;

  for (const [index, glyph] of ['gift', 'globe', 'audit', 'pause'].entries()) {
    $('#panel-stats').children[index].prepend(icon(glyph));
  }
  for (const status of ['pending_review', 'published', 'paused', 'draft', 'rejected']) {
    $('#offer-filter').add(new Option(statusLabel(status), status));
  }
  $('#offer-filter').addEventListener('change', event => refreshOffers(event.target.value, 0));
  for (const [id, delta] of [['previous-page', -1], ['next-page', 1]]) {
    $('#' + id).addEventListener('click', async () => {
      await refreshOffers(state.filter, state.offset + delta * PAGE_SIZE);
      $('#panel-offers').scrollIntoView();
    });
  }
  for (const dialog of document.querySelectorAll('.entity-portal dialog')) {
    dialog.addEventListener('cancel', event => {
      if (dialog.getAttribute('aria-busy') === 'true') event.preventDefault();
    });
  }
  for (const cancel of document.querySelectorAll('[data-cancel]')) {
    cancel.addEventListener('click', () => cancel.closest('dialog').close());
  }
  $('#edit-profile').addEventListener('click', () => {
    if ($('#edit-profile').hidden) return;
    renderProfile(state.profile);
    $('#profile-message').textContent = '';
    $('#profile-editor').showModal();
  });
  $('#add-offer').addEventListener('click', () => {
    if ($('#panel-offers').hidden) return;
    clearEditForm();
    showOfferEditor();
  });

  $('#profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.querySelector('[type=submit]').disabled) return;
    const note = $('#profile-message');
    note.classList.add('error');
    note.textContent = '';
    const fields = {
      businessName: $('#profile-business').value.trim(),
      licenseNumber: $('#profile-license').value.trim(),
      addressText: $('#profile-address').value.trim(),
      contactPhone: $('#profile-contact').value.trim()
    };
    if (!fields.businessName) { note.textContent = 'الاسم التجاري مطلوب.'; return; }
    setSaving(form, true);
    try {
      const result = await api.request('/entity/profile', { method: 'PATCH', body: { fields } });
      state.profile = result.profile;
      renderProfile(result.profile);
      $('#profile-editor').close();
      const ignored = Object.entries(fields).some(([key, value]) => (result.profile[key] ?? '') !== value);
      if (ignored) notify('حُفظت البيانات المتاحة لفئتك فقط. راجع القيم المحفوظة في ملف الجهة.', true);
      else notify('تم حفظ بيانات الجهة.');
    } catch (error) {
      note.textContent = error.message || 'تعذّر حفظ بيانات الجهة.';
    } finally {
      setSaving(form, false);
    }
  });

  $('#offer-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.querySelector('[type=submit]').disabled) return;
    const note = $('#offer-message');
    note.classList.add('error');
    note.textContent = '';
    const title = $('#offer-title').value.trim();
    const kind = $('#offer-kind').value;
    const startValue = $('#offer-start').value;
    const endValue = $('#offer-end').value;
    const priceRaw = $('#offer-price').value;
    const discountRaw = $('#offer-discount').value;
    const targetRaw = $('#offer-targets').value.trim();
    const description = $('#offer-description').value.trim();

    if (!title) { note.textContent = 'أدخل عنوان العرض.'; return; }
    if (!startValue) { note.textContent = 'أدخل تاريخ بداية العرض.'; return; }

    let priceMinor = null;
    if (priceRaw !== '') {
      const n = Number(priceRaw);
      if (!Number.isFinite(n) || n < 0) { note.textContent = 'السعر غير صالح.'; return; }
      priceMinor = Math.round(n * 100);
    }
    let discountPercent = null;
    if (discountRaw !== '') {
      const n = Number(discountRaw);
      if (!Number.isInteger(n) || n < 1 || n > 100) { note.textContent = 'الخصم يجب أن يكون بين 1 و100.'; return; }
      discountPercent = n;
    }
    if (priceMinor === null && discountPercent === null) { note.textContent = 'أدخل سعراً أو نسبة خصم أولاً.'; return; }
    const startsDate = new Date(startValue);
    if (!Number.isFinite(startsDate.getTime())) { note.textContent = 'تاريخ البداية غير صالح.'; return; }
    const startsAt = startsDate.toISOString();
    let endsAt = null;
    if (endValue) {
      const endDate = new Date(endValue);
      if (!Number.isFinite(endDate.getTime())) { note.textContent = 'تاريخ النهاية غير صالح.'; return; }
      endsAt = endDate.toISOString();
    }
    if (endsAt && endsAt < startsAt) { note.textContent = 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية.'; return; }
    const targetCategories = targetRaw ? targetRaw.split(/[,،]/).map(v => v.trim()).filter(Boolean) : [];
    if (targetCategories.length > 20) { note.textContent = 'عدد الفئات المستهدفة كبير جداً.'; return; }

    const body = {
      title, kind, priceMinor, discountPercent,
      startsAt, endsAt, targetCategories, description
    };
    setSaving(form, true);
    try {
      const editing = state.editingOfferId;
      if (editing) {
        await api.request(`/entity/offers/${encodeURIComponent(editing)}`, { method: 'PATCH', body });
      } else {
        await api.request('/entity/offers', { method: 'POST', body });
      }
      $('#offer-editor').close();
      notify(editing ? 'تم تحديث العرض.' : 'تمت إضافة العرض بنجاح.');
      clearEditForm();
      refreshOffers('all', 0);
    } catch (error) {
      note.textContent = error.message || 'تعذّر حفظ العرض.';
    } finally {
      setSaving(form, false);
    }
  });

  if (!$('[data-entity-tab="offers"]').hidden) await refreshOffers();
});
