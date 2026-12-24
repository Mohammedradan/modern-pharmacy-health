import { api, startWorkspace } from './platform-shell.js';

const $ = selector => document.querySelector(selector);
const messageBox = $('#message');
let messageTimer;
function setMessage(text, isError = false) {
  // One toast recipe for every admin workspace: visible class + tone class;
  // the dark surface keeps white text legible for both success and error.
  messageBox.textContent = text;
  messageBox.className = 'message visible' + (isError ? ' error' : '');
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { messageBox.textContent = ''; messageBox.className = 'message'; }, 5000);
}

const state = {
  branchId: null,
  storefront: null,
  registrationMode: null,
  plan: null,
  changes: []
};

function setValue(name, value) {
  const inputs = [...document.querySelectorAll(`[name="${name}"]`)];
  if (!inputs.length) return;
  if (inputs[0].type === 'radio') {
    for (const radio of inputs) radio.checked = radio.value === value;
    return;
  }
  const input = inputs[0];
  if (input.type === 'checkbox') input.checked = Boolean(value);
  else input.value = value ?? '';
}

function fillSettings(settings) {
  setValue('pharmacyName', settings.pharmacyName);
  setValue('contactPhone', settings.contactPhone);
  setValue('addressText', settings.addressText);
  setValue('workingHours', settings.workingHours);
  setValue('currencyCode', settings.currencyCode);
  setValue('taxRateBp', settings.taxRateBp);
  setValue('deliveryFeeMinor', settings.deliveryFeeMinor);
  setValue('minimumOrderMinor', settings.minimumOrderMinor);
  setValue('announcement', settings.announcement);
  setValue('ordersEnabled', settings.ordersEnabled);
  setValue('expiryAlertDays', settings.expiryAlertDays);
  setValue('lowStockThreshold', settings.lowStockThreshold);
  setValue('maintenanceMode', settings.maintenanceMode);
}

function readNumber(name) {
  const input = document.querySelector(`[name="${name}"]`);
  const value = Number(input.value);
  if (!Number.isSafeInteger(value)) throw new Error(`قيمة ${input.previousElementSibling?.textContent || name} غير صالحة.`);
  return value;
}

function bindSettingsForm(formId, fields, label) {
  $(formId).addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const status = form.querySelector('[role="status"], .muted[role="status"], .settings-save .muted');
    submit.disabled = true;
    try {
      const patch = {};
      for (const field of fields) {
        if (field.type === 'number') patch[field.name] = readNumber(field.name);
        else if (field.type === 'check') {
          patch[field.name] = document.querySelector(`[name="${field.name}"]`).checked;
        } else if (field.type === 'radio') {
          patch[field.name] = document.querySelector(`[name="${field.name}"]:checked`)?.value || '';
        } else {
          patch[field.name] = document.querySelector(`[name="${field.name}"]`).value.trim();
        }
      }
      const data = await api.request('/settings', { method: 'PATCH', body: patch });
      fillSettings(data.settings);
      if (status) status.textContent = 'تم الحفظ والتسجيل في سجل الرقابة.';
      setMessage(`تم حفظ ${label}.`);
    } catch (error) {
      if (status) status.textContent = '';
      setMessage(error.message || 'تعذر حفظ الإعدادات.', true);
    } finally {
      submit.disabled = false;
    }
  });
}

async function loadStorefrontControls() {
  if (!state.branchId) return;
  try {
    const data = await api.request(`/branches/${encodeURIComponent(state.branchId)}/storefront`);
    state.storefront = data.settings;
    $('#setting-demo-banner').checked = data.settings.showDemoBanner;
  } catch {
    $('#storefront-form').hidden = true;
  }
}

async function loadRegistrationMode() {
  try {
    const data = await api.request('/identity/customer-registration-settings');
    state.registrationMode = data.mode;
    $('#setting-registration-mode').value = data.mode;
  } catch {
    $('#registration-form').hidden = true;
  }
}

