import { createPlatformApi } from './platform-api.js';
import { api as shellApi, mountNavigation, openPasswordDialog, redirectAfterLogout } from './platform-shell.js';
import { pagesFor, preparePage, sessionUser } from './platform-session.js';
import { loadOffersSection } from './offers-section.js';
import { whatsAppHref } from './customer-contact.js';
const api=createPlatformApi();
const CART_KEY='modern-pharmacy.guest-cart.v1';
const ADDRESS_KEY='modern-pharmacy.delivery-address.v1';
const CHECKOUT_KEY='modern-pharmacy.checkout-key.v1';

const $ = selector => document.querySelector(selector);
const state = {
  branches: [], branchId: '', products: [],
  addresses: [], cart: new Map(), quote: null, checkoutKey: null, checkoutSignature: null,
  quoteVersion: 0, searchTimer: null, user: null, customer: null, localAddress: {region:'',neighborhood:'',address:''},
  settings: null
};
function newCheckoutKey(){return globalThis.crypto?.randomUUID?.()||('web-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2));}
function clearCheckoutKey(){state.checkoutKey=null;state.checkoutSignature=null;try{sessionStorage.removeItem(CHECKOUT_KEY);}catch{}}
function checkoutSignature(body){return JSON.stringify({userId:state.user?.id||'',branchId:body.branchId,deliveryMethod:body.deliveryMethod,deliveryAddress:body.deliveryAddress,deliveryNotes:body.deliveryNotes,lines:body.lines});}
function resolveCheckoutKey(body){
  const signature=checkoutSignature(body);
  if(state.checkoutKey&&state.checkoutSignature===signature)return state.checkoutKey;
  try{
    const saved=JSON.parse(sessionStorage.getItem(CHECKOUT_KEY)||'null');
    if(saved&&typeof saved.key==='string'&&saved.key.length>=8&&saved.key.length<=128&&saved.signature===signature){
      state.checkoutKey=saved.key;state.checkoutSignature=signature;return saved.key;
    }
  }catch{}
  const generated=newCheckoutKey();
  state.checkoutKey=generated;state.checkoutSignature=signature;
  try{sessionStorage.setItem(CHECKOUT_KEY,JSON.stringify({key:generated,signature}));}catch{}
  return generated;
}
function persistCart(){try{localStorage.setItem(CART_KEY,JSON.stringify({branchId:state.branchId,lines:[...state.cart.values()]}));}catch{}}
function restoreCart(){try{const saved=JSON.parse(localStorage.getItem(CART_KEY)||'null');if(!saved||!Array.isArray(saved.lines))return;if(typeof saved.branchId==='string')state.branchId=saved.branchId;for(const line of saved.lines.slice(0,50)){if(typeof line?.productId!=='string'||typeof line?.productUnitId!=='string'||typeof line?.quantity!=='string'||!/^\d+(?:\.\d{1,6})?$/.test(line.quantity)||Number(line.quantity)<=0)continue;state.cart.set(lineKey(line.productId,line.productUnitId),line);}}catch{state.cart.clear();}}
function persistAddress(){const a={region:$('#delivery-region').value.trim(),neighborhood:$('#delivery-neighborhood').value.trim(),address:$('#delivery-address').value.trim()};state.localAddress=a;if($('#save-delivery-address').checked){try{localStorage.setItem(ADDRESS_KEY,JSON.stringify(a));}catch{}}else{try{localStorage.removeItem(ADDRESS_KEY);}catch{}}}
function restoreAddress(){try{const a=JSON.parse(localStorage.getItem(ADDRESS_KEY)||'null');if(a&&typeof a==='object')state.localAddress={region:String(a.region||''),neighborhood:String(a.neighborhood||''),address:String(a.address||'')};}catch{}$('#delivery-region').value=state.localAddress.region;$('#delivery-neighborhood').value=state.localAddress.neighborhood;$('#delivery-address').value=state.localAddress.address;$('#save-delivery-address').checked=Boolean(state.localAddress.region||state.localAddress.neighborhood||state.localAddress.address);}
function applyStoreBranding(b){$('#store-pharmacy-name').textContent=b?.pharmacyDisplayName||b?.name||'الصيدلية الحديثة';$('#store-pharmacy-phone').textContent=b?.pharmacyPhone||'';const link=$('#store-whatsapp');const url=whatsAppHref(b);if(url){link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.hidden=false;}else{link.removeAttribute('href');link.hidden=true;}$('#demo-banner').hidden=b?.showDemoBanner===false;}

// Store-wide controls published by the admin settings console.
function intakeClosed() {
  const quote = state.quote;
  if (quote && (quote.ordersEnabled === false || quote.maintenanceMode === true)) return true;
  const settings = state.settings;
  return Boolean(settings && (!settings.ordersEnabled || settings.maintenanceMode));
}
function applyPublicSettings() {
  const settings = state.settings;
  const banner = $('#announcement-banner');
  if (settings && settings.announcement) {
    $('#announcement-text').textContent = settings.announcement;
    banner.hidden = false;
  } else banner.hidden = true;
  const paused = $('#orders-paused');
  if (settings && settings.maintenanceMode) {
    paused.textContent = 'المتجر في وضع الصيانة حالياً؛ لا يمكن إرسال طلبات جديدة حتى انتهاء الصيانة.';
    paused.hidden = false;
  } else if (settings && !settings.ordersEnabled) {
    paused.textContent = 'استقبال الطلبات متوقف مؤقتاً. تواصل مع الصيدلية مباشرة لطلبك.';
    paused.hidden = false;
  } else paused.hidden = true;
  renderQuoteSummary();
}

function showMessage(message, isError = false) {
  const box = $('#message');
  box.textContent = message;
  box.className = 'message visible' + (isError ? ' error' : '');
  clearTimeout(showMessage.timer);
  showMessage.timer = setTimeout(() => { box.className = 'message'; }, 5000);
}

function currencyName(code){return ({YER:'ريال يمني',SAR:'ريال سعودي',USD:'دولار أمريكي'})[code]||code||'';}

function formatMinor(value, scale = 2, currency = 'YER') {
  try {
    const amount = BigInt(value);
    const divisor = 10n ** BigInt(scale);
    const whole = amount / divisor;
    const fraction = (amount % divisor).toString().padStart(scale, '0');
    return (scale ? whole.toString() + '.' + fraction : whole.toString()) + ' ' + currencyName(currency);
  } catch {
    return String(value) + ' ' + currencyName(currency);
  }
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) :
    new Intl.DateTimeFormat('ar-YE-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function rationalize(value) {
  const input = String(value).trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(input) || Number(input) <= 0) {
    throw new TypeError('أدخل كمية موجبة وبحد أقصى ست منازل عشرية.');
  }
  const [whole, fraction = ''] = input.split('.');
  let denominator = 10n ** BigInt(fraction.length);
  let numerator = BigInt(whole) * denominator + BigInt(fraction || '0');
  let a = numerator, b = denominator;
  while (b !== 0n) { const remainder = a % b; a = b; b = remainder; }
  const divisor = a || 1n;
  numerator /= divisor;
  denominator /= divisor;
  return { quantityNumerator: numerator.toString(), quantityDenominator: denominator.toString() };
}

function lineKey(productId, productUnitId) {
  return productId + ':' + productUnitId;
}

function invalidateQuote() {
  state.quote = null;
  clearCheckoutKey();
  state.quoteVersion++;
}

function currentBranch() {
  return state.branches.find(branch => branch.id === state.branchId) || null;
}

function updateFulfillmentOptions() {
  const branch = currentBranch();
  const select = $('#delivery-method');
  const pickup = select.querySelector('option[value="pickup"]');
  const delivery = select.querySelector('option[value="delivery"]');
  pickup.disabled = !branch?.allowPickup;
  delivery.disabled = !branch?.allowDelivery;
  if (select.value === 'pickup' && pickup.disabled && !delivery.disabled) select.value = 'delivery';
  if (select.value === 'delivery' && delivery.disabled && !pickup.disabled) select.value = 'pickup';
  $('#delivery-address-row').hidden = select.value !== 'delivery';
}

async function loadBranches() {
  const result = await api.request('/storefront/branches');
  state.branches = result.branches || [];
  const select = $('#branch-select');
  select.replaceChildren();
  for (const branch of state.branches) {
    const option = document.createElement('option');
    option.value = branch.id;
    option.textContent = branch.name + ' — ' + branch.code;
    select.append(option);
  }
  if (!state.branches.length) {
    state.branchId = '';
    $('#products').textContent = 'لا توجد فروع فعّلت متجرها الإلكتروني حالياً.';
    return;
  }
  state.branchId = state.branches.some(b=>b.id===state.branchId)?state.branchId:state.branches[0].id;
  select.value = state.branchId;
  applyStoreBranding(state.branches.find(b=>b.id===state.branchId));
  updateFulfillmentOptions();
  await loadCatalog();
}

async function loadCatalog(search = '') {
  if (!state.branchId) return;
  const query = search.trim() ? '?search=' + encodeURIComponent(search.trim()) + '&limit=100' : '?limit=100';
  const result = await api.request('/storefront/branches/' + encodeURIComponent(state.branchId) + '/products' + query);
  state.products = result.products || [];
  const categories = [...new Set(state.products.map(product => product.categoryName).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ar'));
  const select = $('#category-filter'), value = select.value; select.replaceChildren(new Option('كل التصنيفات',''));
  for (const category of categories) select.add(new Option(category, category)); select.value = categories.includes(value) ? value : '';
  renderProducts();
}

function renderProducts() {
  const container = $('#products');
  container.replaceChildren();
  const visible = state.products.filter(product => !$('#category-filter').value || product.categoryName === $('#category-filter').value);
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا توجد منتجات منشورة تطابق البحث في هذا الفرع.';
    container.append(empty);
    return;
  }
  for (const product of visible) {
    const card = document.createElement('article');
    card.className = 'product-card';
    const image = document.createElement('img'); image.className = 'product-image';
    const sku = Number(String(product.sku || '').match(/(\d+)$/)?.[1] || 1);
    image.src = '/product-' + (sku <= 4 ? sku : sku === 3 ? 3 : sku === 18 ? 6 : sku % 4 + 1) + '.jpg';
    image.alt = ''; image.loading = 'lazy'; card.append(image);
    const title = document.createElement('h3'); title.textContent = product.name; card.append(title);
    if (product.genericName) { const english = document.createElement('p'); english.className = 'product-english'; english.lang = 'en'; english.dir = 'ltr'; english.textContent = product.genericName; card.append(english); }
    if (product.requiresPrescription) { const badge = document.createElement('span'); badge.className = 'rx-badge'; badge.textContent = 'يتطلب وصفة طبية'; card.append(badge); }
    if (product.categoryName) {
      const category = document.createElement('small');
      category.className = 'muted';
      category.textContent = product.categoryName;
      card.append(category);
    }
    const unitSelect = document.createElement('select');
    for (const unit of product.units) {
      const option = document.createElement('option');
      option.value = unit.productUnitId;
      option.textContent = unit.name + (unit.symbol ? ' (' + unit.symbol + ')' : '') +
        ' — ' + formatMinor(unit.price.amountMinor, currentBranch()?.minorUnitScale ?? 2, unit.price.currencyCode);
      option.disabled = !unit.isAvailable;
      unitSelect.append(option);
    }
    const firstAvailable = product.units.find(unit => unit.isAvailable);
    if (firstAvailable) unitSelect.value = firstAvailable.productUnitId;
    unitSelect.setAttribute('aria-label', 'الوحدة · ' + product.name);
    const price = document.createElement('strong');
    price.className = 'unit-price';
    function updatePrice() {
      const unit = product.units.find(item => item.productUnitId === unitSelect.value);
      price.textContent = unit ? formatMinor(unit.price.amountMinor,
        currentBranch()?.minorUnitScale ?? 2, unit.price.currencyCode) : '';
    }
    unitSelect.addEventListener('change', updatePrice);
    updatePrice();
    card.append(unitSelect, price);
    const availability = document.createElement('p');
    availability.className = 'availability';
    availability.textContent = product.units.some(unit => unit.isAvailable) ? 'متوفر حالياً' : 'غير متوفر حالياً';
    card.append(availability);
    if(product.requiresPrescription){
      const prescriptionNotice=document.createElement('p');
      prescriptionNotice.className='notice';
      prescriptionNotice.textContent='يتطلب هذا الصنف وصفة طبية معتمدة من الصيدلي قبل قبول الطلب. بعد الإرسال، ارفع الوصفة واربطها برقم الطلب من صفحة «وصفاتي الطبية».';
      card.append(prescriptionNotice);
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'primary';
    add.textContent = 'إضافة إلى السلة';
    add.disabled = !product.units.some(unit => unit.isAvailable);
    add.addEventListener('click', () => {
      const unit = product.units.find(item => item.productUnitId === unitSelect.value);
      if (!unit || !unit.isAvailable) return;
      const key = lineKey(product.id, unit.productUnitId);
      const existing = state.cart.get(key);
      state.cart.set(key, {
        productId: product.id, productUnitId: unit.productUnitId,
        productName: product.name, unitName: unit.name,
        precisionPolicy: unit.precisionPolicy,
        quantity: existing ? String(Number(existing.quantity) + 1) : '1'
      });
      invalidateQuote();
      persistCart();
      renderCart();
      refreshQuote();
    });
    card.append(add);
    container.append(card);
  }
}

function quoteLineMap() {
  return new Map((state.quote?.lines || []).map(line => [
    lineKey(line.productId, line.productUnitId), line
  ]));
}

function renderCart() {
  $('#cart-count').textContent = state.cart.size || '';
  const dockCart = document.querySelector('.care-dock [href$="#shop-cart"]');
  if (dockCart) dockCart.dataset.count = state.cart.size || '';
  const container = $('#cart-lines');
  container.replaceChildren();
  if (!state.cart.size) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'السلة فارغة.';
    container.append(empty);
  }
  const quoteLines = quoteLineMap();
  for (const [key, line] of state.cart) {
    const row = document.createElement('div');
    row.className = 'cart-line';
    const description = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = line.productName;
    const unit = document.createElement('div');
    unit.className = 'muted';
    unit.textContent = line.unitName;
    description.append(name, unit);
    const quantity = document.createElement('div');
    quantity.className = 'quantity';
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0.000001';
    input.step = line.precisionPolicy === 'integer' ? '1' : 'any';
    input.value = line.quantity;
    input.setAttribute('aria-label', 'الكمية: ' + line.productName);
    input.className = 'quantity-input';
    input.addEventListener('change', () => {
      const value = input.value.trim();
      if (!value || Number(value) <= 0) state.cart.delete(key);
      else state.cart.set(key, { ...line, quantity: value });
      persistCart();
      invalidateQuote();
      renderCart();
      refreshQuote();
    });
    quantity.append(input);
    const quoteLine = quoteLines.get(key);
    const amount = document.createElement('span');
    amount.className = 'muted';
    amount.textContent = quoteLine
      ? formatMinor(quoteLine.lineTotalMinor, state.quote.minorUnitScale, state.quote.currencyCode)
      : '—';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = 'حذف';
    remove.addEventListener('click', () => {
      state.cart.delete(key);
      persistCart();
      invalidateQuote();
      renderCart();
      refreshQuote();
    });
    row.append(description, quantity, amount, remove);
    container.append(row);
  }
  renderQuoteSummary();
}

function renderQuoteSummary() {
  const box = $('#quote-summary');
  box.replaceChildren();
  const quote = state.quote;
  if (!state.cart.size) {
    box.textContent = 'أضف منتجاً للحصول على السعر والتوفر من الخادم.';
  } else if (!state.user) {
    box.textContent = 'سلتك محفوظة على هذا الجهاز. سجّل الدخول أو أنشئ حساباً للتحقق من السعر وإرسال الطلب.';
  } else if (!quote) {
    box.textContent = 'جارٍ التحقق من الأسعار والتوفر من الخادم…';
  } else {
    for (const line of quote.lines) {
      const row = document.createElement('div');
      row.className = 'quote-line';
      const label = document.createElement('span');
      label.textContent = line.productName + (line.available ? '' : ' — غير متوفر بالكمية المطلوبة');
      const value = document.createElement('strong');
      value.textContent = formatMinor(line.lineTotalMinor, quote.minorUnitScale, quote.currencyCode);
      row.append(label, value);
      box.append(row);
    }
    const total = document.createElement('div');
    total.className = 'quote-total';
    total.textContent = 'الإجمالي التقديري: ' +
      formatMinor(quote.totalMinor, quote.minorUnitScale, quote.currencyCode);
    box.append(total);
    // Checkout controls configured in the admin settings console.
    const isDelivery = $('#delivery-method').value === 'delivery';
    const feeMinor = Number(quote.deliveryFeeMinor || 0);
    if (isDelivery && feeMinor > 0) {
      const feeRow = document.createElement('div');
      feeRow.className = 'quote-line';
      const feeLabel = document.createElement('span');
      feeLabel.textContent = 'رسوم التوصيل (تُضاف لقيمة الطلب)';
      const feeValue = document.createElement('strong');
      feeValue.textContent = formatMinor(feeMinor, quote.minorUnitScale, quote.currencyCode);
      feeRow.append(feeLabel, feeValue);
      box.append(feeRow);
    }
    const taxMinor = Number(quote.taxMinor || 0);
    if (taxMinor > 0) {
      const taxRow = document.createElement('div');
      taxRow.className = 'quote-line';
      const taxLabel = document.createElement('span');
      taxLabel.textContent = `الضريبة (${(Number(quote.taxRateBp || 0) / 100).toLocaleString('ar-YE-u-nu-latn')}%)`;
      const taxValue = document.createElement('strong');
      taxValue.textContent = formatMinor(taxMinor, quote.minorUnitScale, quote.currencyCode);
      taxRow.append(taxLabel, taxValue);
      box.append(taxRow);
    }
    const minimumMinor = Number(quote.minimumOrderMinor || 0);
    if (minimumMinor > 0) {
      const minimum = document.createElement('p');
      minimum.className = Number(quote.totalMinor) < minimumMinor ? 'notice' : 'muted';
      minimum.textContent = 'الحد الأدنى للطلب: ' +
        formatMinor(minimumMinor, quote.minorUnitScale, quote.currencyCode) +
        (Number(quote.totalMinor) < minimumMinor ? ' — أضف منتجات للوصول إليه.' : '');
      box.append(minimum);
    }
    if (!quote.allAvailable) {
      const unavailable = document.createElement('p');
      unavailable.className = 'muted';
      unavailable.textContent = 'بعض الكميات غير متوفرة حالياً. عدّل السلة قبل الإرسال.';
      box.append(unavailable);
    }
  }
  const deliveryValid = $('#delivery-method').value !== 'delivery' || ($('#delivery-region').value.trim() && $('#delivery-neighborhood').value.trim() && $('#delivery-address').value.trim());
  $('#submit-order').disabled = !state.cart.size || (Boolean(state.user) && (!quote || !quote.allAvailable)) || !deliveryValid || intakeClosed();
}

async function refreshQuote() {
  const version = ++state.quoteVersion;
  if (!state.cart.size || !state.branchId || !state.user) {
    state.quote = null;
    renderCart();
    return;
  }
  renderQuoteSummary();
  try {
    const lines = [...state.cart.values()].map(line => ({
      productId: line.productId, productUnitId: line.productUnitId,
      ...rationalize(line.quantity)
    }));
    const result = await api.request('/storefront/quote', {
      method: 'POST', body: { branchId: state.branchId, lines }
    });
    if (version !== state.quoteVersion) return;
    state.quote = result.quote;
    renderCart();
  } catch (error) {
    if (version !== state.quoteVersion) return;
    state.quote = null;
    renderQuoteSummary();
    showMessage(error.message || 'تعذر تحديث عرض السعر.', true);
  }
}

function renderAddresses() {
  const list = $('#saved-addresses');
  const select = $('#saved-address');
  list.replaceChildren();
  select.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'اختر عنواناً محفوظاً (اختياري)';
  select.append(placeholder);
  if (!state.addresses.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا توجد عناوين محفوظة بعد؛ يمكنك كتابة عنوان التوصيل عند الطلب.';
    list.append(empty);
    return;
  }
  for (const address of state.addresses) {
    const option = document.createElement('option');
    option.value = address.id;
    option.textContent = (address.label || address.contactName) + ' — ' + address.addressText;
    select.append(option);
    const item = document.createElement('div');
    item.className = 'history-item';
    const strong = document.createElement('strong');
    strong.textContent = address.label || address.contactName;
    const detail = document.createElement('p');
    detail.textContent = address.addressText + (address.city ? '، ' + address.city : '');
    item.append(strong, detail);
    list.append(item);
  }
}

async function loadAddresses() {
  const result = await api.request('/customer/addresses');
  state.addresses = result.addresses || [];
  renderAddresses();
}

const statusLabels = {
  submitted: 'مرسل للصيدلية', under_review: 'قيد المراجعة', accepted: 'مقبول',
  preparing: 'قيد التجهيز', ready: 'جاهز للاستلام', dispatched: 'خرج للتوصيل',
  delivered: 'تم التسليم', rejected: 'مرفوض', cancelled: 'ملغي',
  delivery_failed: 'تعذر التوصيل', needs_revalidation: 'يحتاج إعادة تحقق'
};

async function showOrderDetails(orderId, target) {
  try {
    const result = await api.request('/customer/orders/' + encodeURIComponent(orderId));
    const order = result.order;
    const details = document.createElement('div');
    for (const line of order.lines) {
      const item = document.createElement('p');
      item.textContent = line.name + ' — ' + line.quantityNumerator +
        (line.quantityDenominator === '1' ? '' : '/' + line.quantityDenominator);
      details.append(item);
    }
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'حالة الطلب: ' + (statusLabels[order.status] || 'قيد المتابعة') +
      (order.status === 'accepted' ? '. تم قبول الطلب وحجز المخزون.' : '.');
    details.append(note);
    const baseStages = order.deliveryMethod === 'pickup'
      ? [['under_review','موافقة الإدارة'],['accepted','قُبل الطلب'],['preparing','تجهيز الطلب'],['ready','جاهز للاستلام'],['delivered','تم الاستلام من الفرع']]
      : [['under_review','موافقة الإدارة'],['accepted','قُبل الطلب'],['preparing','تجهيز الطلب'],['ready','جاهز للتوصيل'],['dispatched','خرج للتسليم'],['delivered','تم التسليم']];
    const needsApproval = order.approvalRequired !== false;
    const stages = needsApproval
      ? baseStages
      : order.status === 'under_review'
        ? baseStages.map(([k, label]) => k === 'under_review' ? [k, 'اعتماد الصيدلي'] : [k, label])
        : baseStages.filter(([k]) => k !== 'under_review');
    const current=stages.findIndex(([key])=>key===(order.status==='submitted'?stages[0][0]:order.status)),timeline=document.createElement('ol');timeline.className='order-timeline';
    for(let index=0;index<stages.length;index++){const step=document.createElement('li');step.append(document.createTextNode(stages[index][1]));if(index<current){step.classList.add('complete');const mark=document.createElementNS('http://www.w3.org/2000/svg','svg');mark.setAttribute('class','icon timeline-check');mark.setAttribute('aria-hidden','true');const use=document.createElementNS('http://www.w3.org/2000/svg','use');use.setAttribute('href','/icons.svg#check');mark.append(use);step.append(mark);}if(index===current)step.classList.add('current');timeline.append(step);}
    if(current<0){const step=document.createElement('li');step.className='current';step.textContent=statusLabels[order.status]||'تحديث حالة الطلب';timeline.append(step);}
    details.append(timeline);
    target.replaceChildren(details);
  } catch (error) {
    showMessage(error.message || 'تعذر عرض تفاصيل الطلب.', true);
  }
}

async function loadOrders() {
  const result = await api.request('/customer/orders');
  const list = $('#order-history');
  list.replaceChildren();
  const orders = result.orders || [];
  if (!orders.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا توجد طلبات سابقة.';
    list.append(empty);
    return;
  }
  for (const order of orders) {
    const details = document.createElement('details');
    details.className = 'history-item';
    const summary = document.createElement('summary');
    summary.textContent = order.orderNumber + ' — ' +
      (statusLabels[order.status] || order.status);
    const meta = document.createElement('p');
    meta.className = 'muted';
    meta.textContent = order.branchName + ' • ' + formatDate(order.submittedAt);
    const content = document.createElement('div');
    details.append(summary, meta, content);
    details.addEventListener('toggle', () => {
      if (details.open && !content.dataset.loaded) {
        content.dataset.loaded = 'true';
        showOrderDetails(order.id, content);
      }
    });
    list.append(details);
  }
}

const TREATMENT_TYPE_LABELS={prescription_image:'صورة وصفة',medicine_name:'اسم دواء',symptom_consultation:'استشارة أعراض'};
const TREATMENT_STATUS_LABELS={submitted:'تم الإرسال',under_review:'قيد مراجعة الصيدلي',needs_info:'يحتاج توضيحاً',quoted:'التسعيرة جاهزة لموافقتك',approved:'تم الاعتماد',converted_to_order:'تم التحويل لطلب',rejected:'مرفوض',cancelled:'ملغى'};

function treatmentRow(request){
  const link=document.createElement('a');
  link.className='ticket-row';
  link.href='/treatment-request.html';
  const title=document.createElement('strong');
  title.textContent=(TREATMENT_TYPE_LABELS[request.requestType]||'طلب علاج')+' · '+(TREATMENT_STATUS_LABELS[request.status]||request.status);
  const meta=document.createElement('small');
  meta.textContent=formatDate(request.createdAt)+(request.unreadCount>0?' · '+request.unreadCount+' رسالة جديدة':'');
  link.append(title,meta);
  if(request.unreadCount>0){
    const badge=document.createElement('span');
    badge.className='tr-badge unread';
    badge.textContent=String(request.unreadCount);
    link.append(badge);
  }
  return link;
}

async function loadTreatmentRequests(){
  const panel=$('#treatment-requests-panel'),list=$('#treatment-requests-list');
  panel.hidden=false;
  try{
    const result=await api.request('/customer/treatment-requests?limit=5');
    const requests=result.requests||[];
    list.replaceChildren();
    if(!requests.length){
      const empty=document.createElement('p');
      empty.className='muted';
      empty.textContent='لا توجد طلبات علاج بعد. ابدأ بطلب جديد من زر «طلب علاج واستشارة».';
      list.append(empty);
      return;
    }
    for(const request of requests)list.append(treatmentRow(request));
  }catch(error){
    list.replaceChildren();
    const failed=document.createElement('p');
    failed.className='muted';
    failed.textContent=error.message||'تعذر تحميل طلبات العلاج.';
    list.append(failed);
  }
}

async function activateCustomer(user) {
  let customer;
  try {
    ({ customer } = await api.request('/customer/me'));
  } catch (error) {
    if (error.status === 403 || error.status === 404) {
      throw new Error('هذا الحساب غير مربوط بملف عميل. يرجى مراجعة الصيدلية لتفعيل الربط.');
    }
    throw error;
  }
  state.user=user;state.customer=customer;
  $('#customer-identity').hidden=false;$('#customer-orders-panel').hidden=false;$('#customer-addresses-panel').hidden=false;
  $('#customer-account-panel').hidden=false;
  $('#customer-name').textContent = customer.displayName || user.display_name;
  $('#customer-phone').textContent = customer.phone || '';
  $('#account-display-name').textContent = customer.displayName || user.display_name || '—';
  $('#account-phone').textContent = customer.phone || user.phone || '—';
  const email = customer.email || user.email || '';
  $('#account-email').textContent = email || '—';
  $('#account-email-row').hidden = !email;
  await loadBranches();
  await Promise.all([loadOrders(), loadAddresses(), loadTreatmentRequests()]);
}

$('#branch-select').addEventListener('change', async event => {
  state.branchId = event.target.value;
  applyStoreBranding(currentBranch());
  persistCart();
  invalidateQuote();
  updateFulfillmentOptions();
  renderCart();
  await loadCatalog($('#product-search').value);
  if(state.user&&state.cart.size)await refreshQuote();
});

$('#category-filter').addEventListener('change', renderProducts);
$('#product-search').addEventListener('input', () => {
  if ($('#view-shop').classList.contains('is-inactive') || location.hash === '#shop-cart') location.hash = 'view-shop';
  $('#view-shop').classList.toggle('searching', Boolean($('#product-search').value.trim()));
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => {
    loadCatalog($('#product-search').value).catch(error => showMessage(error.message, true));
  }, 250);
});

$('#delivery-method').addEventListener('change', () => {
  clearCheckoutKey();
  updateFulfillmentOptions();
  renderQuoteSummary();
});
for(const field of ['#delivery-region','#delivery-neighborhood','#delivery-address']){
  const onAddressEdit=()=>{clearCheckoutKey();persistAddress();renderQuoteSummary();};
  $(field).addEventListener('input',onAddressEdit);
  $(field).addEventListener('change',onAddressEdit);
}
$('#save-delivery-address').addEventListener('change',persistAddress);
$('#delivery-notes').addEventListener('input', clearCheckoutKey);
$('#delivery-notes').addEventListener('change', clearCheckoutKey);
$('#saved-address').addEventListener('change', event => {
  const address = state.addresses.find(item => item.id === event.target.value);
  if(address){$('#delivery-address').value=address.addressText;$('#delivery-region').value=address.city||'';$('#delivery-neighborhood').value='';persistAddress();}
  clearCheckoutKey();
  renderQuoteSummary();
});

$('#submit-order').addEventListener('click', async () => {
  if(!state.user){window.location.assign('/login.html?returnTo='+encodeURIComponent('/storefront.html#shop-cart'));return;}
  if (!state.quote?.allAvailable || !state.cart.size) return;
  const deliveryMethod = $('#delivery-method').value;
  const deliveryAddress = deliveryMethod === 'delivery' ? [$('#delivery-region').value.trim(),$('#delivery-neighborhood').value.trim(),$('#delivery-address').value.trim()].join('، ') : null;
  if (deliveryMethod === 'delivery' && !deliveryAddress) {
    showMessage('أدخل عنوان التوصيل أولاً.', true);
    return;
  }
  const button = $('#submit-order');
  button.disabled = true;
  const lines = [...state.cart.values()].map(line => ({
    productId: line.productId, productUnitId: line.productUnitId,
    ...rationalize(line.quantity)
  }));
  const body = {
    branchId: state.branchId, deliveryMethod, deliveryAddress,
    deliveryNotes: $('#delivery-notes').value.trim() || null, lines
  };
  const idempotencyKey = resolveCheckoutKey(body);
  try {
    const result = await api.request('/storefront/orders', {
      method: 'POST',
      idempotencyKey,
      body
    });
    state.cart.clear();
    persistCart();
    state.quote = null;
    clearCheckoutKey();
    renderCart();
    const orderNumber = result.order.orderNumber;
    showMessage(result.order.status === 'accepted'
      ? 'تم قبول الطلب ' + orderNumber + ' وحجز المخزون بنجاح.'
      : 'تم إرسال الطلب ' + orderNumber + ' للصيدلية. الطلب قيد المراجعة.');
    try {
      await loadOrders();
    } catch {
      showMessage('تم إرسال الطلب ' + orderNumber + ' بنجاح، لكن تعذر تحديث سجل الطلبات. حدّث الصفحة لمراجعة الحالة.', true);
    }
  } catch (error) {
    if (error.code === 'ORDER_CONFLICT' || error.status === 409) {
      clearCheckoutKey();
      invalidateQuote();
      await refreshQuote();
    }
    showMessage(error.message || 'تعذر إرسال الطلب.', true);
  } finally {
    button.disabled = false;
    renderQuoteSummary();
  }
});

function showCustomerNavigation(user) {
  const pages = pagesFor(user);
  mountNavigation(user, pages, pages.find(page => page.path === '/storefront.html'));
  $('#shop-profile').textContent = 'حسابي';
  $('#shop-profile').href = '#view-account';
  $('#shop-profile').hidden = false;
  $('#track-orders').href = '#order-history';
  $('#store-login').hidden = true;
  $('#store-register').hidden = true;
}

function syncCartView() {
  $('#view-shop').classList.toggle('cart-view', location.hash === '#shop-cart');
}
window.addEventListener('hashchange', syncCartView);

$('#customer-change-password').addEventListener('click', () => openPasswordDialog());
$('#customer-logout').addEventListener('click', async event => {
  const button = event.currentTarget;
  const feedback = $('#customer-account-feedback');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  feedback.textContent = '';
  try {
    await shellApi.logout();
    redirectAfterLogout();
  } catch (error) {
    feedback.textContent = error.message || 'تعذر تسجيل الخروج. حاول مجدداً.';
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
});

async function initializeStorefront() {
  preparePage();
  restoreCart();
  restoreAddress();
  syncCartView();
  document.querySelector('main').hidden = false;
  try {
    const pub = await api.request('/storefront/public-settings');
    state.settings = pub.settings || null;
  } catch { state.settings = null; }
  applyPublicSettings();
  let user = null;
  try { user = await sessionUser(api); }
  catch { showMessage('تعذر التحقق من الجلسة؛ يمكنك متابعة تصفح المتجر كزائر.', true); }
  if (user?.roles?.some(role => role !== 'customer')) {
    window.location.replace('/admin.html');
    return;
  }
  if (user?.roles?.includes('customer') && user.permissions?.includes('customer.self.read')) {
    try { await activateCustomer(user); }
    catch (error) {
      state.user = null;
      state.customer = null;
      $('#customer-account-panel').hidden = true;
      showMessage(error.message || 'تعذر تحميل حساب العميل؛ يمكنك متابعة التصفح كزائر.', true);
    }
  }
  if (state.user) showCustomerNavigation(user);
  else {
    for (const id of ['customer-orders-panel', 'customer-addresses-panel', 'customer-account-panel', 'treatment-requests-panel', 'customer-identity']) {
      document.getElementById(id).hidden = true;
    }
    await loadBranches();
  }
  renderCart();
  const target = document.getElementById(location.hash.slice(1));
  if (target?.closest('.view-group')) target.scrollIntoView();
  if (state.user && state.cart.size) await refreshQuote();
  // Offer the pilot only when this deployment includes the optional web build.
  fetch('/app/store', {method:'HEAD'}).then(response => {
    if (!response.ok) return;
    const link = document.createElement('a');
    link.href = '/app/store';
    link.textContent = 'تجربة المتجر الجديد';
    $('.store-header-actions').prepend(link);
  }).catch(() => {});
  loadOffersSection().then(() => {
    const section = $('#offers-section');
    if (section?.hidden) {
      document.querySelector('.care-dock [data-dock-item="offers"]')?.remove();
      if (location.hash === '#offers-section') location.hash = '#view-shop';
    } else if (location.hash === '#offers-section') {
      section?.scrollIntoView();
    }
  }).catch(() => {
    document.querySelector('.care-dock [data-dock-item="offers"]')?.remove();
    if (location.hash === '#offers-section') location.hash = '#view-shop';
  });
}
initializeStorefront().catch(error => showMessage(error.message || 'تعذر تحميل المتجر.', true));
