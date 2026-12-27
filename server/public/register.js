import { createPlatformApi } from './platform-api.js';
import { normalizeYemeniPhone } from './customer-phone.js';

const $ = selector => document.querySelector(selector);
const api = createPlatformApi();
const form = $('#register-form');
const submit = form.querySelector('[type="submit"]');
const message = $('#message');
const nextStep = $('#next-step');
const stepCategories = $('#category-step');
const stepForm = form;
const cardsBox = $('#category-cards');
const backButton = $('#back-to-categories');

const KNOWN_ICONS = new Set(['user','building','bank','store','gift','star','settings','customers','branches','dashboard','globe','prescription','purchasing','receiving','courier','catalog','inventory','support','info','pin','search']);
const ICON_ALIASES = { pharmacy:'store', hospital:'building', clinic:'building', medicine:'prescription', pill:'prescription', company:'building', supplier:'purchasing', delivery:'courier' };
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  const key = ICON_ALIASES[String(name || '').toLowerCase()] || String(name || '').toLowerCase();
  const safe = KNOWN_ICONS.has(key) ? key : 'building';
  use.setAttribute('href', `/icons.svg#${safe}`);
  svg.append(use);
  return svg;
}
function show(text, isError = false) {
  message.textContent = text;
  message.className = isError ? 'auth-error' : 'form-feedback';
}
function hideNext() { nextStep.hidden = true; nextStep.textContent = ''; }

let categories = [];
let selected = null;
let branches = [];

function showCategoryStep(keepNotice = false) {
  stepCategories.hidden = false;
  stepForm.hidden = true;
  if (!keepNotice) hideNext();
}

function showFormStep() {
  stepCategories.hidden = true;
  stepForm.hidden = false;
  message.textContent = '';
}

function buildCards() {
  cardsBox.replaceChildren();
  const allowed = categories.filter(c => c.allowSelfRegistration);
  if (!allowed.length) {
    show('لا توجد فئات متاحة للتسجيل حالياً. راجع إدارة الصيدلية.', true);
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'لا توجد فئات مفعّلة تسمح بالتسجيل الذاتي حالياً.';
    cardsBox.append(note);
    return;
  }
  for (const category of allowed) {
    const label = document.createElement('label');
    label.className = 'category-card';
    label.dataset.code = category.code;
    if (category.requiresAdminApproval) label.dataset.requiresApproval = 'on';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'category';
    radio.value = category.code;
    radio.tabIndex = 0;
    radio.addEventListener('radio', () => {});
    radio.addEventListener('change', () => selectCategory(category.code));
    radio.setAttribute('aria-label', category.nameAr);
    const head = document.createElement('span');
    head.className = 'category-card-head';
    head.append(icon(category.icon));
    const title = document.createElement('strong');
    title.textContent = category.nameAr;
    head.append(title);
    const desc = document.createElement('span');
    desc.className = 'category-card-desc';
    desc.textContent = category.description || 'حساب مخصص لمتابعة أنشطتك';
    const badge = document.createElement('span');
    badge.className = 'category-badge';
    badge.textContent = category.requiresAdminApproval ? 'يتطلب اعتماد المدير' : 'يُفعّل فوراً';
    label.append(radio, head, desc, badge);
    cardsBox.append(label);
  }
}

function selectCategory(code) {
  selected = categories.find(c => c.code === code) ?? null;
  if (!selected) return;
  for (const card of cardsBox.querySelectorAll('.category-card')) {
    const radio = card.querySelector('input[type="radio"]');
    const selectedCard = card.dataset.code === code;
    card.classList.toggle('is-selected', selectedCard);
    if (radio) radio.checked = selectedCard;
  }
  buildForm();
  showFormStep();
  if (selected.kind === 'customer') loadBranches();
}

function commonField(label, name, { type = 'text', required = true, autocomplete = '', maxlength = 120, placeholder = '', helpId = '', dir = '', minlength = 0 } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const labelEl = document.createElement('label');
  labelEl.htmlFor = `field-${name}`;
  labelEl.textContent = label + (required ? ' *' : '');
  const input = document.createElement('input');
  input.id = `field-${name}`;
  input.name = name;
  input.type = type;
  if (required) input.required = true;
  input.maxLength = maxlength;
  if (minlength) input.minLength = minlength;
  if (type !== 'password' && type !== 'email') input.autocomplete = autocomplete;
  if (dir) input.dir = dir;
  if (placeholder) input.placeholder = placeholder;
  if (helpId) input.setAttribute('aria-describedby', helpId);
  wrap.append(labelEl, input);
  if (helpId) {
    const help = document.createElement('small');
    help.id = helpId;
    help.className = 'muted';
    help.textContent = 'تُقبل الصيغ المحلية والدولية وأرقام الهاتف العربية.';
    wrap.append(help);
  }
  return wrap;
}

