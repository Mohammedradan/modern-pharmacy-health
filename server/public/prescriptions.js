import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=id=>document.getElementById(id);
const labels={pending_review:'بانتظار المراجعة',in_review:'قيد المراجعة',approved:'تمت الموافقة',rejected:'مرفوضة'};
const state={user:null,items:[],selected:null,objectUrl:null,busy:false};
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
function date(value){try{return new Intl.DateTimeFormat('ar-YE',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return value||'—';}}
function showLogin(text=''){$('login-panel').hidden=false;$('workspace').hidden=true;if(text)notify(text,true);}
async function loadQueue(){
 const result=await api.request('/prescriptions');
 state.items=result.prescriptions||[];
 if(state.selected&&!state.items.some(item=>item.id===state.selected.id))state.selected=null;
 renderQueue();renderDetail();
}
function renderQueue(){
 const root=$('queue');root.replaceChildren();
 if(!state.items.length){root.append(el('p','empty-state','لا توجد وصفات في قائمة هذا الفرع.'));return;}
 for(const item of state.items){
  const button=el('button','ticket-row'+(state.selected?.id===item.id?' selected':''));
  button.type='button';button.dataset.id=item.id;
  button.append(el('strong','',item.customerName+' · '+item.id.slice(0,8)),
   el('span','status-chip',labels[item.status]||item.status),
   el('small','muted',date(item.submittedAt)+' · '+Math.ceil(item.sizeBytes/1024)+' كيلوبايت'));
  root.append(button);
 }
}
async function showImage(id){
 const blob=await api.request('/prescriptions/'+encodeURIComponent(id)+'/image',{responseType:'blob'});
 if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);
 state.objectUrl=URL.createObjectURL(blob);$('prescription-image').src=state.objectUrl;$('image-viewer').hidden=false;
}
function renderDetail(){
 const root=$('detail');root.replaceChildren();
 const item=state.selected;if(!item){root.className='empty-state';root.textContent='اختر وصفة من القائمة.';return;}
 root.className='';
 const head=el('div','ticket-heading');head.append(el('h3','',item.customer?.name||item.customerName||'عميل'),
  el('span','status-chip',labels[item.status]||item.status));root.append(head);
 root.append(el('p','muted','رقم الوصفة: '+item.id),el('p','muted','الهاتف: '+(item.customer?.phone||item.customerPhone||'—')),
  el('p','muted','تاريخ الإرسال: '+date(item.submittedAt)));
 const orderPanel=el('section','order-review-context');
 if(item.order){
  orderPanel.append(el('h4','', 'الطلب المرتبط: '+item.order.orderNumber+' · '+item.order.status));
  orderPanel.append(el('p','muted','طريقة الاستلام: '+(item.order.deliveryMethod==='delivery'?'توصيل':'استلام من الفرع')));
  orderPanel.append(el('p','notice','قارن الوصفة المرفقة مع أصناف وكميات هذا الطلب قبل اتخاذ قرار المراجعة.'));
  const list=el('ul','order-review-lines');
  for(const line of item.order.lines||[]){
   list.append(el('li','',line.name+' · '+line.sku+' · الكمية '+line.quantityNumerator+'/'+line.quantityDenominator+
    (line.requiresPrescription?' · يتطلب وصفة':' · لا يتطلب وصفة')));
  }
  orderPanel.append(list);
 }else{
  orderPanel.append(el('h4','','لا يوجد طلب مرتبط'));
  orderPanel.append(el('p','notice','هذه الوصفة غير مرتبطة بطلب. اعتمادها لا يحقق شرط الوصفة لأي طلب يتطلب موافقة مرتبطة به.'));
 }
 root.append(orderPanel);
 const imageButton=el('button','secondary','عرض صورة الوصفة');imageButton.type='button';
 imageButton.addEventListener('click',()=>showImage(item.id).catch(error=>notify(error.message,true)));root.append(imageButton);
 const history=el('div','ticket-thread');
 for(const event of item.history||[]){
  history.append(el('article','ticket-message',event.actorName+' · '+event.eventType+' · '+date(event.occurredAt)),
   ...(event.note?[el('p','',event.note)]:[]));
 }
 root.append(history);
 if(item.status==='pending_review'){
  const start=el('button','primary','بدء المراجعة');start.type='button';
  start.addEventListener('click',()=>review('start'));root.append(start);
 }else if(item.status==='in_review'){
  const form=el('form','reply-form');form.dataset.decision='true';
  const label=el('label','','ملاحظة المراجعة (إلزامية عند الرفض)');const note=el('textarea');note.name='note';note.rows=3;note.maxLength=1000;label.append(note);
  const actions=el('div','decision-actions');
  const approve=el('button','primary','اعتماد المراجعة');approve.type='submit';approve.value='approved';
  const reject=el('button','danger','رفض وإعادة الإرسال');reject.type='submit';reject.value='rejected';
  actions.append(approve,reject);form.append(label,actions);root.append(form);
 }else{
  root.append(el('p','notice','انتهت المراجعة. الموافقة هنا لا تنشئ بيعاً ولا تصرف الدواء تلقائياً.'));
 }
}
async function selectItem(id){
 const result=await api.request('/prescriptions/'+encodeURIComponent(id));state.selected=result.prescription;
 renderQueue();renderDetail();
}
async function review(action,decision=null,note=null){
 if(state.busy||!state.selected)return;state.busy=true;
 try{
  const base='/prescriptions/'+encodeURIComponent(state.selected.id)+'/review/';
  await api.request(base+(action==='start'?'start':'decision'),{method:'POST',
   body:action==='start'?{}:{decision,note}});
  await loadQueue();if(state.selected)await selectItem(state.selected.id);
  notify(action==='start'?'بدأت المراجعة الصيدلانية.':'تم حفظ قرار المراجعة.');
 }catch(error){notify(error.message||'تعذر تنفيذ المراجعة.',true);}
 finally{state.busy=false;}
}
$('login-form').addEventListener('submit',async event=>{
 event.preventDefault();const values=new FormData(event.currentTarget),button=event.currentTarget.querySelector('button');button.disabled=true;
 try{
  await api.login(String(values.get('identifier')||'').trim(),String(values.get('password')||''));
  const session=await api.session();if(!session?.authenticated||!session.user)throw new Error('تعذر إنشاء جلسة الدخول.');
  state.user=session.user;await loadQueue();$('identity').textContent=state.user.displayName||state.user.phone||'حساب صيدلي';
  $('login-panel').hidden=true;$('workspace').hidden=false;
 }catch(error){showLogin(error.message||'هذه الواجهة تتطلب صلاحية قراءة الوصفات.');}
 finally{button.disabled=false;}
});
$('queue').addEventListener('click',async event=>{
 const button=event.target.closest('button[data-id]');if(!button)return;
 try{await selectItem(button.dataset.id);}catch(error){notify(error.message,true);}
});
$('detail').addEventListener('submit',async event=>{
 const form=event.target.closest('form[data-decision]');if(!form)return;event.preventDefault();
 const submitter=event.submitter,decision=submitter?.value,note=form.elements.note.value.trim();
 if(!['approved','rejected'].includes(decision))return;
 if(decision==='rejected'&&note.length<8){notify('اكتب سبب الرفض من 8 أحرف على الأقل.',true);return;}
 await review('decision',decision,note||null);
});
$('refresh').addEventListener('click',()=>loadQueue().catch(error=>notify(error.message,true)));
$('logout').addEventListener('click',async()=>{
 try{if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);await api.logout();state.user=null;state.items=[];state.selected=null;showLogin('تم تسجيل الخروج.');}
 catch(error){notify(error.message,true);}
});
(async()=>{try{const session=await api.session();if(session?.authenticated&&session.user){state.user=session.user;await loadQueue();$('identity').textContent=state.user.displayName||state.user.phone||'حساب صيدلي';$('login-panel').hidden=true;$('workspace').hidden=false;}}catch{showLogin();}})();