/* ---------- «خطة الطلبات»: معاينة حيّة، فروق، اعتماد بنسخة، وسجل ---------- */
const PLAN_WINDOWS = {
  partnerResponseWindowHours: [2, 4, 8],
  exchangeWindowHours: [12, 24, 48],
  reservationTtlHours: [1, 4, 12, 24]
};
const PLAN_LABELS = {
  orderApprovalPolicy: 'موافقة الإدارة على الطلبات العادية',
  partnerRoutingEnabled: 'توجيه الطلبات إلى الصيدلي الشريك',
  partnerResponseWindowHours: 'مهلة رد الشريك',
  exchangeWindowHours: 'مهلة التبادل بين الصيدليتين',
  reservationTtlHours: 'مدة حجز المخزون'
};
let previewSeq = 0;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function fillPlanSelects() {
  for (const [name, values] of Object.entries(PLAN_WINDOWS)) {
    const select = document.querySelector(`#plan-form select[name="${name}"]`);
    if (!select) continue;
    select.replaceChildren(...values.map(value => {
      const option = node('option', '', `${value} ساعة`);
      option.value = String(value);
      return option;
    }));
  }
}

function planDraft() {
  return {
    orderApprovalPolicy: document.querySelector('#plan-form [name="orderApprovalPolicy"]:checked')?.value || 'manual_approval',
    partnerRoutingEnabled: $('#setting-partner-routing').checked,
    partnerResponseWindowHours: Number($('#setting-partner-window').value),
    exchangeWindowHours: Number($('#setting-exchange-window').value),
    reservationTtlHours: Number($('#setting-reservation-ttl').value)
  };
}

function samePlan(a, b) {
  return a && b && Object.keys(PLAN_WINDOWS).every(key => a[key] === b[key]) &&
    a.orderApprovalPolicy === b.orderApprovalPolicy &&
    a.partnerRoutingEnabled === b.partnerRoutingEnabled;
}

function planDirty() {
  return Boolean(state.plan) && !samePlan(state.plan.plan, planDraft());
}

function applyPlanValues(plan) {
  for (const radio of document.querySelectorAll('#plan-form [name="orderApprovalPolicy"]')) {
    radio.checked = radio.value === plan.orderApprovalPolicy;
  }
  $('#setting-partner-routing').checked = plan.partnerRoutingEnabled;
  $('#setting-partner-window').value = String(plan.partnerResponseWindowHours);
  $('#setting-exchange-window').value = String(plan.exchangeWindowHours);
  $('#setting-reservation-ttl').value = String(plan.reservationTtlHours);
}

function renderDiffTable(table, changes) {
  const head = node('thead'), headRow = node('tr');
  for (const label of ['الحقل', 'قبل', 'بعد']) {
    const cell = node('th', '', label);
    cell.scope = 'col';
    headRow.append(cell);
  }
  head.append(headRow);
  const body = node('tbody');
  for (const change of changes) {
    const row = node('tr');
    const name = node('th', '', change.label);
    name.scope = 'row';
    row.append(name, node('td', 'cell-sub', change.beforeLabel), node('td', 'cell-main', change.afterLabel));
    body.append(row);
  }
  table.replaceChildren(head, body);
}

function renderChanges() {
  const wrap = $('#plan-changes-wrap');
  wrap.hidden = !(state.changes || []).length;
  if (!wrap.hidden) renderDiffTable($('#plan-changes'), state.changes);
  const approve = $('#plan-approve');
  approve.disabled = !state.plan?.canApprove || !planDirty() || !state.changes?.length;
}

function renderTracks(tracks) {
  const list = $('#plan-tracks');
  list.replaceChildren(...(tracks || []).map(track => {
    const item = node('div', 'plan-track');
    const head = node('div', 'plan-track-head');
    head.append(node('h4', '', track.title), node('small', '', track.audience));
    item.append(head, node('p', '', track.note));
    const steps = node('ol', 'plan-steps');
    for (const step of track.steps) {
      const line = node('li');
      const lineHead = node('div', 'plan-step-head');
      lineHead.append(node('strong', '', step.title), node('code', '', step.status));
      const details = node('dl');
      for (const [label, value] of [['المسؤول', step.role], ['الصلاحية', step.permission], ['القرار', step.decision], ['القيد', step.constraint]]) {
        if (!value) continue;
        const group = node('div');
        group.append(node('dt', '', label), node('dd', '', value));
        details.append(group);
      }
      line.append(lineHead, details);
      steps.append(line);
    }
    item.append(steps);
    return item;
  }));
}

