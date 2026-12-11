import { createPlatformApi } from './platform-api.js';

const api = createPlatformApi();
const $ = selector => document.querySelector(selector);
const state = { user: null, orders: [], selectedId: null, detail: null, busy: false };
const labels = {
  submitted: 'جديد', under_review: 'قيد المراجعة', accepted: 'مقبول',
  preparing: 'قيد التجهيز', ready: 'جاهز', dispatched: 'خرج للتوصيل',
  delivered: 'تم التسليم', rejected: 'مرفوض', cancelled: 'ملغي',
  delivery_failed: 'تعذر التسليم', needs_revalidation: 'يتطلب إعادة تحقق',
  pending: 'بانتظار التجهيز'
};
const date = value => value ? new Intl.DateTimeFormat('ar-YE',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)) : '—';
function message(text, error=false) {
  const box=$('#message'); box.textContent=text; box.className='message visible'+(error?' error':'');
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function showLogin(text='') {
  $('#login-panel').hidden=false; $('#workspace').hidden=true;
  if(text) message(text,true);
}
function showWorkspace() {
  $('#login-panel').hidden=true; $('#workspace').hidden=false;
  $('#identity').textContent=state.user?.displayName || state.user?.phone || 'حساب موظف';
}
function key() { return crypto.randomUUID(); }
function renderOrders() {
  const root=$('#orders');
  if(!state.orders.length){root.innerHTML='<p class="empty-state">لا توجد طلبات بهذه الحالة.</p>';return;}
  root.innerHTML=state.orders.map(order=>`
    <button type="button" class="order-row" data-id="${escapeHtml(order.id)}" aria-pressed="${order.id===state.selectedId}">
      <strong>طلب #${escapeHtml(order.order_number || order.id.slice(0,8))}</strong>
      <div class="order-meta"><span>${escapeHtml(order.contact_name || 'عميل')}</span><span class="status-chip">${labels[order.status] || escapeHtml(order.status)}</span></div>
      <div class="order-meta"><span>${order.delivery_method==='delivery'?'توصيل':'استلام'}</span><span>${date(order.submittedAt)}</span></div>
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
  const lines=(order.lines||[]).map(line=>`<tr><td>${escapeHtml(line.name)}</td><td>${escapeHtml(line.sku)}</td><td>${escapeHtml(line.enteredQuantityNumerator)}/${escapeHtml(line.enteredQuantityDenominator)}</td><td>${escapeHtml(line.currencyCode)}</td></tr>`).join('');
  const f=order.fulfillment;
  let actions='';
  if(order.status==='submitted') actions=actionButton('بدء المراجعة','review');
  if(order.status==='under_review') actions=actionButton('قبول وحجز المخزون','accept')+actionButton('رفض الطلب','reject',true);
  if(order.status==='accepted' && f?.status==='pending') actions=actionButton('بدء التجهيز','prepare');
  if(order.status==='preparing' && f?.status==='preparing') actions=actionButton('تأكيد الجاهزية','ready');
  if(order.status==='ready' && f?.deliveryMethod==='pickup') actions=actionButton('تأكيد استلام العميل','collect');
  const deliveryNotice=order.status==='ready'&&f?.deliveryMethod==='delivery'
    ? '<p class="notice">الطلب جاهز للتوصيل. تعيين المندوب وإطلاق التوصيل غير متاحين في هذه الشاشة بعد؛ لا يمكن تجاوز خطوة التعيين.</p>' : '';
  root.innerHTML=`
    <div class="detail-grid">
      <div class="detail-cell"><small>رقم الطلب</small><strong>${escapeHtml(order.order_number || order.id)}</strong></div>
      <div class="detail-cell"><small>الحالة</small><strong>${labels[order.status] || escapeHtml(order.status)}</strong></div>
      <div class="detail-cell"><small>اسم العميل</small><strong>${escapeHtml(order.contact_name)}</strong></div>
      <div class="detail-cell"><small>الهاتف</small><strong>${escapeHtml(order.contact_phone)}</strong></div>
      <div class="detail-cell"><small>طريقة الاستلام</small><strong>${order.delivery_method==='delivery'?'توصيل':'استلام من الفرع'}</strong></div>
      <div class="detail-cell"><small>تاريخ الإرسال</small><strong>${date(order.submittedAt)}</strong></div>
    </div>
    <h3>الأصناف</h3>
    <table class="line-table"><thead><tr><th>الصنف</th><th>الرمز</th><th>الكمية</th><th>العملة</th></tr></thead><tbody>${lines || '<tr><td colspan="4">لا توجد أصناف</td></tr>'}</tbody></table>
    ${deliveryNotice}
    <div class="action-row">${actions}</div>
    <p class="muted">كل تغيير حالة يمر عبر صلاحيات الخادم والتحقق من المخزون. عرض هذه الأزرار لا يمنح أي صلاحية إضافية.</p>`;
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
async function loadDetail(id) {
  state.selectedId=id;
  try {
    const data=await api.request('/orders/'+encodeURIComponent(id));
    state.detail=data.order;
    renderOrders();renderDetail();
  } catch(error) { message(error.message,true); }
}
async function perform(action,button) {
  if(state.busy || !state.detail) return;
  const order=state.detail, fulfillment=order.fulfillment;
  let path, body={};
  if(action==='review'||action==='accept'||action==='reject') {
    path='/orders/'+encodeURIComponent(order.id)+'/'+action;
    if(action==='reject') {
      const reason=window.prompt('سبب رفض الطلب:');
      if(!reason || reason.trim().length<3) return;
      body.reason=reason.trim();
    }
  } else {
    if(!fulfillment?.id){message('لا يوجد سجل تنفيذ مرتبط بالطلب.',true);return;}
    path='/fulfillments/'+encodeURIComponent(fulfillment.id)+'/'+action;
  }
  state.busy=true;button.disabled=true;
  try {
    await api.request(path,{method:'POST',body,idempotencyKey:key()});
    message('تم تنفيذ الإجراء بنجاح.');
    await loadOrders(true);
    if(state.selectedId) await loadDetail(state.selectedId);
  } catch(error) {
    message(error.message || 'تعذر تنفيذ الإجراء.',true);
  } finally {state.busy=false;if(button.isConnected)button.disabled=false;}
}
$('#login-form').addEventListener('submit',async event=>{
  event.preventDefault();const data=new FormData(event.currentTarget);
  const button=event.currentTarget.querySelector('button');button.disabled=true;
  try {
    await api.login(String(data.get('identifier')||'').trim(),String(data.get('password')||''));
    const session=await api.session();
    if(!session?.authenticated||!session.user)throw new Error('تعذر إنشاء جلسة دخول.');
    state.user=session.user;showWorkspace();await loadOrders(false);
  } catch(error){showLogin(error.message||'تعذر تسجيل الدخول.');}
  finally{button.disabled=false;}
});
$('#refresh').addEventListener('click',()=>loadOrders().catch(e=>message(e.message,true)));
$('#status-filter').addEventListener('change',()=>loadOrders(false).catch(e=>message(e.message,true)));
$('#logout').addEventListener('click',async()=>{
  try{await api.logout();state.user=null;state.orders=[];state.detail=null;state.selectedId=null;showLogin('تم تسجيل الخروج.');}
  catch(error){message(error.message,true);}
});
(async()=>{
  try{const session=await api.session();if(session?.authenticated&&session.user){state.user=session.user;showWorkspace();await loadOrders(false);}}
  catch(error){showLogin();}
})();
