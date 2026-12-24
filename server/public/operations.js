import { api, currencyName, promptDialog, startWorkspace } from './platform-shell.js';

const $ = selector => document.querySelector(selector);
const state = { orders: [], selectedId: null, detail: null, busy: false, couriers: [], canReview: false, canApprove: false, canReviewRx: false, canDispatch: false, canRoutePartner: false, routing: null, pendingKeys: new Map() };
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
      ${order.responsibility?.queueSummary ? `<div class="order-meta"><span class="order-responsible-line">${escapeHtml(order.responsibility.queueSummary)}</span></div>` : ''}
      ${order.partnerReturnBadge ? `<div class="order-meta"><span class="partner-return-badge">${escapeHtml(order.partnerReturnBadge)}</span></div>` : ''}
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
  const needsApproval = order.approvalRequired ?? (order.approval_required === undefined ? true : order.approval_required === 1);
  const hasRx = Array.isArray(order.lines) && order.lines.some(line => line.requiresPrescription);
  const canDecide = needsApproval ? state.canApprove : (state.canReview && (!hasRx || state.canReviewRx));
  if(canDecide && order.status==='under_review') actions=actionButton('قبول وحجز المخزون','accept')+actionButton('رفض الطلب','reject',true);
  if(state.canDispatch && order.status==='accepted' && f?.status==='pending') actions=actionButton('بدء التجهيز','prepare');
  if(state.canDispatch && order.status==='preparing' && f?.status==='preparing') actions=actionButton('تأكيد الجاهزية','ready');
  if(state.canDispatch && order.status==='ready' && f?.deliveryMethod==='pickup') actions=actionButton('تأكيد استلام العميل','collect');
  if(state.canRoutePartner && ['submitted','under_review','needs_revalidation'].includes(order.status)) actions+=actionButton('تحويل إلى صيدلي شريك','partner-route');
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
  const resp=order.responsibility;
  const respPeople=resp?.next?.people?.length
    ? resp.next.people.map(p=>`${escapeHtml(p.displayName)} (${escapeHtml(p.roleLabel)})`).join('، ')
    : '';
  const decisionNoteLabel=order.status==='rejected'?'سبب الرفض':(order.status==='cancelled'?'سبب الإلغاء':'ملاحظة القبول');
  const responsibilityBlock=resp ? `
    <section class="responsibility-card" aria-label="مسؤولية الطلب والموافقة">
      <div class="responsibility-head">
        <strong>مسؤولية الطلب والموافقة</strong>
        <span class="status-chip">${resp.awaitingApproval ? (resp.next?.requiresApproval ? 'بانتظار الموافقة' : 'بانتظار المتابعة') : (resp.next?.stepCode==='completed' ? 'مكتمل' : (resp.next?.stepCode==='closed' ? 'مغلق' : 'تمت الموافقة والقبول'))}</span>
      </div>
      ${resp.prescriptionApprovedBy ? `<p class="responsibility-line"><span>اعتماد الوصفة:</span> <strong>${escapeHtml(resp.prescriptionApprovedBy.displayName)} (${escapeHtml(resp.prescriptionApprovedBy.roleLabel)})</strong> · ${date(resp.prescriptionApprovedBy.occurredAt)}</p>` : ''}
      ${resp.decisionBy ? `<p class="responsibility-line"><span>${order.status==='rejected'?'تم الرفض بواسطة':(order.status==='cancelled'?'تم الإلغاء بواسطة':'تمت الموافقة والقبول بواسطة')}:</span> <strong>${escapeHtml(resp.decisionBy.displayName)} (${escapeHtml(resp.decisionBy.roleLabel)})</strong> · ${date(resp.decisionBy.occurredAt)}</p>` : ''}
      ${resp.decisionBy?.note ? `<p class="responsibility-note"><strong>${decisionNoteLabel}:</strong> ${escapeHtml(resp.decisionBy.note)}</p>` : ''}
      <div class="responsibility-next">
        <small>${resp.next?.requiresApproval ? 'المسؤول للموافقة / الاعتماد' : 'المسؤول التالي عن الطلب'}</small>
        <strong>${escapeHtml(resp.next?.actionLabel || '—')}</strong>
        ${resp.next?.stepCode!=='completed' && resp.next?.stepCode!=='closed' ? `<p class="responsibility-line"><span>المسؤول في الفرع:</span> <strong>${respPeople || escapeHtml(resp.next?.roleLabel || '—')}</strong></p>` : ''}
      </div>
    </section>` : '';
  const orderNoteBlock=(resp?.noteSummary || resp?.decisionBy?.note || order.delivery_notes) ? `
    <section class="order-note-card" aria-label="ملاحظة الطلب">
      <h3>ملاحظة الطلب</h3>
      ${resp?.noteSummary ? `<p>${escapeHtml(resp.noteSummary)}</p>` : ''}
      ${resp?.decisionBy?.note ? `<p><strong>${decisionNoteLabel}:</strong> ${escapeHtml(resp.decisionBy.note)}</p>` : ''}
      ${order.delivery_notes ? `<p><strong>ملاحظة العميل:</strong> ${escapeHtml(order.delivery_notes)}</p>` : ''}
    </section>` : '';
  root.innerHTML=`
    ${order.partnerReturnBadge ? `<p class="notice partner-return-badge">${escapeHtml(order.partnerReturnBadge)}</p>` : ''}
    <div class="detail-grid">
      <div class="detail-cell"><small>رقم الطلب</small><strong><bdi>${escapeHtml(order.orderNumber || '—')}</bdi></strong></div>
      <div class="detail-cell"><small>الحالة</small><strong>${labels[order.status] || escapeHtml(order.status)}</strong></div>
      <div class="detail-cell"><small>اسم العميل</small><strong>${escapeHtml(order.contact_name)}</strong></div>
      <div class="detail-cell"><small>الهاتف</small><strong><bdi>${escapeHtml(order.contact_phone)}</bdi></strong></div>
      <div class="detail-cell"><small>طريقة الاستلام</small><strong>${order.delivery_method==='delivery'?'توصيل':'استلام من الفرع'}</strong></div>
      <div class="detail-cell"><small>تاريخ الإرسال</small><strong>${date(order.submittedAt)}</strong></div>
    </div>
    ${responsibilityBlock}
    ${orderNoteBlock}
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
  if(action==='partner-route') {
    await openPartnerRouteDialog({ sourceType: 'customer_order', sourceId: order.id,
      summary: `طلب #${order.orderNumber || '—'} · ${order.contactName || 'عميل'}` });
    return;
  }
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
    const res=await api.request(path,{method:'POST',body,idempotencyKey:pendingKey(path,JSON.stringify(body))});
    succeeded=true;
    state.pendingKeys.delete(path);
    $('#detail').querySelectorAll('[data-action]').forEach(b=>{b.disabled=true;});
    const nextResp=res?.result?.responsibility;
    if(action==='accept' && nextResp?.next) {
      const nextNames=nextResp.next.people?.map(p=>p.displayName).join('، ');
      message(nextNames
        ? `تم قبول الطلب بنجاح — المسؤول التالي: ${nextResp.next.actionLabel} (${nextNames})`
        : `تم قبول الطلب بنجاح — المسؤول التالي: ${nextResp.next.actionLabel}`);
    } else {
      message('تم تنفيذ الإجراء بنجاح.');
    }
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

