import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=id=>document.getElementById(id);
const labels={pending_review:'بانتظار مراجعة الصيدلي',in_review:'قيد المراجعة الصيدلانية',approved:'تمت الموافقة',rejected:'تحتاج إلى إعادة الإرسال'};
const state={items:[],objectUrl:null};
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function showLogin(text=''){$('login-panel').hidden=false;$('workspace').hidden=true;if(text)notify(text,true);}
function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
function date(value){try{return new Intl.DateTimeFormat('ar-YE',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return value||'—';}}
async function loadOrders(){
 const result=await api.request('/customer/orders'),select=$('order-id');select.replaceChildren(new Option('بدون طلب مرتبط',''));
 for(const order of result.orders||[])select.add(new Option(order.orderNumber+' · '+order.status,order.id));
}
async function loadPrescriptions(){const result=await api.request('/customer/prescriptions');state.items=result.prescriptions||[];render();}
function render(){
 const root=$('prescriptions');root.replaceChildren();
 if(!state.items.length){root.append(el('p','empty-state','لا توجد وصفات مرفوعة حتى الآن.'));return;}
 for(const item of state.items){
  const card=el('article','ticket-card'),heading=el('div','ticket-heading');
  heading.append(el('strong','', 'وصفة '+item.id.slice(0,8)),el('span','status-chip',labels[item.status]||item.status));
  card.append(heading,el('p','muted',date(item.submittedAt)+' · '+(item.mimeType==='image/png'?'PNG':'JPG')+' · '+Math.ceil(item.sizeBytes/1024)+' كيلوبايت'));
  const button=el('button','secondary','عرض الصورة');button.type='button';button.addEventListener('click',()=>viewImage(item.id));
  card.append(button);root.append(card);
 }
}
async function viewImage(id){
 try{
  const blob=await api.request('/customer/prescriptions/'+encodeURIComponent(id)+'/image',{responseType:'blob'});
  if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);
  state.objectUrl=URL.createObjectURL(blob);$('prescription-image').src=state.objectUrl;$('image-viewer').hidden=false;
 }catch(error){notify(error.message||'تعذر عرض صورة الوصفة.',true);}
}
function closeImage(){
 $('image-viewer').hidden=true;$('prescription-image').removeAttribute('src');
 if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);state.objectUrl=null;
}
async function activate(){
 const session=await api.session();if(!session?.authenticated||!session.user)throw new Error('سجّل الدخول أولاً.');
 await Promise.all([loadOrders(),loadPrescriptions()]);$('login-panel').hidden=true;$('workspace').hidden=false;
}
$('login-form').addEventListener('submit',async event=>{
 event.preventDefault();const values=new FormData(event.currentTarget),button=event.currentTarget.querySelector('button');button.disabled=true;
 try{await api.login(String(values.get('identifier')||'').trim(),String(values.get('password')||''));await activate();notify('تم تسجيل الدخول.');}
 catch(error){showLogin(error.message||'تعذر تسجيل الدخول.');}finally{button.disabled=false;}
});
$('upload-form').addEventListener('submit',async event=>{
 event.preventDefault();const form=event.currentTarget,file=form.elements.image.files?.[0],button=form.querySelector('button');
 $('feedback').textContent='';
 if(!file){$('feedback').textContent='اختر صورة أولاً.';return;}
 if(!['image/jpeg','image/png'].includes(file.type)||file.size===0||file.size>5*1024*1024){
  $('feedback').textContent='اختر صورة JPG أو PNG لا تتجاوز 5 ميغابايت.';return;
 }
 button.disabled=true;
 try{
  const orderId=String(new FormData(form).get('orderId')||'');
  const result=await api.request('/customer/prescriptions'+(orderId?'?orderId='+encodeURIComponent(orderId):''),{method:'POST',rawBody:file,contentType:file.type,
   idempotencyKey:crypto.randomUUID()});
  form.reset();await loadPrescriptions();
  $('feedback').textContent='تم إرسال الوصفة إلى قائمة المراجعة الصيدلانية. رقمها '+result.prescription.id.slice(0,8)+'.';
 }catch(error){$('feedback').textContent=error.message||'تعذر إرسال الوصفة.';}
 finally{button.disabled=false;}
});
$('refresh').addEventListener('click',()=>loadPrescriptions().catch(error=>notify(error.message,true)));
$('close-image').addEventListener('click',closeImage);
$('logout').addEventListener('click',async()=>{try{closeImage();await api.logout();state.items=[];showLogin('تم تسجيل الخروج.');}catch(error){notify(error.message,true);}});
(async()=>{try{await activate();}catch{showLogin();}})();
