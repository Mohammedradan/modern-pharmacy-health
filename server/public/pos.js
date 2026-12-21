import { api, confirmDialog, icon, promptDialog, startWorkspace } from './platform-shell.js';

const $ = selector => document.querySelector(selector);
const basket = new Map();
const pendingKeys = new Map();
const statusNames = {draft:'مسودة', posted:'مرحّل', cancelled:'ملغى'};
let branchId, permissions, draftKey = null, cursor, search = '', offset = 0, number = '';
let busy = false;
const can = code => permissions.has(code);
const key = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,'0')).join('');
function pendingKey(slot, signature = '') {
  const current = pendingKeys.get(slot);
  if (current && current.signature === signature) return current.key;
  const generated = key();
  pendingKeys.set(slot, {signature, key: generated});
  return generated;
}
function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}
function button(text, action, style = 'secondary') {
  const item = node('button', text, style);
  item.type = 'button';
  item.addEventListener('click', action);
  return item;
}
function money(value, scale, currency = 'YER') {
  const digits = String(value).padStart(scale + 1, '0');
  const whole = scale ? digits.slice(0, -scale) : digits;
  const decimal = scale ? digits.slice(-scale).replace(/0+$/, '') : '';
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimal ? '.' + decimal : '') + ' ' + (currency === 'YER' ? 'ر.ي' : currency);
}
function verifyBranch(id) {
  if (id !== branchId) throw new Error('تغيّر الفرع النشط. أعد تحميل الصفحة قبل المتابعة.');
}
const errors = {
  INSUFFICIENT_STOCK:'الكمية المتاحة لا تكفي لترحيل البيع.',
  SALE_CONFLICT:'تعذّر تنفيذ البيع. راجع حالة المستند والمخزون وأسعار الفرع.',
  FINANCE_CONFLICT:'تعذّر إصدار الفاتورة. تحقّق من سجل الفواتير والوردية وطريقة الدفع.',
  NETWORK_ERROR:'انقطع الاتصال. راجع السجل قبل إعادة المحاولة.',
  RESOURCE_NOT_FOUND:'المستند غير متاح في الفرع النشط.'
};
// Serialize UI commands; never automatically repeat a financial write.
async function run(task) {
  if (busy) return;
  busy = true;
  $('.pos').setAttribute('aria-busy', 'true');
  $('#feedback').textContent = '';
  try { await task(); }
  catch (error) {
    const target = $('#document').open ? $('#doc-note') : $('#feedback');
    target.textContent = errors[error.code] || (/[\u0600-\u06ff]/.test(error.message) ? error.message : 'تعذّر إتمام العملية. راجع السجل وحاول مجددًا.');
    target.scrollIntoView({block:'nearest'});
  } finally {
    busy = false;
    $('.pos').removeAttribute('aria-busy');
  }
}
function write(path, body, idempotencyKey) {
  return api.request(path, {method:'POST', body, idempotencyKey});
}
function showView(sell) {
  $('.counter').hidden = !sell;
  $('.journal').hidden = sell;
  $('#sell').setAttribute('aria-pressed', String(sell));
  $('#history').setAttribute('aria-pressed', String(!sell));
  $('.counter').classList.remove('show-cart');
}

