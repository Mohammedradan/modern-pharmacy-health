import { api, icon, startWorkspace } from './platform-shell.js';

const $ = (selector) => document.querySelector(selector);

const STATUS_LABELS = {
  pending: 'بانتظار الموافقة',
  approved: 'نشطة',
  rejected: 'مرفوضة',
  draft: 'مسودة',
  pending_review: 'بانتظار المراجعة',
  published: 'منشورة',
  paused: 'موقوفة',
  suspended: 'موقوف'
};

const KIND_LABELS = { offer: 'عرض', service: 'خدمة', package: 'باقة' };

let state = { profile: null, offers: null, editingOfferId: null };

function fmtMoney(minor, currencyCode) {
  if (minor === null || minor === undefined) return '—';
  const amount = Number(minor) / 100;
  try {
    return new Intl.NumberFormat('ar-YE', { maximumFractionDigits: 2 }).format(amount) + ' ' + (currencyCode ?? '');
  } catch {
    return amount + ' ' + (currencyCode ?? '');
  }
}

function fmtDate(value) {
  if (!value) return '—';
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return value;
  try {
    return new Intl.DateTimeFormat('ar-YE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(stamp));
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

async function loadOffers() {
  return api.request('/entity/offers');
}

function renderProfile(profile) {
  $('#portal-title').textContent = `بوابة ${profile.categoryName}`;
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
  $('#detail-business').textContent = profile.businessName || '—';
  $('#detail-license').textContent = profile.licenseNumber || '—';
  $('#detail-address').textContent = profile.addressText || '—';
  $('#detail-phone').textContent = profile.contactPhone || '—';
  $('#profile-business').value = profile.businessName || '';
  $('#profile-license').value = profile.licenseNumber || '';
  $('#profile-address').value = profile.addressText || '';
  $('#profile-contact').value = profile.contactPhone || '';

  const badge = $('#entity-badge');
  badge.replaceChildren();
  badge.append(safeIcon(profile.icon || 'building'));

  const enabled = new Set(profile.enabledModules || []);
  for (const section of document.querySelectorAll('section[data-module]')) {
    const module = section.dataset.module;
    const active = enabled.has(module) && profile.status === 'approved';
    section.hidden = !active;
  }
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

  if (profile.themeAccent) document.documentElement.style.setProperty('--brand', profile.themeAccent);
}

function statusLabel(status) {
  return STATUS_LABELS[status] || status;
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
    empty.textContent = 'لا توجد عروض بعد. أضف عرضك الأول لعرضه للجمهور.';
    root.append(empty);
    return;
  }
  offers.forEach((offer, index) => root.append(offerRow(offer)));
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
  title.append(chip(STATUS_LABELS[offer.status] || offer.status, offer.status));
  const meta = document.createElement('div');
  meta.className = 'offer-row-meta';
  meta.append(document.createTextNode(`${KIND_LABELS[offer.kind] || offer.kind} · ${fmtDate(offer.startsAt)}${offer.endsAt ? ' → ' + fmtDate(offer.endsAt) : ''}`));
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
      if (!confirm('سيتم حذف هذه المسودة نهائياً. هل تريد المتابعة؟')) return;
      const message = $('#offer-message');
      message.textContent = '';
      try {
        await api.request(`/entity/offers/${encodeURIComponent(offer.offerId)}`, { method: 'DELETE' });
        message.textContent = 'تم حذف المسودة.';
        await refreshOffers();
      } catch (error) {
        message.textContent = error.message || 'تعذّر حذف المسودة.';
      }
    });
    actions.append(del);
  }
  if (offer.status === 'published' || offer.status === 'pending_review') {
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.className = 'mini-btn';
    pause.textContent = 'إيقاف مؤقت';
    pause.addEventListener('click', () => {
      if (!confirm('سيتم إيقاف هذا العرض مؤقتاً وعدم إظهاره للجمهور. هل تريد المتابعة؟')) return;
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
  const message = $('#offer-message');
  message.textContent = '';
  try {
    await api.request(`/entity/offers/${encodeURIComponent(offerId)}/status`, { method: 'PATCH', body: { action } });
    state.offers = await loadOffers();
    renderStats(state.offers);
    renderOffers();
    message.textContent = action === 'pause' ? 'تم إيقاف العرض مؤقتاً.' : 'تم استئناف العرض.';
  } catch (error) {
    message.textContent = error.message || 'تعذّر تحديث حالة العرض.';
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
  $('.offer-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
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

async function refreshOffers() {
  state.offers = await loadOffers();
  renderStats(state.offers);
  renderOffers();
}

startWorkspace(async (user) => {
  const profile = await loadProfile();
  if (!profile) throw new Error('لا توجد بيانات جهة مرتبطة بهذا الحساب.');
  state.profile = profile;
  renderProfile(profile);

  if (profile.status !== 'approved') {
    renderOffers();
    return;
  }

  await refreshOffers();

  $('#profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    const note = $('#profile-message');
    note.textContent = '';
    const fields = {
      businessName: $('#profile-business').value.trim(),
      licenseNumber: $('#profile-license').value.trim(),
      addressText: $('#profile-address').value.trim(),
      contactPhone: $('#profile-contact').value.trim()
    };
    if (!fields.businessName) { note.textContent = 'الاسم التجاري مطلوب.'; return; }
    try {
      const result = await api.request('/entity/profile', { method: 'PATCH', body: { fields } });
      state.profile = result.profile;
      renderProfile(result.profile);
      note.textContent = 'تم حفظ بيانات الجهة.';
    } catch (error) {
      note.textContent = error.message || 'تعذّر حفظ بيانات الجهة.';
    }
  });

  $('#offer-form').addEventListener('submit', async event => {
    event.preventDefault();
    const note = $('#offer-message');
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
    const targetCategories = targetRaw ? targetRaw.split(',').map(v => v.trim()).filter(Boolean) : [];
    if (targetCategories.length > 20) { note.textContent = 'عدد الفئات المستهدفة كبير جداً.'; return; }

    const body = {
      title, kind, priceMinor, discountPercent,
      startsAt, endsAt, targetCategories, description
    };
    try {
      const editing = state.editingOfferId;
      if (editing) {
        await api.request(`/entity/offers/${encodeURIComponent(editing)}`, { method: 'PATCH', body });
      } else {
        await api.request('/entity/offers', { method: 'POST', body });
      }
      note.textContent = editing ? 'تم تحديث العرض.' : 'تم إضافة العرض بنجاح.';
      clearEditForm();
      await refreshOffers();
    } catch (error) {
      note.textContent = error.message || 'تعذّر حفظ العرض.';
    }
  });

  // no-modules visibility already handled by renderProfile
});
