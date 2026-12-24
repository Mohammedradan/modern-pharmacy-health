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
  registrationMode: null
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
  setValue('orderApprovalPolicy', settings.orderApprovalPolicy || 'manual_approval');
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
    { name: 'announcement' }, { name: 'ordersEnabled', type: 'check' },
    { name: 'orderApprovalPolicy', type: 'radio' }
  ], 'إعدادات المتجر');
  bindSettingsForm('#inventory-form', [
    { name: 'expiryAlertDays', type: 'number' }, { name: 'lowStockThreshold', type: 'number' }
  ], 'قواعد المخزون');
  bindSettingsForm('#operations-form', [
    { name: 'maintenanceMode', type: 'check' }
  ], 'وضع التشغيل');

  $('#refresh-settings').addEventListener('click', async () => {
    try {
      const fresh = await api.request('/settings');
      fillSettings(fresh.settings);
      await Promise.all([loadStorefrontControls(), loadRegistrationMode()]);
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

  await Promise.all([loadStorefrontControls(), loadRegistrationMode()]);
}, { shell: 'admin' });