async function findProducts(more = false) {
  const term = more ? search : $('#query').value.trim();
  const params = new URLSearchParams({limit: '18', search: term});
  if (more && cursor) params.set('afterSku', cursor);
  const result = await api.request('/catalog/products?' + params);
  verifyBranch(result.branchId);
  const root = $('#products');
  if (!more) root.replaceChildren();
  search = term;
  cursor = result.products.at(-1)?.sku;
  $('#more').hidden = result.products.length < 18;
  for (const product of result.products) {
    const item = button('', () => run(() => chooseUnit(product.id)), 'product');
    item.disabled = !product.isActive || product.requiresPrescription;
    const text = !product.isActive ? 'غير نشط' : product.requiresPrescription ? 'يتطلب وصفة' : product.genericName;
    const details = node('span');
    details.append(node('strong', product.name), node('small', [product.sku, text].filter(Boolean).join(' · ')));
    item.append(icon(product.requiresPrescription ? 'prescription' : 'pill'), details);
    if (!item.disabled) item.append(icon('plus'));
    root.append(item);
  }
  if (!root.childElementCount) root.append(node('p', 'لا توجد أصناف مطابقة.', 'empty'));
}
async function lookup() {
  const term = $('#query').value.trim();
  if (/^[A-Za-z0-9_-]+$/.test(term)) {
    let result;
    try { result = await api.request('/catalog/barcodes/' + encodeURIComponent(term)); }
    catch (error) { if (![400,404].includes(error.status)) throw error; }
    if (result) return chooseUnit(result.barcode.product.id, result.barcode.productUnit.id);
  }
  await findProducts();
}
async function chooseUnit(id, scannedUnit) {
  const data = await api.request('/catalog/products/' + encodeURIComponent(id));
  verifyBranch(data.branchId);
  const product = data.product;
  if (!product.isActive || product.requiresPrescription) throw new Error('هذا الصنف غير متاح للبيع المباشر.');
  $('#product-name').textContent = product.name;
  const root = $('#prices');
  root.replaceChildren();
  for (const price of data.prices) {
    if (price.currencyCode !== 'YER' || (scannedUnit && scannedUnit !== price.productUnitId)) continue;
    if (!data.units.some(unit => unit.id === price.productUnitId && unit.canSell)) continue;
    const add = button('', () => {
      if (busy) return;
      const old = basket.get(price.productUnitId);
      if (!old && basket.size >= 100) return;
      basket.set(price.productUnitId, {...price, productId:id, name:product.name, quantity:(old?.quantity ?? 0) + 1});
      $('#units').close();
      renderBasket();
      $('#query').select();
    }, 'unit');
    add.append(icon('plus'), node('span', price.unitName), node('strong', money(price.amountMinor, price.minorUnitScale)));
    root.append(add);
  }
  if (!root.childElementCount) root.append(node('p', 'لا توجد وحدة بيع بسعر ساري بالريال اليمني.', 'empty'));
  else if (basket.size >= 100) root.replaceChildren(node('p','بلغت السلة الحد الأقصى (100 بند).', 'empty'));
  $('#units').showModal();
}
function renderBasket() {
  draftKey = null;
  const root = $('#lines');
  root.replaceChildren();
  let sum = 0n;
  for (const [id, line] of basket) {
    const row = node('article');
    const subtotal = BigInt(line.amountMinor) * BigInt(line.quantity);
    sum += subtotal;
    const quantity = node('input');
    quantity.type = 'number'; quantity.min = '1'; quantity.step = '1'; quantity.value = line.quantity;
    quantity.setAttribute('aria-label', 'كمية ' + line.name);
    quantity.addEventListener('change', () => {
      const value = Number(quantity.value);
      if (busy || !Number.isSafeInteger(value) || value < 1) { quantity.value = line.quantity; return; }
      if (value === line.quantity) return;
      line.quantity = value;
      renderBasket();
    });
    const remove = button('حذف', () => { if (busy) return; basket.delete(id); renderBasket(); }, 'delete');
    remove.setAttribute('aria-label', 'حذف ' + line.name);
    row.append(node('strong', line.name), remove, node('small', line.unitName + ' · ' + money(line.amountMinor,line.minorUnitScale)),
      quantity, node('b', money(subtotal,line.minorUnitScale)));
    root.append(row);
  }
  if (!basket.size) root.append(node('p','أضف صنفًا من الدليل لبدء البيع.', 'empty'));
  $('#count').textContent = basket.size + ' بند';
  $('#estimate').textContent = money(sum, basket.values().next().value?.minorUnitScale ?? 0);
  $('#cart-link').textContent = `السلة (${basket.size}) · ${$('#estimate').textContent}`;
  $('#draft').disabled = !basket.size;
}
async function reloadSale(id, fallbackMessage) {
  try { await openSale(id); }
  catch {
    const target = $('#document').open ? $('#doc-note') : $('#feedback');
    if ($('#document').open) $('#actions').replaceChildren(button('تحديث المستند', () => run(() => openSale(id))));
    target.textContent = fallbackMessage;
    target.scrollIntoView({block:'nearest'});
  }
}
async function saveDraft() {
  const lines = Array.from(basket.values(), line => ({productId:line.productId, productUnitId:line.productUnitId, quantityNumerator:line.quantity}));
  if (!draftKey) draftKey = key();
  const {sale} = await write('/sales', {expectedBranchId:branchId, currencyCode:'YER', lines}, draftKey);
  draftKey = null;
  basket.clear();
  renderBasket();
  $('.counter').classList.remove('show-cart');
  await reloadSale(sale.id, 'تم حفظ مسودة البيع ' + sale.saleNumber + '، لكن تعذر فتح المستند. راجع السجل وحاول مجددًا.');
}

