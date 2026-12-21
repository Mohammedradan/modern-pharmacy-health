import { api, confirmDialog, icon, startWorkspace } from './platform-shell.js';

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

const MODULES = [
  { key: 'storefront', label: 'المتجر' },
  { key: 'profile', label: 'ملف الجهة' },
  { key: 'offers', label: 'العروض' },
  { key: 'stats', label: 'الإحصاءات' }
];

const state = { categories: [] };
const CATEGORY_ICONS = [
  'building', 'store', 'prescription', 'user', 'bank', 'globe',
  'catalog', 'inventory', 'support', 'courier', 'branches', 'gift', 'star', 'dashboard', 'customers', 'purchasing', 'receiving'
];
const CATEGORY_ICON_ALIASES = {
  pharmacy: 'store', medical: 'prescription', clinic: 'building',
  medicine: 'prescription', drug: 'prescription', pill: 'prescription', hospital: 'building',
  company: 'building', organization: 'building', supplier: 'purchasing',
  delivery: 'courier', users: 'customers', briefcase: 'building', heart: 'customers'
};
function normalizeCategoryIcon(value) {
  const key = String(value || '').trim().toLowerCase();
  const normalized = CATEGORY_ICON_ALIASES[key] || key;
  return CATEGORY_ICONS.includes(normalized) ? normalized : 'building';
}
function categoryIcon(value) {
  return icon(normalizeCategoryIcon(value));
}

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

