import { api, confirmDialog, promptDialog, startWorkspace } from './platform-shell.js';

const $=selector=>document.querySelector(selector);
const state={assignments:[],busy:new Set(),pendingKeys:new Map()};
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function message(text,error=false){const box=$('#message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function key(){return crypto.randomUUID();}
function pendingKey(slot,signature=''){const current=state.pendingKeys.get(slot);if(current&&current.signature===signature)return current.key;const generated=key();state.pendingKeys.set(slot,{signature,key:generated});return generated;}
function addressText(value){if(value&&typeof value==='object')return [value.label,value.address,value.street,value.city].filter(Boolean).join('، ')||'عنوان التوصيل مسجل';return String(value||'لم يسجل عنوان');}
function render(){
 const root=$('#assignments');
 if(!state.assignments.length){root.innerHTML='<div class="empty-state">لا توجد مهام توصيل مسندة إلى حسابك حالياً.</div>';return;}
 root.innerHTML=state.assignments.map(item=>{
   const dispatched=item.status==='dispatched';
   const status=item.status==='dispatched'?'في الطريق':item.status==='ready'?'بانتظار الإطلاق':item.status;
   const actions=dispatched?`<div class="assignment-actions"><button type="button" class="primary" data-action="deliver" data-id="${escapeHtml(item.fulfillmentId)}">تأكيد التسليم</button><button type="button" class="danger" data-action="fail" data-id="${escapeHtml(item.fulfillmentId)}">تعذر التسليم</button></div>`:'<p class="muted">تم إسناد المهمة. ستظهر إجراءات التسليم بعد إطلاقها من الفرع.</p>';
   return `<article class="assignment-card">
     <span class="status">${escapeHtml(status)}</span>
     <h2>طلب #<bdi>${escapeHtml(item.orderNumber)}</bdi></h2>
     <dl>
       <dt>اسم العميل</dt><dd>${escapeHtml(item.contactName)}</dd>
       <dt>الهاتف</dt><dd><a href="tel:${escapeHtml(item.contactPhone)}">${escapeHtml(item.contactPhone)}</a></dd>
       <dt>العنوان</dt><dd>${escapeHtml(addressText(item.deliveryAddress))}</dd>
       <dt>ملاحظات</dt><dd>${escapeHtml(item.deliveryNotes||'—')}</dd>
     </dl>${actions}
   </article>`;
 }).join('');
 root.querySelectorAll('[data-action]').forEach(button=>button.addEventListener('click',()=>complete(button)));
}
async function loadAssignments(){
 const data=await api.request('/courier/assignments');
 state.assignments=data.assignments||[];
 const active=new Set(state.assignments.filter(a=>a.status==='dispatched').map(a=>a.fulfillmentId));
 for(const slot of state.pendingKeys.keys())if(!active.has(slot.split(':')[0]))state.pendingKeys.delete(slot);
 render();
}
async function complete(button){
 const id=button.dataset.id,action=button.dataset.action;
 if(state.busy.has(id))return;
 if(action==='deliver'&&!(await confirmDialog('هل تؤكد تسليم هذا الطلب للعميل؟',{title:'تأكيد التسليم',confirmLabel:'تم التسليم'})))return;
 let body={};
 if(action==='fail'){
   const reason=await promptDialog('اذكر سبب تعذر التسليم ليظهر ضمن سجل المهمة.',{title:'تعذر التسليم',confirmLabel:'تسجيل السبب',minLength:3});
   if(!reason||reason.trim().length<3)return;
   body.reason=reason.trim();
 }
 const slot=id+':'+action,signature=action==='fail'?body.reason:'deliver';
 let succeeded=false;
 state.busy.add(id);button.disabled=true;
 try{
   await api.request('/fulfillments/'+encodeURIComponent(id)+'/'+(action==='deliver'?'deliver':'fail'),{method:'POST',body,idempotencyKey:pendingKey(slot,signature)});
   succeeded=true;
   state.pendingKeys.delete(id+':deliver');state.pendingKeys.delete(id+':fail');
   button.closest('.assignment-actions')?.querySelectorAll('button').forEach(b=>{b.disabled=true;});
   const label=action==='deliver'?'تم تسجيل التسليم':'تم تسجيل تعذر التسليم';
   message(label+'.');
   try{await loadAssignments();}
   catch{message(label+'، لكن تعذر تحديث قائمة المهام. استخدم زر التحديث لمراجعة الحالة.',true);}
 }catch(error){message(error.message||'تعذر تحديث المهمة.',true);}
 finally{state.busy.delete(id);if(!succeeded&&button.isConnected)button.disabled=false;}
}
$('#refresh').addEventListener('click',()=>loadAssignments().catch(e=>message(e.message,true)));

startWorkspace(loadAssignments, { shell: 'admin' });
