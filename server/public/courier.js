import { createPlatformApi } from './platform-api.js';

const api=createPlatformApi();
const $=selector=>document.querySelector(selector);
const state={user:null,assignments:[],busy:new Set()};
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function message(text,error=false){const box=$('#message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function showLogin(text=''){$('#login-panel').hidden=false;$('#workspace').hidden=true;if(text)message(text,true);}
function showWorkspace(){$('#login-panel').hidden=true;$('#workspace').hidden=false;$('#identity').textContent=state.user?.displayName||state.user?.phone||'حساب مندوب';}
function key(){return crypto.randomUUID();}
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
     <h2>طلب #${escapeHtml(item.orderNumber)}</h2>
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
 render();
}
async function complete(button){
 const id=button.dataset.id,action=button.dataset.action;
 if(state.busy.has(id))return;
 if(action==='deliver'&&!window.confirm('هل تؤكد تسليم هذا الطلب للعميل؟'))return;
 let body={};
 if(action==='fail'){
   const reason=window.prompt('اذكر سبب تعذر التسليم:');
   if(!reason||reason.trim().length<3)return;
   body.reason=reason.trim();
 }
 state.busy.add(id);button.disabled=true;
 try{
   await api.request('/fulfillments/'+encodeURIComponent(id)+'/'+(action==='deliver'?'deliver':'fail'),{method:'POST',body,idempotencyKey:key()});
   message(action==='deliver'?'تم تسجيل التسليم.':'تم تسجيل تعذر التسليم.');
   await loadAssignments();
 }catch(error){message(error.message||'تعذر تحديث المهمة.',true);}
 finally{state.busy.delete(id);if(button.isConnected)button.disabled=false;}
}
$('#login-form').addEventListener('submit',async event=>{
 event.preventDefault();const data=new FormData(event.currentTarget),button=event.currentTarget.querySelector('button');
 button.disabled=true;
 try{
   await api.login(String(data.get('identifier')||'').trim(),String(data.get('password')||''));
   const session=await api.session();
   if(!session?.authenticated||!session.user)throw new Error('تعذر إنشاء جلسة دخول.');
   state.user=session.user;showWorkspace();await loadAssignments();
 }catch(error){showLogin(error.message||'تعذر تسجيل الدخول.');}
 finally{button.disabled=false;}
});
$('#refresh').addEventListener('click',()=>loadAssignments().catch(e=>message(e.message,true)));
$('#logout').addEventListener('click',async()=>{
 try{await api.logout();state.user=null;state.assignments=[];showLogin('تم تسجيل الخروج.');}
 catch(error){message(error.message,true);}
});
(async()=>{
 try{const session=await api.session();if(session?.authenticated&&session.user){state.user=session.user;showWorkspace();await loadAssignments();}}
 catch{showLogin();}
})();
