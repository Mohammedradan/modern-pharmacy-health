import { api, confirmDialog, startWorkspace } from './platform-shell.js';

const $=s=>document.querySelector(s);
const currencyLabel=c=>c==='YER'?'ر.ي':(c||'ر.ي');
const state={suppliers:[],receipts:[],invoices:[],methods:[],payments:[],returns:[],returnableLines:[],currency:'YER',loading:false};
const makeKey=()=>globalThis.crypto?.randomUUID?.()||('purch-'+Date.now()+'-'+Math.random().toString(36).slice(2,12));
function commandKey(form){if(!form.dataset.idempotencyKey)form.dataset.idempotencyKey=makeKey();return form.dataset.idempotencyKey;}
function resetCommandKey(form){delete form.dataset.idempotencyKey;}
function bindCommandKey(form){const reset=()=>resetCommandKey(form);form.addEventListener('input',reset);form.addEventListener('change',reset);}
for(const selector of ['#supplier-form','#invoice-form','#supplier-payment-form','#supplier-return-form'])bindCommandKey($(selector));
function msg(t,error=false){const e=$('#message');e.textContent=t;e.className='message visible'+(error?' error':'');}
function el(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function option(select,value,label){const o=el('option',label);o.value=value;select.append(o);}
// A read-only role may have access to a single register (e.g. supplier returns).
// Fetch data only for the panels enabled by the shared workspace.
function loadPanel(selector, path) {
  return $(selector).hidden ? {} : api.request(path);
}
async function load(){
 const [suppliers,suppliersAll,receipts,invoices,methods,payments,returns]=await Promise.all([
   loadPanel('#supplier-form', '/suppliers'),
   loadPanel('#suppliers-list-panel', '/suppliers?includeInactive=true'),
   loadPanel('#invoice-entry', '/purchase-receipts'),
   loadPanel('#invoices', '/purchase-invoices'),
   loadPanel('#payment-entry', '/payment-methods'),
   loadPanel('#payments', '/supplier-payments'),
   loadPanel('#returns', '/supplier-returns')
 ]);
 state.suppliers=(suppliers.suppliers||[]);state.suppliersAll=(suppliersAll.suppliers||suppliers.suppliers||[]);state.receipts=receipts.receipts||[];state.invoices=invoices.invoices||[];state.methods=methods.paymentMethods||[];state.payments=payments.payments||[];state.returns=returns.returns||[];
 renderSupplierList();
 const ss=$('#supplier'),rs=$('#receipt');ss.replaceChildren();rs.replaceChildren();
 option(ss,'','اختر المورد');for(const x of state.suppliers)option(ss,x.id,x.code+' — '+x.name);
 option(rs,'','اختر سند الاستلام');for(const x of state.receipts)option(rs,x.id,x.receiptNumber+' — '+new Date(x.receivedAt).toLocaleDateString('ar'));
 const invoiceSelect=$('#payment-invoice');invoiceSelect.replaceChildren();option(invoiceSelect,'','اختر الفاتورة المستحقة');
 for(const x of state.invoices.filter(x=>BigInt(x.outstanding_minor)>0n))option(invoiceSelect,x.id,x.invoice_number+' — '+x.supplier_name+' — متبقي '+x.outstanding_minor+' '+currencyLabel(x.currency_code));
 const returnInvoice=$('#return-invoice');returnInvoice.replaceChildren();option(returnInvoice,'','اختر فاتورة المورد');
 for(const x of state.invoices.filter(x=>BigInt(x.outstanding_minor)>0n))option(returnInvoice,x.id,x.invoice_number+' — '+x.supplier_name+' — متبقي '+x.outstanding_minor+' '+currencyLabel(x.currency_code));
 const returnLine=$('#return-line');returnLine.replaceChildren();option(returnLine,'','اختر الفاتورة أولاً');
 const methodSelect=$('#payment-method');methodSelect.replaceChildren();option(methodSelect,'','اختر طريقة الدفع');
 for(const x of state.methods)option(methodSelect,x.id,(x.method_type==='cash'?'نقدي':'تحويل بنكي')+' — '+x.name);
 const body=$('#invoice-rows');body.replaceChildren();
 if(!state.invoices.length){const tr=el('tr','');const td=el('td','لا توجد فواتير موردين بعد.');td.colSpan=9;tr.append(td);body.append(tr);}
 else for(const x of state.invoices){const tr=document.createElement('tr');for(const v of [x.invoice_number,x.supplier_name,x.goods_receipt_id,x.invoice_date,x.total_minor+' '+currencyLabel(x.currency_code),x.paid_minor+' '+currencyLabel(x.currency_code),x.returned_minor+' '+currencyLabel(x.currency_code),x.outstanding_minor+' '+currencyLabel(x.currency_code),x.status==='posted'?'مرحّلة':'مسودة'])tr.append(el('td',v));body.append(tr);}
 const paymentBody=$('#payment-rows');paymentBody.replaceChildren();
 if(!state.payments.length){const tr=el('tr','');const td=el('td','لا توجد دفعات موردين بعد.');td.colSpan=6;tr.append(td);paymentBody.append(tr);}
 else for(const x of state.payments){const tr=document.createElement('tr');for(const v of [x.supplier_name,new Date(x.paid_at).toLocaleString('ar'),x.payment_method==='cash'?'نقدي':'تحويل بنكي',x.amount_minor+' '+currencyLabel(x.currency_code),x.external_reference||'—',x.status==='posted'?'مرحّلة':'قيد المعالجة'])tr.append(el('td',v));paymentBody.append(tr);}
 syncPaymentFields();

 const returnBody=$('#return-rows');returnBody.replaceChildren();
 if(!state.returns.length){const tr=el('tr','');const td=el('td','لا توجد مردودات موردين بعد.');td.colSpan=7;tr.append(td);returnBody.append(tr);}
 else for(const x of state.returns){const tr=document.createElement('tr');for(const v of [x.return_number,x.supplier_name,x.invoice_number,x.return_date,x.total_minor+' '+currencyLabel(x.currency_code),x.reason,x.status==='posted'?'مرحّل':'قيد المعالجة'])tr.append(el('td',v));returnBody.append(tr);}

}
$('#supplier-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,b=form.querySelector('button');b.disabled=true;b.setAttribute('aria-busy','true');
 try{const supplier=await api.request('/suppliers',{method:'POST',idempotencyKey:commandKey(form),body:{
 code:$('#supplier-code').value.trim(),name:$('#supplier-name').value.trim(),phone:$('#supplier-phone').value.trim()||null,
 email:$('#supplier-email').value.trim()||null,taxNumber:$('#supplier-tax').value.trim()||null,address:$('#supplier-address').value.trim()||null}});
 resetCommandKey(form);form.reset();await load();msg('تم حفظ المورد: '+supplier.supplier.name);}
 catch(err){msg(err.message||'تعذر حفظ المورد.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}});
$('#invoice-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,b=form.querySelector('button');b.disabled=true;b.setAttribute('aria-busy','true');
 try{const result=await api.request('/purchase-invoices',{method:'POST',idempotencyKey:commandKey(form),body:{
 supplierId:$('#supplier').value,goodsReceiptId:$('#receipt').value,invoiceNumber:$('#invoice-number').value.trim(),
 invoiceDate:$('#invoice-date').value,dueDate:$('#due-date').value||null,currencyCode:$('#currency').dataset.code||state.currency}});
 resetCommandKey(form);form.reset();$('#currency').value=currencyLabel(state.currency);await load();msg('تم ترحيل فاتورة المورد. القيمة: '+result.invoice.totalMinor+' '+currencyLabel(result.invoice.currencyCode)+'. تم تسجيلها في ذمم الموردين.');}
 catch(err){msg(err.message||'تعذر ترحيل الفاتورة.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}});

function syncPaymentFields(){
 const method=state.methods.find(x=>x.id===$('#payment-method').value);
 $('#cash-shift-field').hidden=!method||!method.requiresCashShift;
 $('#external-reference-field').hidden=!method||!method.requiresExternalReference;
}
$('#payment-method').addEventListener('change',syncPaymentFields);
$('#supplier-payment-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,b=form.querySelector('button');b.disabled=true;b.setAttribute('aria-busy','true');
 try{const method=state.methods.find(x=>x.id===$('#payment-method').value);
 const body={paymentMethodId:$('#payment-method').value,amountMinor:$('#payment-amount').value.trim(),
 allocations:[{invoiceId:$('#payment-invoice').value,amountMinor:$('#payment-amount').value.trim()}]};
 if(method?.requiresCashShift)body.cashShiftId=$('#cash-shift-id').value.trim();
 if(method?.requiresExternalReference)body.externalReference=$('#payment-reference').value.trim();
 const result=await api.request('/supplier-payments',{method:'POST',idempotencyKey:commandKey(form),body});
 resetCommandKey(form);form.reset();syncPaymentFields();msg('تم ترحيل دفعة المورد بقيمة '+result.payment.amountMinor+' '+currencyLabel(result.payment.currencyCode)+'.');
 try{await load();}catch{msg('تم ترحيل دفعة المورد بنجاح، لكن تعذر تحديث السجل. استخدم زر التحديث لمراجعة الحالة.',true);}
 }catch(err){msg(err.message||'تعذر ترحيل دفعة المورد.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}});


async function loadReturnableLines(){
 const invoiceId=$('#return-invoice').value,select=$('#return-line');select.replaceChildren();state.returnableLines=[];
 if(!invoiceId){option(select,'','اختر الفاتورة أولاً');return;}
 const result=await api.request('/purchase-invoices/'+encodeURIComponent(invoiceId)+'/returnable-lines');
 state.returnableLines=(result.lines||[]).filter(x=>BigInt(x.returnable_quantity_base)>0n);
 option(select,'','اختر الصنف والدفعة والموقع');
 for(const x of state.returnableLines)option(select,x.receipt_line_id+'|'+x.location_id,
  x.product_name+' — '+(x.batch_number||x.batch_id)+' — '+x.location_code+' — متاح '+x.returnable_quantity_base);
 syncReturnQuantity();
}
function syncReturnQuantity(){
 const key=$('#return-line').value,line=state.returnableLines.find(x=>x.receipt_line_id+'|'+x.location_id===key);
 const quantity=$('#return-quantity');quantity.max=line?.returnable_quantity_base||'';quantity.value='';
}
$('#return-invoice').addEventListener('change',()=>loadReturnableLines().catch(e=>msg(e.message,true)));
$('#return-line').addEventListener('change',syncReturnQuantity);
$('#supplier-return-form').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,b=form.querySelector('button');b.disabled=true;b.setAttribute('aria-busy','true');
 try{const [receiptLineId,locationId]=$('#return-line').value.split('|');
 const result=await api.request('/supplier-returns',{method:'POST',idempotencyKey:commandKey(form),body:{
  invoiceId:$('#return-invoice').value,returnNumber:$('#return-number').value.trim(),returnDate:$('#return-date').value,
  reason:$('#return-reason').value.trim(),lines:[{receiptLineId,locationId,quantityBase:$('#return-quantity').value.trim()}]}});
 resetCommandKey(form);form.reset();state.returnableLines=[];await load();msg('تم ترحيل مردود المورد بقيمة '+result.supplierReturn.totalMinor+' '+result.supplierReturn.currencyCode+'. تم تحديث المخزون وذمم الموردين.');
 }catch(err){msg(err.message||'تعذر ترحيل مردود المورد.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}});

function buttonEl(label, className, onClick){const b=el('button',label);b.type='button';b.className=className;b.addEventListener('click',onClick);return b;}

function renderSupplierList(){
 const body=$('#supplier-rows');if(!body)return;body.replaceChildren();
 const rows=state.suppliersAll||[];
 if(!rows.length){const tr=el('tr','');const td=el('td','لا توجد سجلات موردين لعرضها.');td.colSpan=5;tr.append(td);body.append(tr);return;}
 for(const s of rows){
  const tr=document.createElement('tr');
  const identity=el('td','');const main=el('span','');main.className='cell-main';main.textContent=s.name;identity.append(main);
  const code=el('span','');code.className='cell-sub';code.textContent=s.code;identity.append(code);
  const contact=el('td','');const c=[s.phone,s.email].filter(Boolean).join(' · ');contact.textContent=c||'—';
  const tax=el('td','');tax.textContent=s.taxNumber||'—';
  const status=el('td','');const chip=el('span','');chip.className='tag '+(s.isActive?'on':'off');chip.textContent=s.isActive?'مفعّل':'معطّل';status.append(chip);
  const actions=el('td','');const row=el('div','');row.className='row-actions';
  row.append(buttonEl('تعديل','secondary',()=>openSupplierEditDialog(s)));
  if(s.isActive) row.append(buttonEl('تعطيل','danger',event=>toggleSupplier(s,false,event.currentTarget)));
  else row.append(buttonEl('تفعيل','secondary',event=>toggleSupplier(s,true,event.currentTarget)));
  actions.append(row);
  tr.append(identity,contact,tax,status,actions);body.append(tr);
 }
}

function openSupplierEditDialog(supplier){
 const dialog=document.createElement('dialog');dialog.className='form-dialog supplier-dialog wide';
 const form=document.createElement('form');form.method='dialog';
 form.append(el('h2','تعديل المورد: '+supplier.name));
 const grid=document.createElement('div');grid.className='dialog-grid';
 const fields=[
  {name:'code',label:'رمز المورد',max:40,required:true},
  {name:'name',label:'اسم المورد',max:160,required:true},
  {name:'phone',label:'الهاتف',type:'tel',max:40},
  {name:'email',label:'البريد الإلكتروني',type:'email',max:160},
  {name:'taxNumber',label:'الرقم الضريبي',max:80},
  {name:'address',label:'العنوان',max:300}
 ];
 const inputs={};
 for(const f of fields){
  const wrap=document.createElement('div');wrap.className='field';
  const label=document.createElement('label');label.textContent=f.label;const input=document.createElement('input');
  input.type=f.type||'text';input.maxLength=f.max;input.name=f.name;input.required=!!f.required;
  input.id='supplier-edit-'+f.name;input.value=supplier[f.name]??'';
  label.htmlFor=input.id;inputs[f.name]=input;wrap.append(label,input);grid.append(wrap);
 }
 form.append(grid);
 const feedback=el('p','');feedback.className='form-feedback';feedback.setAttribute('role','status');form.append(feedback);
 const actions=document.createElement('div');actions.className='dialog-actions';
 const submit=el('button','حفظ التعديلات');submit.type='submit';submit.className='primary';
 const cancel=el('button','إلغاء');cancel.type='button';cancel.className='secondary';cancel.addEventListener('click',()=>dialog.close());
 actions.append(submit,cancel);form.append(actions);
 dialog.append(form);document.body.append(dialog);bindCommandKey(form);
 form.addEventListener('submit',async event=>{
  event.preventDefault();submit.disabled=true;submit.setAttribute('aria-busy','true');feedback.textContent='';
  try{
   const body={};
   for(const f of fields){const v=inputs[f.name].value.trim();body[f.name]=v===''?null:v;}
   await api.request('/suppliers/'+encodeURIComponent(supplier.id),{method:'PATCH',body,idempotencyKey:commandKey(form)});
   resetCommandKey(form);dialog.close();msg('تم تحديث بيانات المورد.');await load();
  }catch(error){feedback.textContent=error.message||'تعذر حفظ المورد.';submit.disabled=false;submit.removeAttribute('aria-busy');}
 });
 dialog.addEventListener('close',()=>dialog.remove());
 dialog.showModal();
}

const supplierStatusKeys=new Map();
function supplierStatusKey(id,isActive){
 const current=supplierStatusKeys.get(id);
 if(current&&current.isActive===isActive)return current.key;
 const generated=makeKey();supplierStatusKeys.set(id,{isActive,key:generated});return generated;
}

async function toggleSupplier(supplier,isActive,button){
 if(button?.disabled)return;
 const warning=isActive
  ?`سيتم تفعيل ${supplier.name}. هل تريد المتابعة؟`
  :`سيتم تعطيل ${supplier.name}. الفواتير والمستندات السابقة ستبقى محفوظة والمورد لن يصبح متاحاً للاستخدام الجديد. هل تريد المتابعة؟`;
 if(!(await confirmDialog(warning,{title:'تغيير حالة المورد'})))return;
 let succeeded=false;
 if(button){button.disabled=true;button.setAttribute('aria-busy','true');}
 try{
  await api.request('/suppliers/'+encodeURIComponent(supplier.id)+'/status',{method:'PATCH',body:{isActive},idempotencyKey:supplierStatusKey(supplier.id,isActive)});
  succeeded=true;supplierStatusKeys.delete(supplier.id);
  const label=isActive?'تم تفعيل المورد':'تم تعطيل المورد';
  msg(label+'.');
  try{await load();}
  catch{msg(label+' بنجاح، لكن تعذر تحديث السجل. استخدم زر التحديث لمراجعة الحالة.',true);}
 }catch(error){msg(error.message||'تعذر تغيير حالة المورد.',true);}
 finally{if(button){if(!succeeded&&button.isConnected)button.disabled=false;button.removeAttribute('aria-busy');}}
}

$('#refresh').addEventListener('click',async event=>{
 const button=event.currentTarget;if(button.disabled)return;
 button.disabled=true;button.setAttribute('aria-busy','true');
 try{await load();}catch(error){msg(error.message,true);}
 finally{button.disabled=false;button.removeAttribute('aria-busy');}
});

startWorkspace(load, { shell: 'admin' });
