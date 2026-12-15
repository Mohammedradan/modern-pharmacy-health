import { api, startWorkspace } from './platform-shell.js';
import { createTreatmentReviewBoard } from './treatment-review.js';

const $=id=>document.getElementById(id);
const labels={pending_review:'بانتظار المراجعة',in_review:'قيد المراجعة',approved:'تمت الموافقة',rejected:'مرفوضة'};
const state={items:[],selected:null,objectUrl:null,busy:false,canReview:false,board:null,view:'requests'};
function notify(text,error=false){const box=$('message');box.textContent=text;box.className='message visible'+(error?' error':'');}
function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
function date(value){try{return new Intl.DateTimeFormat('ar-YE-u-nu-latn',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value));}catch{return value||'—';}}

/* ------------------------------------------------------------- view tabs */
function selectView(view){
  state.view=view;
  const requestsTab=$('tab-requests'),prescriptionsTab=$('tab-prescriptions');
  const treatmentPanel=$('treatment-panel'),prescriptionsPanel=$('prescriptions-panel');
  const hasRequestsPermission=!treatmentPanel.hidden;
  if(view==='requests'&&!hasRequestsPermission)view='prescriptions';
  requestsTab.setAttribute('aria-selected',String(view==='requests'));
  prescriptionsTab.setAttribute('aria-selected',String(view==='prescriptions'));
  requestsTab.tabIndex=view==='requests'?0:-1;
  prescriptionsTab.tabIndex=view==='prescriptions'?0:-1;
  treatmentPanel.hidden=view!=='requests';
  prescriptionsPanel.hidden=view!=='prescriptions';
  if(view==='requests'){
    state.board?.refresh().catch(error=>notify(error.message,true));
  }else{
    loadQueue().catch(error=>notify(error.message,true));
  }
}
$('tab-requests').addEventListener('click',()=>selectView('requests'));
$('tab-prescriptions').addEventListener('click',()=>selectView('prescriptions'));
for(const tab of [$('tab-requests'),$('tab-prescriptions')]){
  tab.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    selectView(event.key==='ArrowLeft'?'prescriptions':'requests');
    (state.view==='requests'?$('tab-requests'):$('tab-prescriptions')).focus();
  });
}

/* -------------------------------------------------- prescription review */
async function loadQueue(){
 const result=await api.request('/prescriptions');
 state.items=result.prescriptions||[];
 if(state.selected&&!state.items.some(item=>item.id===state.selected.id))state.selected=null;
 renderQueue();renderDetail();
}
function renderQueue(){
 const root=$('queue');root.replaceChildren();
 if(!state.items.length){root.append(el('p','empty-state','لا توجد وصفات في قائمة هذا الفرع.'));return;}
 for(const [index,item] of state.items.entries()){
  const button=el('button','ticket-row'+(state.selected?.id===item.id?' selected':''));
  button.type='button';button.dataset.id=item.id;
  button.append(el('strong','',item.customerName+' · الوصفة '+(index+1)),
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
 root.append(el('p','muted','رقم التواصل: '+(item.customer?.phone||item.customerPhone||'—')),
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
 if(!state.canReview && ['pending_review','in_review'].includes(item.status)){
  root.append(el('p','notice','مراجعة الوصفات واعتمادها متاحان للصيدلي المخوّل فقط.'));
 }else if(item.status==='pending_review'){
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
window.addEventListener('pagehide', () => {
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.board?.destroy();
});

startWorkspace(user => {
  state.canReview = user.roles.includes('pharmacist') && user.permissions.includes('prescriptions.review');
  const canTreat = user.permissions.includes('treatment_requests.read');
  const treatmentPanel=$('treatment-panel');
  treatmentPanel.hidden = !canTreat;
  $('tab-requests').hidden = !canTreat;
  if(!canTreat&&!user.permissions.includes('prescriptions.read')){
    notify('لا تملك صلاحية مراجعة الوصفات أو طلبات العلاج.',true);
    return Promise.resolve();
  }
  const jobs=[];
  if(canTreat){
    state.board=createTreatmentReviewBoard({api,root:$('treatment-board'),notify,
      canReview:user.permissions.includes('treatment_requests.review')});
    jobs.push(state.board.start());
  }
  if(user.permissions.includes('prescriptions.read'))jobs.push(loadQueue());
  selectView(canTreat?'requests':'prescriptions');
  return Promise.all(jobs);
}, { shell: 'admin' });