function renderPlan(data) {
  state.plan = data;
  state.changes = [];
  const version = $('#plan-version');
  version.hidden = false;
  version.textContent = `النسخة المعتمدة #${data.version}`;
  const meta = $('#plan-meta');
  meta.replaceChildren();
  for (const [label, value] of [
    ['آخر اعتماد', data.approvedAt ? new Date(data.approvedAt).toLocaleString('ar', { timeZone: 'Asia/Aden' }) : '—'],
    ['الجهة', data.history?.[0]?.approvedByName || '—'],
    ['الاعتماد', data.canApprove ? 'من صلاحية المالك' : 'للعرض فقط']
  ]) {
    const group = node('div');
    group.append(node('dt', '', label), node('dd', '', value));
    meta.append(group);
  }
  $('#plan-readonly').hidden = Boolean(data.canApprove);
  for (const control of document.querySelectorAll('#plan-form input, #plan-form select')) {
    control.disabled = !data.canApprove;
  }
  $('#plan-discard').disabled = !data.canApprove;
  applyPlanValues(data.plan);
  renderTracks(data.tracks);
  $('#plan-changes-wrap').hidden = true;
  const rules = $('#plan-rules');
  rules.replaceChildren(...(data.fixedRules || []).map(rule => {
    const item = node('li');
    const text = node('div');
    text.append(node('strong', '', rule.label), node('small', '', rule.detail));
    item.append(text);
    return item;
  }));
  const history = $('#plan-history');
  history.replaceChildren(...(data.history || []).map(entry => {
    const item = node('li');
    const text = node('div');
    text.append(node('strong', '', entry.approvedByName), node('p', '', entry.summary));
    item.append(
      node('span', 'plan-history-version', `#${entry.version}`),
      text,
      node('time', '', entry.approvedAt ? new Date(entry.approvedAt).toLocaleString('ar', { timeZone: 'Asia/Aden' }) : '—')
    );
    return item;
  }));
  renderChanges();
}

async function loadPlan() {
  fillPlanSelects();
  try {
    renderPlan(await api.request('/admin/orders-plan'));
  } catch (error) {
    setMessage(error.message || 'تعذر تحميل خطة الطلبات.', true);
  }
}

async function previewPlanEdits() {
  if (!state.plan) return;
  if (!planDirty()) {
    state.changes = [];
    renderTracks(state.plan.tracks);
    renderChanges();
    return;
  }
  const current = ++previewSeq;
  try {
    const preview = await api.request('/admin/orders-plan/preview', {
      method: 'POST',
      body: { plan: planDraft() }
    });
    if (current !== previewSeq) return;
    state.changes = preview.changes;
    renderTracks(preview.tracks);
  } catch (error) {
    if (current !== previewSeq) return;
    state.changes = [];
    setMessage(error.message || 'تعذر تحديث المعاينة.', true);
  }
  renderChanges();
}

async function activatePlan() {
  if (!state.plan?.canApprove || !planDirty() || !state.changes?.length) return;
  const button = $('#plan-dialog-confirm');
  button.disabled = true;
  try {
    const data = await api.request('/admin/orders-plan/activate', {
      method: 'POST',
      body: { plan: planDraft(), expectedVersion: state.plan.version, confirm: true }
    });
    $('#plan-dialog').close();
    renderPlan(data.state);
    setMessage(`اعتُمدت الخطة كالنسخة ${data.result.version} وسُجّلت في سجل الرقابة.`);
  } catch (error) {
    $('#plan-dialog').close();
    if (error.code === 'PLAN_CHANGED') await loadPlan();
    setMessage(error.message || 'تعذر اعتماد الخطة.', true);
  } finally {
    button.disabled = false;
  }
}