function routingMessage(text, error=false) {
  const node=$('#partner-routing-message');
  if(!node) return;
  node.textContent=text;
  node.className=error?'message visible error':'message visible';
}
async function loadRoutingQueue() {
  if(!state.canRoutePartner) return;
  const data=await api.request('/partner/routing-queue?limit=50');
  state.routing=data;
  const list=$('#partner-routing-list');
  const rows=[
    ...(data.orders||[]).map(row=>({...row,key:'customer_order:'+row.id,label:'طلب عميل '+row.orderNumber})),
    ...(data.treatments||[]).map(row=>({...row,key:'treatment_request:'+row.id,label:'طلب علاج · '+(row.medicineName||'استشارة')}))
  ];
  if(!rows.length){list.innerHTML='<p class="empty-state">لا توجد طلبات قابلة للتحويل حالياً.</p>';return;}
  list.innerHTML=rows.map(row=>`<article class="partner-item" data-route-key="${escapeHtml(row.key)}">
    <div class="partner-item-head"><strong>${escapeHtml(row.label)}</strong><span class="status-chip">${escapeHtml(row.sourceLabel)}</span></div>
    ${row.partnerReturnBadge?`<span class="partner-return-badge">${escapeHtml(row.partnerReturnBadge)}</span>`:''}
    ${row.sourceType==='treatment_request'?`<p class="muted">${row.partnerShareConsent?'المريض وافق على المشاركة الخارجية':'بانتظار موافقة صريحة من المريض'}</p>`:''}
    <div class="partner-actions"><button type="button" class="primary" data-route-source="${escapeHtml(row.sourceType)}" data-route-id="${escapeHtml(row.id)}">تحويل إلى شريك</button></div>
  </article>`).join('');
  list.querySelectorAll('[data-route-id]').forEach(button=>button.addEventListener('click',()=>{
    const treatment=button.dataset.routeSource==='treatment_request';
    const row=rows.find(item=>item.id===button.dataset.routeId&&item.sourceType===button.dataset.routeSource);
    void openPartnerRouteDialog({ sourceType: button.dataset.routeSource, sourceId: button.dataset.routeId,
      summary: row?.label || '', requiresConsent: treatment, consentGranted: treatment && row?.partnerShareConsent === true });
  }));
}
async function openPartnerRouteDialog({ sourceType, sourceId, summary, requiresConsent=false, consentGranted=false }) {
  if(!state.routing) await loadRoutingQueue();
  const partners=state.routing?.partners||[];
  const dialog=$('#partner-route-dialog');
  if(!partners.length){routingMessage('لا توجد صيدليات شريكة معتمدة للتحويل حالياً.',true);return;}
  $('#partner-route-summary').textContent=summary||'';
  $('#partner-route-target').innerHTML=partners.map(p=>`<option value="${escapeHtml(p.profileId)}">${escapeHtml(p.businessName)}${p.areaText?' · '+escapeHtml(p.areaText):''}</option>`).join('');
  $('#partner-route-consent-note').hidden=!requiresConsent;
  $('#partner-route-consent-wrap').hidden=!requiresConsent;
  $('#partner-route-consent').checked=false;
  dialog.dataset.sourceType=sourceType;
  dialog.dataset.sourceId=sourceId;
  dialog.dataset.consentGranted=consentGranted?'1':'0';
  dialog.showModal();
}
$('#partner-route-cancel')?.addEventListener('click',()=>$('#partner-route-dialog').close());
$('#partner-route-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const dialog=$('#partner-route-dialog'), sourceType=dialog.dataset.sourceType;
  const requiresConsent=sourceType==='treatment_request';
  if(requiresConsent && (!dialog.dataset.consentGranted || !$('#partner-route-consent').checked)) {
    routingMessage('يلزم موافقة صريحة من المريض قبل تحويل طلب العلاج إلى شريك خارجي.',true);return;
  }
  const body={ sourceType, sourceId: dialog.dataset.sourceId,
    partnerProfileId: $('#partner-route-target').value };
  if(requiresConsent) body.consentGranted=true;
  try {
    const routePath='/partner/route';
    await api.request(routePath,{method:'POST',body,idempotencyKey:pendingKey(routePath,JSON.stringify(body))});
    state.pendingKeys.delete(routePath);
    dialog.close();
    routingMessage('تم تحويل الطلب إلى الصيدلية الشريكة. مهلة الرد 4 ساعات.');
    await loadRoutingQueue();
    if(state.selectedId) await loadDetail(state.selectedId,true);
    await loadOrders(true);
  } catch(error) { routingMessage(error.message||'تعذر تحويل الطلب.',true); }
});
$('#partner-routing-refresh')?.addEventListener('click',()=>loadRoutingQueue().catch(e=>routingMessage(e.message,true)));

startWorkspace(user => {
  state.canReview = user.permissions.includes('orders.review');
  state.canApprove = user.permissions.includes('orders.approve');
  state.canReviewRx = user.permissions.includes('prescriptions.review');
  state.canDispatch = user.permissions.includes('fulfillment.dispatch');
  state.canRoutePartner = user.permissions.includes('partner_requests.route');
  $('#partner-routing').hidden=!state.canRoutePartner;
  return Promise.all([loadOrders(false),loadRoutingQueue()]);
}, { shell: 'admin' });
