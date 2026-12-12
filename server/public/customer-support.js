import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=id=>document.getElementById(id);
const categories={delivery:'التوصيل',complaint:'شكوى',account:'الحساب أو التطبيق',clinical:'سؤال دوائي أو وصفة',other:'أخرى'};
const statuses={open:'مفتوحة',in_progress:'قيد المتابعة',waiting_customer:'بانتظار ردك',resolved:'تمت المعالجة',closed:'مغلقة'};
let tickets=[];
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function showLogin(text=''){ $('login-panel').hidden=false;$('workspace').hidden=true;if(text)notify(text,true); }
function showWorkspace(){ $('login-panel').hidden=true;$('workspace').hidden=false; }
function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;}
function formatDate(value){try{return new Intl.DateTimeFormat('ar-YE',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return value||'—';}}
async function loadOrders(){
 const result=await api.request('/customer/orders');
 const select=$('order-id');select.replaceChildren(new Option('بدون طلب مرتبط',''));
 for(const order of result.orders||[])select.add(new Option(order.orderNumber+' — '+(order.status||''),order.id));
}
function renderTickets(){
 const root=$('tickets');root.replaceChildren();
 if(!tickets.length){root.append(element('p','empty-state','لا توجد لديك تذاكر دعم حالياً.'));return;}
 for(const ticket of tickets){
  const card=element('article','ticket-card');
  const heading=element('div','ticket-heading');
  heading.append(element('h3','',categories[ticket.category]+' · '+ticket.subject),
   element('span','status-chip',statuses[ticket.status]||ticket.status));
  card.append(heading,element('p','muted','تذكرة '+ticket.id.slice(0,8)+' · '+formatDate(ticket.createdAt)));
  if(ticket.orderId)card.append(element('p','muted','طلب مرتبط: '+ticket.orderId));
  const thread=element('div','ticket-thread');
  for(const item of ticket.messages||[]){
   const bubble=element('article','ticket-message '+(item.authorUserId===null?'':''));
   bubble.append(element('strong','',item.authorName||'فريق الصيدلية'),
    element('p','',item.body),element('small','muted',formatDate(item.createdAt)));
   thread.append(bubble);
  }
  card.append(thread);
  if(!['resolved','closed'].includes(ticket.status)){
   const form=element('form','reply-form');form.dataset.ticketId=ticket.id;
   const label=element('label','','إضافة رسالة');const input=element('textarea');
   input.name='message';input.rows=2;input.maxLength=2000;input.required=true;input.placeholder='اكتب رسالتك لفريق الصيدلية';
   label.append(input);const button=element('button','primary','إرسال');
   button.type='submit';form.append(label,button);card.append(form);
  }
  root.append(card);
 }
}
async function refreshTickets(){const result=await api.request('/customer/support/tickets');tickets=result.tickets||[];renderTickets();}
async function activate(){
 const session=await api.session();
 if(!session?.authenticated||!session.user)throw new Error('سجّل الدخول أولاً.');
 await Promise.all([loadOrders(),refreshTickets()]);
 showWorkspace();
}
$('login-form').addEventListener('submit',async event=>{
 event.preventDefault();const form=new FormData(event.currentTarget),button=event.currentTarget.querySelector('button');
 button.disabled=true;
 try{await api.login(String(form.get('identifier')||'').trim(),String(form.get('password')||''));await activate();notify('تم تسجيل الدخول.');}
 catch(error){showLogin(error.message||'تعذر تسجيل الدخول.');}
 finally{button.disabled=false;}
});
$('ticket-form').addEventListener('submit',async event=>{
 event.preventDefault();const form=event.currentTarget,values=new FormData(form),button=form.querySelector('button[type=submit]');
 button.disabled=true;$('form-feedback').textContent='';
 try{
  const result=await api.request('/customer/support/tickets',{method:'POST',idempotencyKey:crypto.randomUUID(),
   body:{category:values.get('category'),subject:values.get('subject'),message:values.get('message'),orderId:values.get('orderId')||null}});
  form.reset();await Promise.all([loadOrders(),refreshTickets()]);
  $('form-feedback').textContent=result.replayed?'تم العثور على التذكرة السابقة.':'تم إرسال التذكرة بنجاح.';
 }catch(error){$('form-feedback').textContent=error.message||'تعذر إرسال التذكرة.';}
 finally{button.disabled=false;}
});
$('tickets').addEventListener('submit',async event=>{
 const form=event.target.closest('.reply-form');if(!form)return;
 event.preventDefault();const button=form.querySelector('button'),message=form.elements.message.value.trim();
 if(!message)return;button.disabled=true;
 try{await api.request('/customer/support/tickets/'+encodeURIComponent(form.dataset.ticketId)+'/messages',
  {method:'POST',body:{message}});await refreshTickets();}
 catch(error){notify(error.message||'تعذر إرسال الرسالة.',true);}
 finally{if(button.isConnected)button.disabled=false;}
});
$('refresh').addEventListener('click',()=>refreshTickets().catch(error=>notify(error.message,true)));
$('logout').addEventListener('click',async()=>{
 try{await api.logout();tickets=[];showLogin('تم تسجيل الخروج.');}
 catch(error){notify(error.message,true);}
});
(async()=>{try{await activate();}catch(error){showLogin();}})();