function bindPlanPanel() {
  fillPlanSelects();
  const form = $('#plan-form');
  form.addEventListener('input', () => void previewPlanEdits());
  form.addEventListener('change', () => void previewPlanEdits());
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!state.plan?.canApprove || !planDirty() || !state.changes?.length) return;
    renderDiffTable($('#plan-dialog-diff'), state.changes);
    $('#plan-dialog-summary').textContent =
      `سيُعتمد ما بالجدول كالنسخة #${state.plan.version + 1} من خطة الطلبات.`;
    $('#plan-dialog').showModal();
  });
  $('#plan-discard').addEventListener('click', () => {
    if (!state.plan) return;
    applyPlanValues(state.plan.plan);
    void previewPlanEdits();
    setMessage('أُعيدت القيم إلى الخطة المعتمدة.');
  });
  $('#plan-dialog-confirm').addEventListener('click', () => void activatePlan());
  window.addEventListener('beforeunload', event => {
    if (planDirty()) event.preventDefault();
  });
}

startWorkspace(async () => {
  const [data, context] = await Promise.all([
    api.request('/settings'),
    api.request('/admin/branch-context')
  ]);
  state.branchId = context.activeBranchId;
  fillSettings(data.settings);

  const currencySelect = $('#setting-currency');
  currencySelect.replaceChildren();
  for (const currency of data.currencies || []) {
    const option = document.createElement('option');
    option.value = currency.code;
    option.textContent = `${currency.name} (${currency.code})`;
    currencySelect.append(option);
  }
  currencySelect.value = data.settings.currencyCode;

  bindSettingsForm('#identity-form', [
    { name: 'pharmacyName' }, { name: 'contactPhone' }, { name: 'currencyCode' },
    { name: 'taxRateBp', type: 'number' }, { name: 'addressText' }, { name: 'workingHours' }
  ], 'بيانات الهوية');
  bindSettingsForm('#store-form', [
    { name: 'deliveryFeeMinor', type: 'number' }, { name: 'minimumOrderMinor', type: 'number' },
    { name: 'announcement' }, { name: 'ordersEnabled', type: 'check' }
  ], 'إعدادات المتجر');
  bindSettingsForm('#inventory-form', [
    { name: 'expiryAlertDays', type: 'number' }, { name: 'lowStockThreshold', type: 'number' }
  ], 'قواعد المخزون');
  bindSettingsForm('#operations-form', [
    { name: 'maintenanceMode', type: 'check' }
  ], 'وضع التشغيل');
  bindPlanPanel();

  $('#refresh-settings').addEventListener('click', async () => {
    try {
      const fresh = await api.request('/settings');
      fillSettings(fresh.settings);
      await Promise.all([loadPlan(), loadStorefrontControls(), loadRegistrationMode()]);
      setMessage('تم تحديث الإعدادات من الخادم.');
    } catch (error) {
      setMessage(error.message || 'تعذر تحديث الإعدادات.', true);
    }
  });

  $('#storefront-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const current = state.storefront;
      if (!current) throw new Error('إعدادات متجر الفرع غير متاحة.');
      await api.request(`/branches/${encodeURIComponent(state.branchId)}/storefront`, {
        method: 'PATCH',
        body: {
          isEnabled: current.isEnabled,
          defaultCurrencyCode: current.currencyCode,
          allowPickup: current.allowPickup,
          allowDelivery: current.allowDelivery,
          pharmacyDisplayName: current.pharmacyDisplayName,
          pharmacyPhone: current.pharmacyPhone,
          whatsappPhone: current.whatsappPhone,
          whatsappUrl: current.whatsappUrl,
          showDemoBanner: $('#setting-demo-banner').checked
        }
      });
      state.storefront.showDemoBanner = $('#setting-demo-banner').checked;
      setMessage('تم حفظ لافتة متجر الفرع النشط.');
    } catch (error) {
      setMessage(error.message || 'تعذر حفظ لافتة المتجر.', true);
    } finally {
      submit.disabled = false;
    }
  });

  $('#registration-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const mode = $('#setting-registration-mode').value;
      await api.request('/identity/customer-registration-settings', { method: 'PATCH', body: { mode } });
      state.registrationMode = mode;
      setMessage('تم حفظ وضع تسجيل العملاء.');
    } catch (error) {
      setMessage(error.message || 'تعذر حفظ وضع التسجيل.', true);
    } finally {
      submit.disabled = false;
    }
  });

  await Promise.all([loadPlan(), loadStorefrontControls(), loadRegistrationMode()]);
}, { shell: 'admin' });