async function history(pageOffset = 0, term = $('#number').value.trim()) {
  const result = await api.request('/sales?' + new URLSearchParams({offset: pageOffset, search:term}));
  if (!branchId) branchId = result.branchId;
  verifyBranch(result.branchId);
  $('#branch').textContent = result.branchName;
  offset = pageOffset; number = term;
  const records = $('#records');
  records.replaceChildren();
  for (const sale of result.sales) {
    const row = button('', () => run(() => openSale(sale.id)), 'record');
    row.append(node('bdi',sale.saleNumber), node('small',new Date(sale.createdAt).toLocaleString('ar-YE-u-nu-latn')),
      node('span',statusNames[sale.status], 'state ' + sale.status), node('strong',money(sale.totalMinor,sale.scale,sale.currencyCode)),
      node('bdi',sale.invoiceNumber || 'عرض التفاصيل'), icon('chevron'));
    records.append(row);
  }
  if (!result.sales.length) records.append(node('p','لا توجد مبيعات مطابقة.', 'empty'));
  $('#prev').disabled = !offset;
  $('#next').disabled = !result.hasMore;
  return result.canCreate;
}
function paymentControls(sale, options) {
  const method = node('select');
  method.setAttribute('aria-label','طريقة التحصيل');
  const choices = [];
  for (const item of options.methods) {
    const shifts = item.cash ? options.shifts.filter(shift => shift.currencyCode === sale.currency_code) : [null];
    for (const shift of shifts) {
      method.add(new Option(item.name + (shift ? ' · ' + shift.name : ''), String(choices.length)));
      choices.push({item, shift});
    }
  }
  if (!choices.length) {
    $('#actions').append(node('p','لا توجد وسيلة تحصيل متاحة. يتطلب النقد وردية مفتوحة لك بعملة البيع.', 'empty'));
    return;
  }
  const reference = node('input');
  reference.maxLength = 120;
  reference.placeholder = 'مرجع العملية';
  reference.setAttribute('aria-label', reference.placeholder);
  const confirm = node('input');
  confirm.type = 'checkbox';
  const label = node('label');
  label.append(confirm, ' أؤكد استلام كامل المبلغ بهذه الطريقة');
  const slot = 'invoice:' + sale.id;
  function syncMethod() {
    confirm.checked = false;
    reference.hidden = !choices[method.selectedIndex].item.reference;
  }
  function update() {
    syncMethod();
    pendingKeys.delete(slot);
  }
  method.addEventListener('change', update);
  reference.addEventListener('input', update);
  syncMethod();
  const issue = button('تسجيل التحصيل وإصدار الفاتورة', () => run(async () => {
    const {item, shift} = choices[method.selectedIndex];
    if (item.reference && !reference.value.trim()) throw new Error('أدخل مرجع العملية.');
    if (!confirm.checked) throw new Error('أكد استلام المبلغ قبل تسجيل التحصيل.');
    const payment = {paymentMethodId:item.id, amountMinor:sale.total_minor, cashShiftId:shift?.id,
      externalReference:item.reference ? reference.value.trim() : null};
    await write('/sales/' + sale.id + '/invoice', {payments:[payment]}, pendingKey(slot, JSON.stringify(payment)));
    pendingKeys.delete(slot);
    await reloadSale(sale.id, 'تم تسجيل التحصيل وإصدار الفاتورة، لكن تعذر تحديث العرض. أعد فتح المستند أو اضغط تحديث.');
  }), 'primary');
  $('#actions').append(method, reference, label, issue);
}
async function openSale(id) {
  const {sale} = await api.request('/sales/' + encodeURIComponent(id));
  verifyBranch(sale.branch_id);
  const invoice = sale.invoiceId ? (await api.request('/invoices/' + encodeURIComponent(sale.invoiceId))).invoice : null;
  const doc = invoice || sale;
  $('#document').classList.toggle('issued', Boolean(invoice));
  const amount = value => money(value, doc.currency_minor_scale, doc.currency_code);
  $('#doc-title').textContent = invoice ? 'فاتورة ' + invoice.invoice_number : 'بيع ' + sale.sale_number;
  $('#meta').textContent = [$('#branch').textContent, new Date(doc.created_at).toLocaleString('ar-YE-u-nu-latn'), statusNames[sale.status]].join(' · ');
  const root = $('#snapshot');
  root.replaceChildren();
  for (const line of doc.lines) {
    const row = node('article');
    const unit = sale.lines.find(item => item.id === (line.sale_line_id || line.id))?.unit_name || '';
    const quantity = line.entered_quantity_numerator + (line.entered_quantity_denominator === '1' ? '' : '/' + line.entered_quantity_denominator);
    row.append(node('strong',line.product_name_snapshot), node('small',`${line.sku_snapshot} · ${quantity} ${unit} × ${amount(line.unit_price_minor)}`), node('b',amount(line.line_total_minor)));
    root.append(row);
  }
  for (const [label, value] of [['الضريبة', doc.tax_minor], ['رسوم التوصيل', doc.delivery_fee_minor]]) {
    if (BigInt(value ?? '0') > 0n) {
      const charge = node('article');
      charge.append(node('strong', label), node('b', amount(value)));
      root.append(charge);
    }
  }
  $('#amount').textContent = amount(doc.total_minor);
  const note = $('#doc-note');
  const actions = $('#actions');
  actions.replaceChildren();
  note.textContent = '';
  if (!$('#document').open) $('#document').showModal();
  if (sale.status !== 'draft') {
    pendingKeys.delete('post:' + id);
    pendingKeys.delete('cancel:' + id);
  }
  if (invoice) {
    pendingKeys.delete('invoice:' + id);
    note.textContent = `البيع ${sale.sale_number} · المدفوع ${amount(invoice.paid_minor)} · الآجل ${amount(invoice.credit_minor)}`;
    actions.append(button('طباعة الفاتورة', () => window.print()));
  } else if (sale.status === 'draft' && sale.source_type === 'pos') {
    note.textContent = 'راجع أسعار الخادم. الترحيل يخصم المخزون ولا يُسجّل تحصيلًا ماليًا.';
    if (can('sales.sale.post')) {
      actions.append(button('ترحيل البيع وخصم المخزون', () => run(async () => {
        if (!(await confirmDialog('تأكيد ترحيل البيع وخصم المخزون بقيمة ' + amount(sale.total_minor) + '؟',{title:'ترحيل البيع',confirmLabel:'ترحيل وخصم المخزون'}))) return;
        await write('/sales/' + id + '/post', {}, pendingKey('post:' + id));
        pendingKeys.delete('post:' + id);
        pendingKeys.delete('cancel:' + id);
        await reloadSale(id, 'تم ترحيل البيع وخصم المخزون، لكن تعذر تحديث العرض. أعد فتح المستند أو اضغط تحديث.');
      }), 'primary'));
    }
    if (can('sales.sale.create')) {
      actions.append(button('إلغاء المسودة', () => run(async () => {
        const reason = await promptDialog('أدخل سبب إلغاء مسودة البيع. سيُحفظ السبب ضمن سجل العملية.',{title:'إلغاء مسودة البيع',confirmLabel:'تأكيد الإلغاء',minLength:3});
        if (!reason?.trim()) return;
        const trimmed = reason.trim();
        await write('/sales/' + id + '/cancel', {reason:trimmed}, pendingKey('cancel:' + id, trimmed));
        pendingKeys.delete('cancel:' + id);
        pendingKeys.delete('post:' + id);
        await reloadSale(id, 'تم إلغاء المسودة، لكن تعذر تحديث العرض. أعد فتح المستند أو اضغط تحديث.');
      })));
    }
  } else if (sale.status === 'posted' && (sale.source_type === 'pos' || sale.source_type === 'order') && sale.invoiceId === null && can('finance.invoice.issue')) {
    note.textContent = sale.source_type === 'order'
      ? 'بيع ناتج عن طلب. صُرف المخزون عند التحويل؛ سجّل التحصيل لإصدار الفاتورة.'
      : 'تم ترحيل البيع. لا تُصدر الفاتورة إلا بعد استلام المبلغ.';
    const options = await api.request('/sales/checkout-options');
    verifyBranch(options.branchId);
    paymentControls(sale, options);
  }
}

