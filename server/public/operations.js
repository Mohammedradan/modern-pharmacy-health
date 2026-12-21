import { api, currencyName, promptDialog, startWorkspace } from './platform-shell.js';

const $ = selector => document.querySelector(selector);
const state = { orders: [], selectedId: null, detail: null, busy: false, couriers: [], canReview: false, canDispatch: false, pendingKeys: new Map() };
const labels = {
  submitted: 'جديد', under_review: 'قيد المراجعة', accepted: 'مقبول',
  preparing: 'قيد التجهيز', ready: 'جاهز', dispatched: 'خرج للتوصيل',
  delivered: 'تم التسليم', rejected: 'مرفوض', cancelled: 'ملغي',
  delivery_failed: 'تعذر التسليم', needs_revalidation: 'يتطلب إعادة تحقق',
  pending: 'بانتظار التجهيز'
};
const date = value => value ? new Intl.DateTimeFormat('ar-YE-u-nu-latn',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)) : '—';
function message(text, error=false) {
  const box=$('#message'); box.textContent=text; box.className='message visible'+(error?' error':'');
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function key() { return crypto.randomUUID(); }
function pendingKey(path, signature='') {
  const current=state.pendingKeys.get(path);
  if(current&&current.signature===signature) return current.key;
  const generated=key();
  state.pendingKeys.set(path,{signature,key:generated});
  return generated;
}
function renderOrders() {
  const root=$('#orders');
  if(!state.orders.length){root.innerHTML='<p class="empty-state">لا توجد طلبات بهذه الحالة.</p>';return;}
  root.innerHTML=state.orders.map(order=>`
    <button type="button" class="order-row" data-id="${escapeHtml(order.id)}" aria-pressed="${order.id===state.selectedId}">
      <strong>طلب #<bdi>${escapeHtml(order.orderNumber || '—')}</bdi></strong>
      <div class="order-meta"><span>${escapeHtml(order.contactName || 'عميل')}</span><span class="status-chip">${labels[order.status] || escapeHtml(order.status)}</span></div>
      <div class="order-meta"><span>${order.deliveryMethod==='delivery'?'توصيل':'استلام'}</span><span>${date(order.submittedAt)}</span></div>
    </button>`).join('');
  root.querySelectorAll('[data-id]').forEach(button=>button.addEventListener('click',()=>loadDetail(button.dataset.id)));
}
function actionButton(label, action, danger=false) {
  return `<button type="button" data-action="${action}" class="${danger?'danger':'primary'}">${label}</button>`;
}
function renderDetail() {
  const root=$('#detail'), order=state.detail;
  if(!order){root.className='empty-state';root.textContent='اختر طلباً من القائمة لعرض تفاصيله.';return;}
  root.className='';
  const lines=(order.lines||[]).map(line=>`<tr><td>${escapeHtml(line.name)}</td><td>${escapeHtml(line.sku)}</td><td>${escapeHtml(line.enteredQuantityNumerator)}/${escapeHtml(line.enteredQuantityDenominator)}</td><td>${escapeHtml(currencyName(line.currencyCode))}</td></tr>`).join('');
  const f=order.fulfillment;
  let actions='';
  if(state.canReview && order.status==='submitted') actions=actionButton('بدء المراجعة','review');
  if(state.canReview && order.status==='under_review') actions=actionButton('قبول وحجز المخزون','accept')+actionButton('رفض الطلب','reject',true);
  if(state.canDispatch && order.status==='accepted' && f?.status==='pending') actions=actionButton('بدء التجهيز','prepare');
  if(state.canDispatch && order.status==='preparing' && f?.status==='preparing') actions=actionButton('تأكيد الجاهزية','ready');
  if(state.canDispatch && order.status==='ready' && f?.deliveryMethod==='pickup') actions=actionButton('تأكيد استلام العميل','collect');
  let deliveryControls='';
  if(state.canDispatch && order.status==='ready'&&f?.deliveryMethod==='delivery') {
    if(f.courierUserId) {
      deliveryControls=`<p class="notice">المندوب المسند: <strong>${escapeHtml(f.courierName || 'مندوب التوصيل')}</strong></p>${actionButton('إطلاق التوصيل','dispatch')}`;
    } else if(state.couriers.length) {
      deliveryControls=`<div class="courier-assignment"><label for="courier-select">مندوب التوصيل</label><select id="courier-select"><option value="">اختر المندوب</option>${state.couriers.map(c=>`<option value="${escapeHtml(c.id)}">${escapeHtml(c.displayName || c.phone || 'مندوب')}</option>`).join('')}</select>${actionButton('إسناد المندوب','assign-courier')}</div>`;
    } else {
      deliveryControls='<p class="notice">لا توجد قائمة مناديب متاحة لحسابك، أو لا تملك صلاحية الإسناد.</p>';
    }
  }
  root.innerHTML=`
    <div class="detail-grid">
      <div class="detail-cell"><small>رقم الطلب</small><strong><bdi>${escapeHtml(order.orderNumber || '—')}</bdi></strong></div>
      <div class="detail-cell"><small>الحالة</small><strong>${labels[order.status] || escapeHtml(order.status)}</strong></div>
      <div class="detail-cell"><small>اسم العميل</small><strong>${escapeHtml(order.contact_name)}</strong></div>
      <div class="detail-cell"><small>الهاتف</small><strong><bdi>${escapeHtml(order.contact_phone)}</bdi></strong></div>
      <div class="detail-cell"><small>طريقة الاستلام</small><strong>${order.delivery_method==='delivery'?'توصيل':'استلام من الفرع'}</strong></div>
      <div class="detail-cell"><small>تاريخ الإرسال</small><strong>${date(order.submittedAt)}</strong></div>
    </div>
    <h3>الأصناف</h3>
    <div class="table-wrap"><table class="line-table"><thead><tr><th>الصنف</th><th>الرمز</th><th>الكمية</th><th>العملة</th></tr></thead><tbody>${lines || '<tr><td colspan="4">لا توجد أصناف</td></tr>'}</tbody></table></div>
    ${deliveryControls}
    <div class="action-row">${actions}</div>
    <p class="muted">كل تغيير حالة يمر عبر صلاحيات الخادم والتحقق من المخزون. عرض هذه الأزرار لا يمنح أي صلاحية إضافية.</p>`;
  root.querySelector('#courier-select')?.addEventListener('change',()=>f?.id&&state.pendingKeys.delete('/fulfillments/'+encodeURIComponent(f.id)+'/assign-courier'));
  root.querySelectorAll('[data-action]').forEach(button=>button.addEventListener('click',()=>perform(button.dataset.action,button)));
}
async function loadOrders(keepSelection=true) {
  const status=$('#status-filter').value;
  const query=status?'?status='+encodeURIComponent(status):'';
  const data=await api.request('/orders'+query);
  state.orders=data.orders||[];
  if(!keepSelection || !state.orders.some(o=>o.id===state.selectedId)){state.selectedId=null;state.detail=null;}
  renderOrders();renderDetail();
}
async function loadDetail(id, rethrow=false) {
  state.selectedId=id;
  try {
    const data=await api.request('/orders/'+encodeURIComponent(id));
    state.detail=data.order;
    state.couriers=[];
    if(state.canDispatch && state.detail?.status==='ready'&&state.detail?.fulfillment?.deliveryMethod==='delivery'&&!state.detail.fulfillment.courierUserId) {
      try { const roster=await api.request('/couriers'); state.couriers=roster.couriers||[]; } catch { state.couriers=[]; }
    }
    renderOrders();renderDetail();
  } catch(error) { if(rethrow) throw error; message(error.message,true); }
}
async function perform(action,button) {
  if(state.busy || !state.detail) return;
  const order=state.detail, fulfillment=order.fulfillment;
  let path, body={};
  if(action==='review'||action==='accept'||action==='reject') {
    path='/orders/'+encodeURIComponent(order.id)+'/'+action;
    if(action==='reject') {
      const reason=await promptDialog('اكتب سبب رفض الطلب. سيتم حفظ السبب مع سجل الطلب.',{title:'رفض الطلب',confirmLabel:'تأكيد الرفض',minLength:3});
      if(!reason || reason.trim().length<3) return;
      body.reason=reason.trim();
    }
  } else {
    if(!fulfillment?.id){message('لا يوجد سجل تنفيذ مرتبط بالطلب.',true);return;}
    path='/fulfillments/'+encodeURIComponent(fulfillment.id)+'/'+action;
    if(action==='assign-courier') {
      const courierUserId=$('#courier-select')?.value;
      if(!courierUserId){message('اختر مندوب التوصيل أولاً.',true);return;}
      body.courierUserId=courierUserId;
    }
  }
  let succeeded=false;
  state.busy=true;button.disabled=true;
  try {
    await api.request(path,{method:'POST',body,idempotencyKey:pendingKey(path,JSON.stringify(body))});
    succeeded=true;
    state.pendingKeys.delete(path);
    $('#detail').querySelectorAll('[data-action]').forEach(b=>{b.disabled=true;});
    message('تم تنفيذ الإجراء بنجاح.');
    try {
      await loadOrders(true);
      if(state.selectedId) await loadDetail(state.selectedId,true);
    } catch {
      $('#detail').querySelectorAll('[data-action]').forEach(b=>{b.disabled=true;});
      message('تم تنفيذ الإجراء بنجاح، لكن تعذر تحديث القائمة أو التفاصيل. استخدم زر التحديث لمراجعة الحالة.',true);
    }
  } catch(error) {
    message(error.message || 'تعذر تنفيذ الإجراء.',true);
  } finally {state.busy=false;if(!succeeded&&button.isConnected)button.disabled=false;}
}
$('#refresh').addEventListener('click',()=>loadOrders().catch(e=>message(e.message,true)));
const requestedStatus=new URLSearchParams(location.search).get('status');
if(requestedStatus&&[...$('#status-filter').options].some(option=>option.value===requestedStatus))$('#status-filter').value=requestedStatus;
$('#status-filter').addEventListener('change',()=>loadOrders(false).catch(e=>message(e.message,true)));

startWorkspace(user => {
  state.canReview = user.permissions.includes('orders.review');
  state.canDispatch = user.permissions.includes('fulfillment.dispatch');
  return loadOrders(false);
}, { shell: 'admin' });
