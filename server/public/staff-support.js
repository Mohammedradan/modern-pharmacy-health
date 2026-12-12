import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=id=>document.getElementById(id);
const categories={delivery:'التوصيل',complaint:'شكوى',account:'الحساب أو التطبيق',clinical:'سؤال دوائي أو وصفة',other:'أخرى'};
const statuses={open:'مفتوحة',in_progress:'قيد المتابعة',waiting_customer:'بانتظار العميل',resolved:'تمت المعالجة',closed:'مغلقة'};
const statusOptions=Object.entries(statuses);
const state={user:null,tickets:[],selected:null,clinicalOnly:false,busy:false};
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function showLogin(text=''){ $('login-panel').hidden=false;$('workspace').hidden=true;if(text)notify(text,true); }
function showWorkspace(){ $('login-panel').hidden=true;$('workspace').hidden=false;$('identity').textContent=state.user?.displayName||state.user?.phone||'حساب موظف';}
function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
function date(v){try{return new Intl.DateTimeFormat('ar-YE',{dateStyle:'medium',timeStyle:'short'}).format(new Date(v));}catch{return v||'—';}}
async function loadQueue(){
 try{
  const result=await api.request('/support/tickets');
  state.tickets=result.tickets||[];state.clinicalOnly=false;
  $('queue-title').textContent='تذاكر الدعم';
 }catch(error){
  if(error.status!==403)throw error;
  const result=await api.request('/support/clinical-tickets');
  state.tickets=result.tickets||[];state.clinicalOnly=true;
  $('queue-title').textContent='مراجعة استفسارات الصيدلية';
 }
 if(state.selected&&!state.tickets.some(t=>t.id===state.selected.id))state.selected=null;
 renderQueue();renderDetail();
}
function renderQueue(){
 const root=$('queue');root.replaceChildren();
 if(!state.tickets.length){root.append(el('p','empty-state','لا توجد تذاكر مفتوحة في هذه القائمة.'));return;}
 for(const ticket of state.tickets){
  const button=el('button','ticket-row'+(state.selected?.id===ticket.id?' selected':''));
  button.type='button';button.dataset.id=ticket.id;
  const title=el('strong','',categories[ticket.category]+' · '+ticket.subject);
  button.append(title,el('span','status-chip',statuses[ticket.status]||ticket.status),
   el('small','muted',(ticket.customerName||'عميل')+' · '+date(ticket.updatedAt)));
  root.append(button);
 }
}
function renderDetail(){
 const root=$('detail');root.replaceChildren();
 const ticket=state.selected;
 if(!ticket){root.className='empty-state';root.textContent='اختر تذكرة من القائمة.';return;}
 root.className='';
 const heading=el('div','ticket-heading');heading.append(el('h3','',ticket.subject),
  el('span','status-chip',statuses[ticket.status]||ticket.status));
 root.append(heading,el('p','muted',categories[ticket.category]+' · '+(ticket.customer?.name||ticket.customerName||'عميل')),
  el('p','muted',ticket.customer?.phone||ticket.customerPhone||''));
 if(ticket.orderId)root.append(el('p','muted','الطلب المرتبط: '+ticket.orderId));
 const thread=el('div','ticket-thread');
 for(const message of ticket.messages||[]){
  const bubble=el('article','ticket-message');bubble.append(el('strong','',message.authorName||'عضو الفريق'),
   el('p','',message.body),el('small','muted',date(message.createdAt)));thread.append(bubble);
 }
 root.append(thread);
 if(ticket.status!=='closed'){
  const reply=el('form','reply-form');reply.dataset.reply='true';
  const label=el('label','','الرد على العميل');const textarea=el('textarea');
  textarea.name='message';textarea.rows=3;textarea.maxLength=2000;textarea.required=true;
  label.append(textarea);const send=el('button','primary','إرسال الرد');send.type='submit';reply.append(label,send);root.append(reply);
 }
 const controls=el('form','status-form');controls.dataset.status='true';
 const label=el('label','','تحديث حالة التذكرة');const select=el('select');
 select.name='status';for(const [value,name] of statusOptions)select.add(new Option(name,value));
 select.value=ticket.status;label.append(select);
 const save=el('button','secondary','حفظ الحالة');save.type='submit';controls.append(label,save);root.append(controls);
}
async function selectTicket(id){
 const item=state.tickets.find(t=>t.id===id);if(!item)return;
 const base=item.category==='clinical'?'/support/clinical-tickets/':'/support/tickets/';
 const result=await api.request(base+encodeURIComponent(id));state.selected=result.ticket;renderQueue();renderDetail();
}
$('login-form').addEventListener('submit',async event=>{
 event.preventDefault();const data=new FormData(event.currentTarget),button=event.currentTarget.querySelector('button');button.disabled=true;
 try{await api.login(String(data.get('identifier')||'').trim(),String(data.get('password')||''));const session=await api.session();
  if(!session?.authenticated||!session.user)throw new Error('تعذر إنشاء جلسة الدخول.');
  state.user=session.user;await loadQueue();showWorkspace();notify('تم تسجيل الدخول.');
 }catch(error){showLogin(error.message||'لا يملك الحساب صلاحية الوصول إلى مكتب الدعم.');}
 finally{button.disabled=false;}
});
$('queue').addEventListener('click',async event=>{
 const button=event.target.closest('button[data-id]');if(!button)return;
 try{await selectTicket(button.dataset.id);}catch(error){notify(error.message,true);}
});
$('detail').addEventListener('submit',async event=>{
 const form=event.target.closest('form');if(!form||state.busy)return;event.preventDefault();
 const button=form.querySelector('button');button.disabled=true;state.busy=true;
 try{
  const clinical=state.selected.category==='clinical';
  const base=clinical?'/support/clinical-tickets/':'/support/tickets/';
  if(form.dataset.reply){
   await api.request(base+encodeURIComponent(state.selected.id)+'/messages',{method:'POST',body:{message:form.elements.message.value}});
   notify('تم إرسال الرد إلى العميل.');
  }else if(form.dataset.status){
   await api.request(base+encodeURIComponent(state.selected.id),{method:'PATCH',body:{status:form.elements.status.value}});
   notify('تم تحديث حالة التذكرة.');
  }
  await loadQueue();if(state.selected)await selectTicket(state.selected.id);
 }catch(error){notify(error.message||'تعذر حفظ التحديث.',true);}
 finally{state.busy=false;if(button.isConnected)button.disabled=false;}
});
$('refresh').addEventListener('click',()=>loadQueue().catch(error=>notify(error.message,true)));
$('logout').addEventListener('click',async()=>{
 try{await api.logout();state.user=null;state.tickets=[];state.selected=null;showLogin('تم تسجيل الخروج.');}
 catch(error){notify(error.message,true);}
});
(async()=>{try{const session=await api.session();if(session?.authenticated&&session.user){state.user=session.user;await loadQueue();showWorkspace();}}catch{showLogin();}})();