function requiredField(schema) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const label = document.createElement('label');
  label.htmlFor = `field-${schema.key}`;
  label.textContent = schema.label + (schema.required ? ' *' : '');
  // Select and yes/no fields render the options the administrator defined, so a
  // visual field builder and the public form always agree on the stored value.
  if (schema.type === 'select' || schema.type === 'boolean') {
    const select = document.createElement('select');
    select.id = `field-${schema.key}`;
    select.name = `custom-${schema.key}`;
    if (schema.required) select.required = true;
    else select.add(new Option('بدون تحديد', ''));
    const choices = schema.type === 'boolean'
      ? [['true', 'نعم'], ['false', 'لا']]
      : (schema.options ?? []).map((option) => [option, option]);
    for (const [value, text] of choices) select.add(new Option(text, value));
    if (schema.defaultValue) select.value = schema.defaultValue;
    wrap.append(label, select);
    return wrap;
  }
  const input = document.createElement('input');
  input.id = `field-${schema.key}`;
  input.name = `custom-${schema.key}`;
  input.type = schema.type === 'date' ? 'date' : schema.type === 'number' ? 'number' : 'text';
  input.maxLength = Math.min(schema.maxLength, 500);
  if (schema.required) input.required = true;
  if (schema.defaultValue) input.value = schema.defaultValue;
  if (schema.type === 'number') input.inputMode = 'numeric';
  if (schema.type === 'date') input.setAttribute('inputmode', 'numeric');
  if (schema.type === 'date') input.style.direction = 'ltr';
  wrap.append(label, input);
  return wrap;
}

function buildForm() {
  const container = $('#dynamic-fields');
  container.replaceChildren();

  const owner = commonField(selected.kind === 'customer' ? 'الاسم الكامل' : 'اسم المالك', 'ownerName', { type: 'text', maxlength: 120, autocomplete: 'name', placeholder: 'مثال: أحمد محمد' });
  container.append(owner);

  container.append(commonField('رقم الهاتف اليمني', 'phone', { type: 'tel', maxlength: 32, placeholder: '77xxxxxxx', helpId: 'phone-help', dir: 'ltr' }));
  // help text element is rendered only when required; make sure help is visible
  const phoneHelp = container.querySelector('#phone-help');
  if (phoneHelp) phoneHelp.hidden = false;

  container.append(commonField('البريد الإلكتروني (اختياري)', 'email', { type: 'email', required: false, maxlength: 254, autocomplete: 'email', placeholder: 'name@example.com' }));

  if (selected.kind === 'customer') {
    const branchField = document.createElement('div');
    branchField.className = 'field';
    const branchLabel = document.createElement('label');
    branchLabel.htmlFor = 'field-branchId';
    branchLabel.textContent = 'فرع الصيدلية *';
    const branch = document.createElement('select');
    branch.id = 'field-branchId';
    branch.name = 'branchId';
    branch.required = true;
    branch.replaceChildren();
    branch.add(new Option(branches.length ? 'اختر الفرع' : 'لا توجد فروع متاحة حالياً', ''));
    for (const item of branches) branch.add(new Option(item.name, item.id));
    branchField.append(branchLabel, branch);
    container.append(branchField);
  } else {
    for (const field of selected.customFields ?? []) {
      container.append(requiredField(field));
    }
  }

  container.append(commonField('كلمة المرور', 'password', { type: 'password', maxlength: 1024, autocomplete: 'new-password', placeholder: '••••••••••', minlength: 8 }));
  container.append(commonField('تأكيد كلمة المرور', 'passwordConfirm', { type: 'password', maxlength: 1024, autocomplete: 'new-password', placeholder: '••••••••••', minlength: 8 }));

  const card = document.createElement('p');
  card.className = 'form-feedback muted';
  card.textContent = selected.requiresAdminApproval
    ? 'حسابك سيُنشأ بانتظار اعتماد إدارة الصيدلية ولن تستطيع تسجيل الدخول قبل الموافقة.'
    : 'سيُفعّل حسابك فوراً بعد الإرسال.';
  container.append(card);
}

backButton.addEventListener('click', () => {
  selected = null;
  showCategoryStep();
});

async function loadBranches() {
  if (selected?.kind !== 'customer') return;
  try {
    const result = await api.request('/storefront/branches');
    branches = result.branches || [];
    const select = document.querySelector('#field-branchId');
    if (select) {
      select.replaceChildren();
      select.add(new Option(branches.length ? 'اختر الفرع' : 'لا توجد فروع متاحة حالياً', ''));
      for (const branch of branches) select.add(new Option(branch.name, branch.id));
      if (!branches.length) submit.disabled = true;
    }
  } catch (error) {
    show(error.message || 'تعذر تحميل فروع الصيدلية. حاول تحديث الصفحة.', true);
  }
}

