import { api, startWorkspace } from './platform-shell.js';

const $=id=>document.getElementById(id);
const labels={pending_review:'بانتظار مراجعة الصيدلي',in_review:'قيد المراجعة الصيدلانية',approved:'تمت الموافقة',rejected:'تحتاج إلى إعادة الإرسال'};
const state={items:[],objectUrl:null};
function commandKey(form){if(!form.dataset.idempotencyKey)form.dataset.idempotencyKey=crypto.randomUUID();return form.dataset.idempotencyKey;}
function resetCommandKey(form){delete form.dataset.idempotencyKey;}
const uploadForm=$('upload-form');
const resetUploadKey=()=>resetCommandKey(uploadForm);
uploadForm.addEventListener('input',resetUploadKey);
uploadForm.addEventListener('change',resetUploadKey);
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
function date(value){try{return new Intl.DateTimeFormat('ar-YE-u-nu-latn',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return value||'—';}}
async function loadOrders(){
 const result=await api.request('/customer/orders'),select=$('order-id');select.replaceChildren(new Option('بدون طلب مرتبط',''));
 for(const order of result.orders||[])select.add(new Option(order.orderNumber+' · '+order.status,order.id));
}
async function loadPrescriptions(){const result=await api.request('/customer/prescriptions');state.items=result.prescriptions||[];render();}
function render(){
 const root=$('prescriptions');root.replaceChildren();
 if(!state.items.length){root.append(el('p','empty-state','لا توجد وصفات مرفوعة حتى الآن.'));return;}
 for(const [index,item] of state.items.entries()){
  const card=el('article','ticket-card'),heading=el('div','ticket-heading');
  heading.append(el('strong','', 'الوصفة رقم '+(index+1)),el('span','status-chip',labels[item.status]||item.status));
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
   idempotencyKey:commandKey(form)});
  resetCommandKey(form);form.reset();
  $('feedback').textContent=result.replayed?'تم تأكيد إرسال الوصفة السابقة.':'تم إرسال الوصفة إلى قائمة المراجعة الصيدلانية بنجاح.';
  try{await loadPrescriptions();}
  catch{notify('تم إرسال الوصفة، لكن تعذر تحديث السجل. استخدم زر التحديث لمراجعة الحالة.',true);}
 }catch(error){$('feedback').textContent=error.message||'تعذر إرسال الوصفة.';}
 finally{button.disabled=false;}
});
$('refresh').addEventListener('click',()=>loadPrescriptions().catch(error=>notify(error.message,true)));
$('close-image').addEventListener('click',closeImage);
window.addEventListener('pagehide', () => {
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
});

startWorkspace(() => Promise.all([loadOrders(), loadPrescriptions()]));
