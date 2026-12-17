import { api, startWorkspace } from './platform-shell.js';
import { phoneHref, whatsAppHref } from './customer-contact.js';

const $=id=>document.getElementById(id);
const categories={delivery:'التوصيل',complaint:'شكوى',account:'الحساب أو التطبيق',clinical:'سؤال دوائي أو وصفة',other:'أخرى'};
const statuses={open:'مفتوحة',in_progress:'قيد المتابعة',waiting_customer:'بانتظار ردك',resolved:'تمت المعالجة',closed:'مغلقة'};
let tickets=[];let orderNumbers=new Map();
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;}
function formatDate(value){try{return new Intl.DateTimeFormat('ar-YE-u-nu-latn',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return value||'—';}}
async function loadOrders(){
 const result=await api.request('/customer/orders');
 const orders=result.orders||[];
 const select=$('order-id');select.replaceChildren(new Option('بدون طلب مرتبط',''));
 orderNumbers=new Map(orders.map(order=>[order.id,order.orderNumber]));for(const order of orders)select.add(new Option(order.orderNumber+' — '+(order.status||''),order.id));
 return orders;
}
async function loadSupportContact(orders=[]){
 const panel=$('support-contact'),whatsapp=$('support-whatsapp'),phone=$('support-phone');
 try{
  const result=await api.request('/storefront/branches');
  const branches=result.branches||[];
  const recentBranchId=orders.find(order=>order.branchId)?.branchId;
  const branch=branches.find(item=>item.id===recentBranchId)||branches[0];
  if(!branch){panel.hidden=true;return;}
  const whatsappUrl=whatsAppHref(branch),telephoneUrl=phoneHref(branch.pharmacyPhone);
  $('support-contact-branch').textContent=branch.pharmacyDisplayName||branch.name||'الصيدلية';
  whatsapp.hidden=!whatsappUrl;
  if(whatsappUrl)whatsapp.href=whatsappUrl;
  phone.hidden=!telephoneUrl;
  if(telephoneUrl){phone.href=telephoneUrl;phone.textContent='اتصال · '+(branch.pharmacyPhone||'الصيدلية');}
  panel.hidden=!(whatsappUrl||telephoneUrl);
 }catch{panel.hidden=true;}
}
function renderTickets(){
 const root=$('tickets');root.replaceChildren();
 if(!tickets.length){root.append(element('p','empty-state','لا توجد لديك تذاكر دعم حالياً.'));return;}
 for(const [index,ticket] of tickets.entries()){
  const card=element('article','ticket-card');
  const heading=element('div','ticket-heading');
  heading.append(element('h3','',categories[ticket.category]+' · '+ticket.subject),
   element('span','status-chip',statuses[ticket.status]||ticket.status));
  card.append(heading,element('p','muted','تذكرة دعم رقم '+(index+1)+' · '+formatDate(ticket.createdAt)));
  if(ticket.orderId)card.append(element('p','muted','الطلب المرتبط: '+(orderNumbers.get(ticket.orderId)||'طلبك')));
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
function commandKey(form){if(!form.dataset.idempotencyKey)form.dataset.idempotencyKey=crypto.randomUUID();return form.dataset.idempotencyKey;}
function resetCommandKey(form){delete form.dataset.idempotencyKey;}
async function refreshTickets(){const result=await api.request('/customer/support/tickets');tickets=result.tickets||[];renderTickets();}
const ticketForm=$('ticket-form');
const resetTicketKey=()=>resetCommandKey(ticketForm);
ticketForm.addEventListener('input',resetTicketKey);
ticketForm.addEventListener('change',resetTicketKey);
ticketForm.addEventListener('submit',async event=>{
 event.preventDefault();const form=event.currentTarget,values=new FormData(form),button=form.querySelector('button[type=submit]');
 button.disabled=true;$('form-feedback').textContent='';
 try{
  const result=await api.request('/customer/support/tickets',{method:'POST',idempotencyKey:commandKey(form),
   body:{category:values.get('category'),subject:values.get('subject'),message:values.get('message'),orderId:values.get('orderId')||null}});
  resetCommandKey(form);form.reset();
  $('form-feedback').textContent=result.replayed?'تم العثور على التذكرة السابقة.':'تم إرسال التذكرة بنجاح.';
  try{await Promise.all([loadOrders(),refreshTickets()]);}
  catch{notify('تم إرسال التذكرة بنجاح، لكن تعذر تحديث السجل. استخدم زر التحديث لمراجعة الحالة.',true);}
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

startWorkspace(async () => {
 const orders=await loadOrders();
 await Promise.all([refreshTickets(),loadSupportContact(orders)]);
});
