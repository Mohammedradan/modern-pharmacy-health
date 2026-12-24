import { api, confirmDialog, icon, promptDialog, startWorkspace } from './platform-shell.js';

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
const state = {
  profile: null, offers: null, editingOfferId: null, offset: 0, filter: 'all',
  partner: null, inboxFilter: 'pending', partnerSecret: null
};
const PARTNER_LABELS = Object.freeze({
  pending: 'بانتظار موافقتك',
  accepted: 'مقبولة',
  rejected: 'مرفوضة',
  expired: 'منتهية الصلاحية'
});
const INBOX_SOURCE = 'تبادل مع صيدلية شريكة';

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
  if (name === 'partner_inbound') void refreshPartnerInbox();
  if (name === 'partner_purchasing') void refreshPartnerPurchasing();
}

function setupEntityTabs(profile) {
  const enabled = new Set(profile.enabledModules || []);
  const isPartner = enabled.has('partner_inbound') && enabled.has('partner_purchasing');
  const offersTab = $('[data-entity-tab="offers"]');
  offersTab.hidden = profile.status !== 'approved' || !enabled.has('offers') || isPartner;
  // Partner pharmacists get exactly three sections: inbox, purchasing/exchange and profile & integration.
  $('[data-entity-tab="requests"]').hidden = isPartner;
  $('[data-entity-tab="profile"]').textContent = isPartner ? 'ملفي والتوثيق' : 'الملف الشخصي';
  $('#panel-partner-profile').hidden = !isPartner;
  for (const name of ['partner_inbound', 'partner_purchasing']) {
    const tab = $('[data-entity-tab="' + name + '"]');
    tab.hidden = profile.status !== 'approved' || !enabled.has(name);
  }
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
  if (!$('[data-entity-tab="partner_inbound"]').hidden) {
    action('الصندوق الوارد', 'orders', () => activateEntityTab('partner_inbound'));
  }
  if (!$('[data-entity-tab="partner_purchasing"]').hidden) {
    action('المشتريات', 'purchasing', () => activateEntityTab('partner_purchasing'));
  }
  if (state.profile?.enabledModules?.includes('requests')) {
    action('الطلبات', 'orders', () => activateEntityTab('requests'));
  }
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

function partnerNote(text, error = false) {
  const node = $('#partner-message');
  node.textContent = text || '';
  node.classList.toggle('error', !!error);
}
function inboxNote(text, error = false) {
  const node = $('#partner-inbox-message');
  node.textContent = text || '';
  node.classList.toggle('error', !!error);
}
function requestKey(salt) {
  return 'pw-' + crypto.randomUUID() + '-' + salt;
}
function itemsSummary(items) {
  return (items || []).map(item => {
    const quantity = item.quantityNumerator + (item.quantityDenominator !== '1' ? '/' + item.quantityDenominator : '');
    return `${item.name || item.sku || 'صنف'} (${item.unitName || 'وحدة'}) × ${quantity} · ${fmtMoney(item.lineTotalMinor, item.currencyCode)}`;
  });
}
function child(node, tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  node.append(el);
  return el;
}
function renderPartnerLines(container, items) {
  container.replaceChildren();
  for (const [index, item] of items.entries()) {
    const row = document.createElement('div');
    row.className = 'partner-line';
    const label = document.createElement('label');
    label.textContent = (index + 1) + '. ' + (item.name || item.sku || 'صنف') + ' · ' + fmtMoney(item.amountMinor, item.currencyCode);
    const input = document.createElement('input');
    input.name = 'qty';
    input.type = 'number';
    input.min = '1';
    input.step = '1';
    input.max = '999999';
    input.placeholder = 'الكمية';
    input.dataset.productUnitId = item.productUnitId;
    label.append(input);
    row.append(label);
    container.append(row);
  }
}
function selectedPartnerLines(form, container) {
  const byUnit = new Map([...container.querySelectorAll('input[name="qty"]')]
    .map(input => [input.dataset.productUnitId, input.value.trim()]));
  const lines = [];
  for (const input of container.querySelectorAll('input[name="qty"]')) {
    const qty = input.value.trim();
    if (!qty) continue;
    lines.push({ productUnitId: input.dataset.productUnitId, quantityNumerator: qty, quantityDenominator: '1' });
  }
  if (!lines.length) throw new Error('أدخل كمية صنف واحد على الأقل.');
  return lines;
}

function renderPartnerInbox(result) {
  const list = $('#partner-inbox-list');
  list.replaceChildren();
  const counts = result.counts || {};
  $('#partner-inbox-count').textContent = `قيد الانتظار: ${counts.pending ?? 0} · مقبولة: ${counts.accepted ?? 0} · مرفوضة: ${counts.rejected ?? 0} · منتهية: ${counts.expired ?? 0}`;
  if (!result.rows.length) {
    child(list, 'p', 'muted', 'لا توجد طلبات في هذه الحالة.');
    return;
  }
  for (const item of result.rows) {
    const card = child(list, 'article', 'partner-item');
    const head = child(card, 'div', 'partner-item-head');
    child(head, 'strong', '', INBOX_SOURCE);
    child(head, 'span', 'badge-status', PARTNER_LABELS[item.status] || item.status).dataset.status = item.status;
    child(card, 'p', 'partner-origin', `${item.senderBusinessName}${item.senderAreaText ? ' · ' + item.senderAreaText : ''}`);
    child(card, 'small', 'muted', `أُنشئ: ${fmtDate(item.createdAt)} · ينتهي: ${fmtDate(item.expiresAt)}`);
    const ul = child(card, 'ul', 'partner-items');
    for (const line of itemsSummary(item.items)) child(ul, 'li', '', line);
    if (item.decisionReason) child(card, 'p', 'muted', 'سبب القرار: ' + item.decisionReason);
    if (item.status === 'pending') {
      const actions = child(card, 'div', 'partner-actions');
      const accept = child(actions, 'button', 'mini-btn', 'قبول الطلب');
      accept.type = 'button';
      accept.addEventListener('click', () => void decidePartnerInbox(item.id, 'accept'));
      const reject = child(actions, 'button', 'mini-btn danger', 'رفض الطلب');
      reject.type = 'button';
      reject.addEventListener('click', async () => {
        const reason = await promptDialog('اكتب سبب رفض طلب التبادل (8 إلى 500 حرف).', {
          title: 'رفض طلب التبادل', confirmLabel: 'تأكيد الرفض', destructive: true, minLength: 8, maxLength: 500
        });
        if (reason) await decidePartnerInbox(item.id, 'reject', reason);
      });
    }
  }
}

async function refreshPartnerInbox() {
  try {
    const result = await api.request('/partner/inbox?status=' + encodeURIComponent(state.inboxFilter));
    renderPartnerInbox(result);
    inboxNote('');
  } catch (error) {
    inboxNote(error.message || 'تعذر تحميل صندوق الطلبات الواردة.', true);
  }
}

async function decidePartnerInbox(id, decision, reason) {
  inboxNote('');
  try {
    await api.request(`/partner/inbox/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      body: { decision, ...(reason !== undefined ? { reason } : {}) },
      idempotencyKey: requestKey('decision')
    });
    inboxNote(decision === 'accept' ? 'تم قبول طلب التبادل وتسجيل اتفاق التوريد بين الشريكين.' : 'تم رفض طلب التبادل.');
    await refreshPartnerInbox();
  } catch (error) {
    inboxNote(error.message || 'تعذر تسجيل القرار.', true);
    await refreshPartnerInbox();
  }
}

function renderPartnerPurchasing(data) {
  const directory = $('#partner-directory');
  directory.replaceChildren();
  if (!data.partners.length) child(directory, 'p', 'muted', 'لا يوجد شركاء معتمدون آخرون حالياً.');
  const target = $('#partner-exchange-target');
  target.replaceChildren(new Option('اختر الصيدلية الشريكة', ''));
  for (const partner of data.partners) {
    const row = child(directory, 'div', 'partner-item');
    child(row, 'strong', '', partner.businessName);
    if (partner.areaText) child(row, 'small', 'muted', partner.areaText);
    target.add(new Option(partner.businessName + (partner.areaText ? ' · ' + partner.areaText : ''), partner.profileId));
  }
  const catalog = $('#partner-catalog');
  catalog.replaceChildren();
  if (!data.catalog.length) child(catalog, 'p', 'muted', 'لا توجد أصناف بسعر جملة سارٍ حالياً.');
  for (const item of data.catalog) {
    const row = child(catalog, 'div', 'partner-item');
    child(row, 'strong', '', item.name);
    child(row, 'small', 'muted', `${item.sku} · ${item.unitName} · ${fmtMoney(item.amountMinor, item.currencyCode)}`);
  }
  renderPartnerLines($('#partner-purchase-lines'), data.catalog);
  const exchangeItems = data.catalog.map(item => ({
    ...item,
    unitPriceMinor: item.amountMinor,
    lineTotalMinor: item.amountMinor
  }));
  renderPartnerLines($('#partner-exchange-lines'), exchangeItems);
  const purchases = $('#partner-purchases');
  purchases.replaceChildren();
  if (!data.activity.purchases.length) child(purchases, 'p', 'muted', 'لا توجد مشتريات جملة بعد.');
  for (const order of data.activity.purchases) {
    child(purchases, 'div', 'partner-item', `طلب ${order.orderNumber} · ${order.status} · ${fmtDate(order.submittedAt)}`);
  }
  const exchanges = $('#partner-exchanges');
  exchanges.replaceChildren();
  if (!data.activity.exchanges.length) child(exchanges, 'p', 'muted', 'لا توجد طلبات تبادل صادرة بعد.');
  for (const exchange of data.activity.exchanges) {
    const row = child(exchanges, 'div', 'partner-item');
    child(row, 'strong', '', `${exchange.targetBusinessName} · ${PARTNER_LABELS[exchange.status] || exchange.status}`);
    child(row, 'small', 'muted', fmtDate(exchange.createdAt));
    if (exchange.decisionReason) child(row, 'small', 'muted', 'سبب القرار: ' + exchange.decisionReason);
  }
}

async function refreshPartnerPurchasing() {
  try {
    const [partners, catalog, activity] = await Promise.all([
      api.request('/partner/directory'),
      api.request('/partner/catalog'),
      api.request('/partner/purchases')
    ]);
    renderPartnerPurchasing({ partners: partners.partners, catalog: catalog.items, activity });
    partnerNote('');
  } catch (error) {
    partnerNote(error.message || 'تعذر تحميل بيانات الشريك.', true);
  }
}

function setupPartnerPortal() {
  $('#partner-inbox-filter').addEventListener('change', event => {
    state.inboxFilter = event.target.value;
    void refreshPartnerInbox();
  });
  $('#partner-inbox-refresh').addEventListener('click', () => void refreshPartnerInbox());
  $('#partner-refresh').addEventListener('click', () => void refreshPartnerPurchasing());
  const purchaseForm = $('#partner-purchase-form');
  purchaseForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = purchaseForm.querySelector('[type="submit"]');
    submit.disabled = true;
    partnerNote('');
    try {
      const lines = selectedPartnerLines(purchaseForm, $('#partner-purchase-lines'));
      await api.request('/partner/purchases', {
        method: 'POST', body: { lines, deliveryNotes: purchaseForm.deliveryNotes.value.trim() || null },
        idempotencyKey: requestKey('purchase')
      });
      purchaseForm.reset();
      partnerNote('تم إرسال طلب الشراء بالجملة إلى مستودعنا بأسعار الجملة المجمّدة.');
      await refreshPartnerPurchasing();
    } catch (error) {
      partnerNote(error.message || 'تعذر إرسال طلب الشراء.', true);
    } finally { submit.disabled = false; }
  });
  const exchangeForm = $('#partner-exchange-form');
  exchangeForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = exchangeForm.querySelector('[type="submit"]');
    submit.disabled = true;
    partnerNote('');
    try {
      const lines = selectedPartnerLines(exchangeForm, $('#partner-exchange-lines'));
      await api.request('/partner/exchanges', {
        method: 'POST',
        body: { targetProfileId: exchangeForm.targetProfileId.value, lines, note: exchangeForm.note.value.trim() || null },
        idempotencyKey: requestKey('exchange')
      });
      exchangeForm.note.value = '';
      partnerNote('تم إرسال طلب التبادل إلى صندوق الطرف الآخر.');
      await refreshPartnerPurchasing();
    } catch (error) {
      partnerNote(error.message || 'تعذر إرسال طلب التبادل.', true);
    } finally { submit.disabled = false; }
  });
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
  const enabledModules = new Set(profile.enabledModules || []);
  const isPartner = enabledModules.has('partner_inbound') && enabledModules.has('partner_purchasing');
  if (isPartner) { setupPartnerPortal(); setupPartnerIntegration(); }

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
  if (isPartner) await refreshPartnerInbox();
});

const PARTNER_KEY_SCOPE_LABELS = {
  'inbound:read': 'قراءة الطلبات الواردة',
  'inbound:decide': 'البت في الطلبات الواردة',
  'catalog:read': 'قراءة كتالوج الجملة',
};
const PARTNER_EVENT_LABELS = {
  'inbound.requested': 'طلب وارد جديد',
  'inbound.expired': 'انتهاء مهلة طلب',
};
const PARTNER_DELIVERY_LABELS = {
  pending: 'قيد الانتظار / إعادة المحاولة',
  delivered: 'تم التسليم',
  failed: 'فشل بعد المحاولات المحدودة',
};

function partnerIntegrationNote(message, error = false) {
  const node = $('#partner-webhook-message');
  node.textContent = message || '';
  node.classList.toggle('error', error);
}

async function showPartnerSecret(plaintext, keyCreated) {
  state.partnerSecret = plaintext;
  $('#partner-secret-value').textContent = plaintext;
  const copyButton = $('#partner-secret-copy');
  copyButton.textContent = 'نسخ السر';
  copyButton.onclick = async () => {
    try { await navigator.clipboard.writeText(plaintext); copyButton.textContent = 'تم النسخ'; }
    catch { copyButton.textContent = 'تعذر النسخ تلقائياً — انسخ يدوياً'; }
  };
  const dialog = $('#partner-secret-dialog');
  const close = async () => {
    const ok = keyCreated
      ? await confirmDialog('إغلاق هذه النافذة قبل حفظ المفتاح يعني فقدانه نهائياً. هل أنت متأكد؟',
        { title: 'تأكيد فقدان المفتاح', confirmLabel: 'إغلاق دون حفظ', cancelLabel: 'البقاء في النافذة', destructive: true })
      : true;
    if (!ok) return;
    dialog.close();
    state.partnerSecret = null;
  };
  $('#partner-secret-close').onclick = () => void close();
  dialog.addEventListener('cancel', async event => {
    event.preventDefault();
    await close();
  }, { once: true });
  dialog.showModal();
}

async function refreshPartnerIntegration() {
  try {
    const [keysResult, webhookResult] = await Promise.all([
      api.request('/partner/api-keys'), api.request('/partner/webhook'),
    ]);
    const keysRoot = $('#partner-api-keys');
    keysRoot.replaceChildren();
    if (!keysResult.keys.length) child(keysRoot, 'p', 'muted', 'لا توجد مفاتيح بعد.');
    for (const key of keysResult.keys) {
      const row = child(keysRoot, 'div', 'partner-line');
      child(row, 'strong', '', key.label);
      child(row, 'code', '', key.keyPrefix + '…');
      child(row, 'span', 'muted', `الصلاحيات: ${key.scopes.join(' · ')} · آخر استخدام: ${key.lastUsedAt || 'لم يُستخدم'} · ${key.revokedAt ? 'مبطل' : 'نشط'}`);
      if (!key.revokedAt) {
        const revoke = child(row, 'button', 'secondary', 'إبطال المفتاح');
        revoke.type = 'button';
        revoke.addEventListener('click', async () => {
          try {
            await api.request(`/partner/api-keys/${encodeURIComponent(key.id)}/revoke`, { method: 'POST' });
            partnerIntegrationNote('تم إبطال المفتاح فوراً دون التأثير على جلسات البوابة.');
            await refreshPartnerIntegration();
          } catch (error) { partnerIntegrationNote(error.message || 'تعذر إبطال المفتاح.', true); }
        });
      }
    }
    const deliveriesRoot = $('#partner-webhook-deliveries');
    deliveriesRoot.replaceChildren();
    if (!webhookResult.deliveries.length) child(deliveriesRoot, 'p', 'muted', 'لا توجد محاولات تسليم بعد.');
    for (const delivery of webhookResult.deliveries) {
      const row = child(deliveriesRoot, 'div', 'partner-line');
      child(row, 'strong', '', (PARTNER_EVENT_LABELS[delivery.eventType] || delivery.eventType) + ' · ' +
        (PARTNER_DELIVERY_LABELS[delivery.status] || delivery.status));
      child(row, 'span', 'muted', `المحاولات: ${delivery.attemptCount} · HTTP: ${delivery.lastHttpStatus ?? '—'}` +
        (delivery.lastError ? ` · ${delivery.lastError}` : '') +
        (delivery.nextRetryAt ? ` · إعادة: ${delivery.nextRetryAt}` : ''));
    }
    if (webhookResult.webhook) {
      $('#partner-webhook-url').value = webhookResult.webhook.url;
      $('#partner-webhook-active').checked = webhookResult.webhook.isActive;
      for (const box of document.querySelectorAll('#partner-webhook-form [name="events"]')) {
        box.checked = webhookResult.webhook.events.includes(box.value);
      }
    }
  } catch (error) {
    partnerIntegrationNote(error.message || 'تعذر تحميل إعدادات التوثيق.', true);
  }
}

function setupPartnerIntegration() {
  $('#partner-api-key-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const scopes = [...form.querySelectorAll('[name="scopes"]:checked')].map(box => box.value);
    if (!scopes.length) { partnerIntegrationNote('اختر صلاحية واحدة على الأقل.', true); return; }
    const ips = $('#partner-key-ips').value.split(',').map(value => value.trim()).filter(Boolean);
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const result = await api.request('/partner/api-keys', {
        method: 'POST',
        body: { label: $('#partner-key-label').value.trim(), scopes, allowedIps: ips.length ? ips : null }
      });
      form.reset();
      partnerIntegrationNote('تم إنشاء المفتاح. انسخه الآن من النافذة قبل إغلاقها.');
      await refreshPartnerIntegration();
      await showPartnerSecret(result.plaintext, true);
    } catch (error) { partnerIntegrationNote(error.message || 'تعذر إنشاء المفتاح.', true); }
    finally { submit.disabled = false; }
  });

  $('#partner-webhook-form').addEventListener('submit', async event => {
    event.preventDefault();
    const events = [...event.currentTarget.querySelectorAll('[name="events"]:checked')].map(box => box.value);
    if (!events.length) { partnerIntegrationNote('اختر حدثاً واحداً على الأقل.', true); return; }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const result = await api.request('/partner/webhook', { method: 'PATCH', body: {
        url: $('#partner-webhook-url').value.trim(), events,
        isActive: $('#partner-webhook-active').checked
      } });
      partnerIntegrationNote('تم حفظ Webhook. سر التوقيع الجديد يُعرض مرة واحدة فقط.');
      await refreshPartnerIntegration();
      await showPartnerSecret(result.plaintextSecret, false);
    } catch (error) { partnerIntegrationNote(error.message || 'تعذر حفظ Webhook.', true); }
    finally { submit.disabled = false; }
  });
}