// Modal top layers are viewport-sized, which can clip multi-page invoices.
// Print only the issued document in normal flow, never the checkout controls.
window.addEventListener('beforeprint', () => {
  if (!$('#document').open || !$('#document').classList.contains('issued')) return;
  const receipt = node('section', undefined, 'print-receipt');
  for (const selector of ['#doc-title', '#meta', '#snapshot', '#document .total', '#doc-note']) {
    const copy = $(selector).cloneNode(true);
    copy.removeAttribute('id');
    for (const child of copy.querySelectorAll('[id]')) child.removeAttribute('id');
    receipt.append(copy);
  }
  document.body.append(receipt);
});
window.addEventListener('afterprint', () => $('.print-receipt')?.remove());

startWorkspace(async user => {
  permissions = new Set(user.permissions);
  const sell = await history();
  $('#sell').hidden = !sell;
  showView(sell);
  for (const dialog of document.querySelectorAll('.pos dialog')) {
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.querySelector('[data-close]').onclick = () => { if (!busy) dialog.close(); };
  }
  $('#document').onclose = () => { if (!$('.journal').hidden) run(() => history(offset, number)); };
  $('#history').onclick = () => run(async () => { showView(false); await history(); });
  $('#find').onsubmit = event => { event.preventDefault(); run(() => history()); };
  $('#prev').onclick = () => run(() => history(offset - 20, number));
  $('#next').onclick = () => run(() => history(offset + 20, number));
  if (!sell) return;
  $('#sell').onclick = () => run(() => showView(true));
  $('#lookup').onsubmit = event => { event.preventDefault(); run(lookup); };
  $('#more').onclick = () => run(() => findProducts(true));
  $('#draft').onclick = () => run(saveDraft);
  $('#cart-link').onclick = () => { $('.counter').classList.add('show-cart'); window.scrollTo(0,0); };
  $('#back').onclick = () => $('.counter').classList.remove('show-cart');
  renderBasket();
  await run(() => findProducts());
}, {shell:'admin'});