function openCategoryDialog(category) {
  const editing = !!category;
  const isCustomer = category?.code === 'customer';

  const dialog = element('dialog', 'form-dialog wide');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.append(element('h2', '', editing ? `تعديل الفئة: ${category.nameAr}` : 'فئة جديدة'));

  const grid = element('div', 'dialog-grid');
  const inputs = {};

  const fields = [
    { name: 'code', label: 'كود الفئة (يُستخدم في تقليص الطلبات — أحرف إنجليزية صغيرة)', required: true, placeholder: 'pharmacy', pattern: '[a-z][a-z0-9_-]{2,40}', editable: !editing, full: true },
    { name: 'nameAr', label: 'اسم الفئة', required: true, minlength: 2 },
    { name: 'icon', label: 'أيقونة الفئة', iconSelect: true },
    { name: 'themeAccent', label: 'لون الشريط المميز (hex)', placeholder: '#00594c', pattern: '^#[0-9a-fA-F]{6}$' },
    { name: 'description', label: 'الوصف', full: true, textarea: true },
    { name: 'defaultLandingRoute', label: 'المسار الافتراضي بعد الاعتماد (/….html)', placeholder: '/entity-portal.html', pattern: '^/[a-z0-9-]+\\.html$' },
    { name: 'autoPublishOffers', label: 'النشر التلقائي للعروض الجديدة', full: true, checkbox: true },
    { name: 'allowSelfRegistration', label: 'يسمح بالتسجيل الذاتي', full: true, checkbox: true },
    { name: 'requiresAdminApproval', label: 'يتطلب اعتماد المدير قبل تفعيل الجهة', full: true, checkbox: true },
    { name: 'isActive', label: 'الفئة نشطة', full: true, checkbox: true }
  ];

  for (const field of fields) {
    const wrap = element('div', field.full ? 'field full' : 'field');
    let input;
    if (field.checkbox) {
      const row = element('div', 'check-field');
      input = document.createElement('input');
      input.type = 'checkbox';
      input.id = `category-${field.name}`;
      input.name = field.name;
      const label = element('label', '', field.label);
      label.htmlFor = input.id;
      row.append(input, label);
      wrap.append(row);
    } else if (editing && isCustomer && field.name === 'code') {
      wrap.append(element('p', 'muted', 'لا يمكن تغيير كود فئة العملاء.'));
      inputs[field.name] = Object.assign(document.createElement('input'), { type: 'hidden', name: field.name, value: '' });
      grid.append(wrap);
      continue;
    } else if (editing && isCustomer && field.name === 'nameAr') {
      // The customer category name is fixed in shape; show it read-only instead of editing.
      const label = element('label', '', field.label);
      label.htmlFor = `category-${field.name}`;
      const input = document.createElement('input');
      input.id = `category-${field.name}`;
      input.name = field.name;
      input.type = 'text';
      input.value = category.nameAr ?? '';
      input.disabled = true;
      input.readOnly = true;
      wrap.append(label, input);
      inputs[field.name] = input;
      grid.append(wrap);
      continue;
    } else {
      const label = element('label', '', field.label);
      label.htmlFor = `category-${field.name}`;
      input = field.iconSelect ? document.createElement('select') : (field.textarea ? document.createElement('textarea') : document.createElement('input'));
      input.id = `category-${field.name}`;
      input.name = field.name;
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.iconSelect) {
        for (const name of CATEGORY_ICONS) {
          const option = document.createElement('option');
          option.value = name;
          option.textContent = name;
          input.append(option);
        }
      }
      if (field.required) input.required = true;
      if (field.minlength) input.minLength = field.minlength;
      if (field.pattern) input.pattern = field.pattern;
      if (field.textarea) input.rows = 3;
      if (field.editable === false) { input.disabled = true; input.readOnly = true; }
      if (editing && isCustomer && (field.name === 'defaultLandingRoute' || field.name === 'description' || field.name === 'icon' || field.name === 'themeAccent')) {
        wrap.style.display = 'none';
      }
      wrap.append(label, input);
    }
    inputs[field.name] = input;
    if (category) {
      if (field.checkbox) input.checked = !!category[field.name];
      else {
        input.value = field.iconSelect ? normalizeCategoryIcon(category[field.name]) : (category[field.name] ?? '');
        if (field.iconSelect) input.dataset.displayValue = input.value;
      }
    } else {
      if (field.checkbox) input.checked = field.name === 'isActive';
    }
    grid.append(wrap);
  }

  const moduleField = element('div', 'field full');
  moduleField.append(element('label', '', 'الوحدات الممكّنة لهذه الفئة'));
  const moduleGrid = element('div', 'module-checks');
  const moduleInputs = {};
  for (const module of MODULES) {
    const row = element('div', 'check-field');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = `module-${module.key}`;
    input.name = `module-${module.key}`;
    const label = element('label', '', module.label);
    label.htmlFor = input.id;
    row.append(input, label);
    moduleInputs[module.key] = input;
    if (category) input.checked = (category.enabledModules || []).includes(module.key);
    else input.checked = module.key === 'profile' || module.key === 'stats';
    moduleGrid.append(row);
  }
  if (editing && isCustomer) moduleField.style.display = 'none';
  moduleField.append(moduleGrid);

  const feedback = element('p', 'form-feedback');
  feedback.setAttribute('role', 'status');
  const actions = element('div', 'dialog-actions');
  const submit = element('button', 'primary', editing ? 'حفظ التعديلات' : 'إنشاء الفئة');
  submit.type = 'submit';
  const cancel = element('button', 'secondary', 'إلغاء');
  cancel.type = 'button';
  cancel.addEventListener('click', () => dialog.close());
  actions.append(submit, cancel);
  form.append(grid, moduleField, feedback, actions);
  dialog.append(form);
  document.body.append(dialog);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const values = {};
    for (const [name, input] of Object.entries(inputs)) {
      if (input.type === 'checkbox') values[name] = input.checked;
      else values[name] = input.value.trim();
    }
    const modules = MODULES.map(m => m.key).filter(key => moduleInputs[key].checked);

    if (!editing && values.code && !/^[a-z][a-z0-9_-]{2,40}$/.test(values.code)) {
      feedback.textContent = 'الكود يجب أن يبدأ بحرف صغير ويحتوي 3-40 حرفاً (أحرف إنجليزية صغيرة أو أرقام أو شرطين تحتيين/ألياف).';
      return;
    }
    if (!editing && !modules.length) {
      feedback.textContent = 'فعّل وحدة واحدة على الأقل.';
      return;
    }
    if (values.themeAccent && !/^#[0-9a-fA-F]{6}$/.test(values.themeAccent)) {
      feedback.textContent = 'اللون يجب أن يكون hex بصيغة #RRGGBB.';
      return;
    }

    submit.disabled = true;
    try {
      if (editing) {
        const patch = {};
        if (isCustomer) {
          // The customer category is a fixed platform mode: only its behavioural
          // flags may change, never its shape or routing.
          patch.allowSelfRegistration = Boolean(values.allowSelfRegistration);
          patch.requiresAdminApproval = Boolean(values.requiresAdminApproval);
          patch.autoPublishOffers = Boolean(values.autoPublishOffers);
          patch.isActive = Boolean(values.isActive);
        } else {
          if (values.nameAr) patch.nameAr = values.nameAr;
          if (values.description) patch.description = values.description;
          if (values.icon && inputs.icon?.value !== inputs.icon?.dataset.displayValue) patch.icon = values.icon;
          if (values.themeAccent) patch.themeAccent = values.themeAccent;
          if (values.defaultLandingRoute !== undefined && values.defaultLandingRoute !== '') patch.defaultLandingRoute = values.defaultLandingRoute;
          patch.allowSelfRegistration = Boolean(values.allowSelfRegistration);
          patch.requiresAdminApproval = Boolean(values.requiresAdminApproval);
          patch.autoPublishOffers = Boolean(values.autoPublishOffers);
          patch.isActive = Boolean(values.isActive);
          patch.enabledModules = modules;
        }
        await api.request(`/admin/categories/${encodeURIComponent(category.code)}`, { method: 'PATCH', body: patch });
      } else {
        await api.request('/admin/categories', {
          method: 'POST',
          body: {
            code: values.code,
            nameAr: values.nameAr,
            description: values.description || '',
            icon: values.icon || 'building',
            allowSelfRegistration: Boolean(values.allowSelfRegistration),
            requiresAdminApproval: Boolean(values.requiresAdminApproval),
            autoPublishOffers: Boolean(values.autoPublishOffers),
            defaultLandingRoute: values.defaultLandingRoute || '/entity-portal.html',
            enabledModules: modules,
            themeAccent: values.themeAccent || '#00594c'
          }
        });
      }
      dialog.close();
      setMessage(editing ? 'تم حفظ تعديل الفئة.' : 'تم إنشاء الفئة.');
      await loadCategories();
    } catch (error) {
      feedback.textContent = error.message || 'تعذّر حفظ الفئة.';
      submit.disabled = false;
    }
  });
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
}