function collectFields() {
  const raw = Object.fromEntries(new FormData(form).entries());
  const fields = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith('custom-')) fields[key.slice('custom-'.length)] = value.trim();
  }
  return { ownerName: raw.ownerName?.trim() ?? '', phone: raw.phone?.trim() ?? '', email: raw.email?.trim() ?? '', password: raw.password ?? '', passwordConfirm: raw.passwordConfirm ?? '', branchId: raw.branchId ?? '', fields };
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const data = collectFields();
  const phone = normalizeYemeniPhone(data.phone);
  if (!phone) return show('أدخل رقم هاتف يمني صحيحاً، مثل 77xxxxxxx أو +96777xxxxxxx.', true);
  if (data.ownerName.length < 2) return show('أدخل الاسم الكامل.', true);
  if (data.password.length < 8) return show('كلمة المرور يجب ألا تقل عن 8 أحرف.', true);
  if (data.password !== data.passwordConfirm) return show('كلمتا المرور غير متطابقتين.', true);
  if (selected.kind === 'customer' && !data.branchId) return show('اختر فرع الصيدلية قبل الإرسال.', true);

  submit.disabled = true;
  submit.setAttribute('aria-busy', 'true');
  show('');
  hideNext();
  try {
    if (selected.kind === 'customer') {
      const result = await api.request('/auth/register', { method: 'POST', body: {
        displayName: data.ownerName, phone, password: data.password, branchId: data.branchId
      }});
      if (result?.approvalRequired || result?.registrationStatus === 'pending') {
        show('تم استلام طلب التسجيل بنجاح. حسابك بانتظار موافقة إدارة الصيدلية.');
        nextStep.textContent = 'بعد مراجعة الطلب والموافقة عليه، يمكنك تسجيل الدخول برقم هاتفك وكلمة المرور التي أنشأتها.';
        nextStep.hidden = false;
        submit.removeAttribute('aria-busy');
        form.hidden = true;
        showCategoryStep(true);
        return;
      }
      show('تم إنشاء حسابك وتفعيله بنجاح.');
      nextStep.textContent = 'سيتم نقلك إلى المتجر.';
      nextStep.hidden = false;
      const target = new URLSearchParams(location.search).get('returnTo');
      window.location.replace(target === '/app/store#cart' ? target : '/storefront.html');
      return;
    }

    // entity registration
    const result = await api.request('/auth/register-entity', { method: 'POST', body: {
      categoryCode: selected.code,
      ownerName: data.ownerName,
      phone,
      email: data.email || null,
      password: data.password,
      fields: data.fields
    }});
    if (result?.approvalRequired || result?.registrationStatus === 'pending') {
      show('تم استلام طلب التسجيل بنجاح. حسابك الآن بانتظار موافقة إدارة المنصة، ولن تتمكن من تسجيل الدخول قبل الموافقة.');
      nextStep.textContent = 'بعد مراجعة الطلب والموافقة عليه، يمكنك تسجيل الدخول برقم هاتفك وكلمة المرور التي أنشأتها.';
      nextStep.hidden = false;
      submit.removeAttribute('aria-busy');
      form.hidden = true;
      showCategoryStep(true);
      return;
    }
    show('تم إنشاء حسابك وتفعيله بنجاح.');
    nextStep.textContent = 'سيتم نقلك إلى بوابتك.';
    nextStep.hidden = false;
    window.location.replace(selected.defaultLandingRoute || '/entity-portal.html');
  } catch (error) {
    if (error.status === 409) show('يوجد حساب مسجل مسبقاً بهذا الرقم أو البريد. جرّب تسجيل الدخول أو تواصل مع الإدارة.', true);
    else if (error.status === 429) show('تم تجاوز عدد محاولات التسجيل المسموح. يرجى الانتظار ثم المحاولة مجدداً.', true);
    else if (error.status === 403 && error.code === 'REGISTRATION_DISABLED') show('التسجيل الذاتي متوقف حالياً لهذه الفئة من إدارة المنصة.', true);
    else show(error.message || 'تعذر إنشاء الحساب. تحقق من البيانات وحاول مجدداً.', true);
    submit.disabled = false;
    submit.removeAttribute('aria-busy');
  }
});

async function init() {
  try {
    const config = await api.request('/bootstrap/config');
    categories = config.categories || [];
    buildCards();
  } catch (error) {
    show(error.message || 'تعذر تحميل فئات الحسابات. حاول تحديث الصفحة.', true);
  }
}

init();
document.querySelector('main').hidden = false;