function renderRow(category) {
  const row = element('tr');
  const main = element('td');
  main.append(element('strong', 'cell-main', category.nameAr));
  const iconLine = element('small', 'cell-sub');
  iconLine.append(categoryIcon(category.icon), document.createTextNode(` ${normalizeCategoryIcon(category.icon)} · ${category.code}`));
  main.append(iconLine);
  const desc = element('td');
  desc.append(element('small', '', category.description || '—'));
  const allowed = element('td');
  const regBadge = element('span', `badge ${category.allowSelfRegistration ? 'on' : 'off'}`);
  regBadge.textContent = category.allowSelfRegistration ? 'تسجيل ذاتي' : 'مغلق للتسجيل الذاتي';
  allowed.append(regBadge);
  const activeBadge = element('span', `badge ${category.isActive ? 'on' : 'off'}`, category.isActive ? 'نشطة' : 'معطّلة');
  allowed.append(activeBadge);
  const approval = element('td');
  approval.append(element('small', '', category.requiresAdminApproval ? 'يتطلب اعتماد المدير' : 'يُفعّل فوراً'));
  const modules = element('td');
  const moduleLabels = MODULES.filter(m => (category.enabledModules || []).includes(m.key)).map(m => m.label);
  modules.append(element('small', '', moduleLabels.length ? moduleLabels.join(' · ') : '—'));
  const actions = element('td', 'table-actions');
  if (category.isActive) {
    actions.append(button('تعطيل', 'warning', () => toggleCategory(category, false)));
  } else {
    actions.append(button('تفعيل', 'primary', () => toggleCategory(category, true)));
  }
  actions.append(button('تعديل', 'secondary', () => openCategoryDialog(category)));
  row.append(main, desc, allowed, approval, modules, actions);
  return row;
}

async function toggleCategory(category, next) {
  const warning = next
    ? `سيتم تفعيل الفئة «${category.nameAr}». هل تريد المتابعة؟`
    : `سيتم تعطيل الفئة «${category.nameAr}» ومنع استخدامها في الجهات الجديدة. هل تريد المتابعة؟`;
  if (!(await confirmDialog(warning, { title: 'تغيير حالة الفئة' }))) return;
  try {
    await api.request(`/admin/categories/${encodeURIComponent(category.code)}`, {
      method: 'PATCH',
      body: { isActive: next }
    });
    setMessage(next ? 'تم تفعيل الفئة.' : 'تم تعطيل الفئة.');
    await loadCategories();
  } catch (error) {
    setMessage(error.message || 'تعذّر تغيير حالة الفئة.', true);
  }
}

function visibleCategories() {
  const query = ($('#category-search')?.value || '').trim().toLocaleLowerCase();
  const status = $('#category-status-filter')?.value || 'all';
  return state.categories.filter(category => {
    if (status === 'active' && !category.isActive) return false;
    if (status === 'inactive' && category.isActive) return false;
    if (!query) return true;
    return [category.nameAr, category.code, category.icon, category.description]
      .some(value => String(value || '').toLocaleLowerCase().includes(query));
  });
}

function renderTable() {
  const root = $('#categories-table');
  const visible = visibleCategories();
  const count = $('#category-count');
  if (count) {
    const total = state.categories.length;
    count.textContent = visible.length === total ? `${total} فئة` : `${visible.length} من ${total} فئة`;
  }
  root.replaceChildren();
  if (!visible.length) {
    const empty = element('p', 'empty with-icon', state.categories.length ? 'لا توجد نتائج مطابقة للبحث.' : 'لا توجد فئات بعد.');
    empty.prepend(icon('building'));
    root.append(empty);
    return;
  }
  const table = element('table', 'data-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['الفئة', 'الوصف', 'التسجيل', 'الاعتماد', 'الوحدات', 'الإجراء']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = document.createElement('tbody');
  for (const category of visible) tbody.append(renderRow(category));
  table.append(tbody);
  root.append(table);
}

async function loadCategories() {
  const data = await api.request('/admin/categories');
  state.categories = data.categories || [];
  renderTable();
}

startWorkspace(async () => {
  try {
    await loadCategories();
  } catch (error) {
    setMessage(error.message || 'تعذّر تحميل الفئات.', true);
    const empty = element('p', 'empty with-icon', 'تعذّر تحميل الفئات.');
    empty.prepend(icon('building'));
    $('#categories-table').replaceChildren(empty);
    return;
  }
  $('#add-category').addEventListener('click', () => openCategoryDialog(null));
  const refreshVisible = () => renderTable();
  $('#category-search')?.addEventListener('input', refreshVisible);
  $('#category-status-filter')?.addEventListener('change', refreshVisible);
}, { shell: 'admin' });
