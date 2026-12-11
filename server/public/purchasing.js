import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=s=>document.querySelector(s);
const state={suppliers:[],receipts:[],invoices:[],methods:[],payments:[],returns:[],returnableLines:[],currency:'YER',loading:false};
const makeKey=()=>globalThis.crypto?.randomUUID?.()||('purch-'+Date.now()+'-'+Math.random().toString(36).slice(2,12));
function msg(t,error=false){const e=$('#message');e.textContent=t;e.className='message visible'+(error?' error':'');}
function showLogin(t=''){$('#login-panel').hidden=false;$('#workspace').hidden=true;if(t)msg(t,true);}
function showWorkspace(){$('#login-panel').hidden=true;$('#workspace').hidden=false;}
function el(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function option(select,value,label){const o=el('option',label);o.value=value;select.append(o);}
async function load(){
 const [suppliers,receipts,invoices,methods,payments,returns]=await Promise.all([api.request('/suppliers'),api.request('/purchase-receipts'),api.request('/purchase-invoices'),api.request('/payment-methods'),api.request('/supplier-payments'),api.request('/supplier-returns')]);
 state.suppliers=suppliers.suppliers||[];state.receipts=receipts.receipts||[];state.invoices=invoices.invoices||[];state.methods=methods.paymentMethods||[];state.payments=payments.payments||[];state.returns=returns.returns||[];
 const ss=$('#supplier'),rs=$('#receipt');ss.replaceChildren();rs.replaceChildren();
 option(ss,'','اختر المورد');for(const x of state.suppliers)option(ss,x.id,x.code+' — '+x.name);
 option(rs,'','اختر سند الاستلام');for(const x of state.receipts)option(rs,x.id,x.receiptNumber+' — '+new Date(x.receivedAt).toLocaleDateString('ar'));
 const invoiceSelect=$('#payment-invoice');invoiceSelect.replaceChildren();option(invoiceSelect,'','اختر الفاتورة المستحقة');
 for(const x of state.invoices.filter(x=>BigInt(x.outstanding_minor)>0n))option(invoiceSelect,x.id,x.invoice_number+' — '+x.supplier_name+' — متبقي '+x.outstanding_minor+' '+x.currency_code);
 const returnInvoice=$('#return-invoice');returnInvoice.replaceChildren();option(returnInvoice,'','اختر فاتورة المورد');
 for(const x of state.invoices.filter(x=>BigInt(x.outstanding_minor)>0n))option(returnInvoice,x.id,x.invoice_number+' — '+x.supplier_name+' — متبقي '+x.outstanding_minor+' '+x.currency_code);
 const returnLine=$('#return-line');returnLine.replaceChildren();option(returnLine,'','اختر الفاتورة أولاً');
 const methodSelect=$('#payment-method');methodSelect.replaceChildren();option(methodSelect,'','اختر طريقة الدفع');
 for(const x of state.methods)option(methodSelect,x.id,(x.method_type==='cash'?'نقدي':'تحويل بنكي')+' — '+x.name);
 const body=$('#invoice-rows');body.replaceChildren();
 if(!state.invoices.length){const tr=el('tr','');const td=el('td','لا توجد فواتير موردين بعد.');td.colSpan=9;tr.append(td);body.append(tr);}
 else for(const x of state.invoices){const tr=document.createElement('tr');for(const v of [x.invoice_number,x.supplier_name,x.goods_receipt_id,x.invoice_date,x.total_minor+' '+x.currency_code,x.paid_minor+' '+x.currency_code,x.returned_minor+' '+x.currency_code,x.outstanding_minor+' '+x.currency_code,x.status==='posted'?'مرحّلة':'مسودة'])tr.append(el('td',v));body.append(tr);}
 const paymentBody=$('#payment-rows');paymentBody.replaceChildren();
 if(!state.payments.length){const tr=el('tr','');const td=el('td','لا توجد دفعات موردين بعد.');td.colSpan=6;tr.append(td);paymentBody.append(tr);}
 else for(const x of state.payments){const tr=document.createElement('tr');for(const v of [x.supplier_name,new Date(x.paid_at).toLocaleString('ar'),x.payment_method==='cash'?'نقدي':'تحويل بنكي',x.amount_minor+' '+x.currency_code,x.external_reference||'—',x.status==='posted'?'مرحّلة':'قيد المعالجة'])tr.append(el('td',v));paymentBody.append(tr);}
 syncPaymentFields();

 const returnBody=$('#return-rows');returnBody.replaceChildren();
 if(!state.returns.length){const tr=el('tr','');const td=el('td','لا توجد مردودات موردين بعد.');td.colSpan=7;tr.append(td);returnBody.append(tr);}
 else for(const x of state.returns){const tr=document.createElement('tr');for(const v of [x.return_number,x.supplier_name,x.invoice_number,x.return_date,x.total_minor+' '+x.currency_code,x.reason,x.status==='posted'?'مرحّل':'قيد المعالجة'])tr.append(el('td',v));returnBody.append(tr);}

}
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button');b.disabled=true;
 try{await api.login($('#identifier').value.trim(),$('#password').value);const s=await api.session();if(!s?.authenticated)throw new Error('تعذر إنشاء جلسة.');showWorkspace();await load();msg('تم تسجيل الدخول.');}
 catch(err){showLogin(err.message||'تعذر تسجيل الدخول.');}finally{b.disabled=false;}});
$('#supplier-form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button');b.disabled=true;
 try{const supplier=await api.request('/suppliers',{method:'POST',idempotencyKey:makeKey(),body:{
 code:$('#supplier-code').value.trim(),name:$('#supplier-name').value.trim(),phone:$('#supplier-phone').value.trim()||null,
 email:$('#supplier-email').value.trim()||null,taxNumber:$('#supplier-tax').value.trim()||null,address:$('#supplier-address').value.trim()||null}});
 e.currentTarget.reset();await load();msg('تم حفظ المورد: '+supplier.supplier.name);}
 catch(err){msg(err.message||'تعذر حفظ المورد.',true);}finally{b.disabled=false;}});
$('#invoice-form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button');b.disabled=true;
 try{const result=await api.request('/purchase-invoices',{method:'POST',idempotencyKey:makeKey(),body:{
 supplierId:$('#supplier').value,goodsReceiptId:$('#receipt').value,invoiceNumber:$('#invoice-number').value.trim(),
 invoiceDate:$('#invoice-date').value,dueDate:$('#due-date').value||null,currencyCode:$('#currency').value}});
 e.currentTarget.reset();$('#currency').value=state.currency;await load();msg('تم ترحيل فاتورة المورد. القيمة: '+result.invoice.totalMinor+' '+result.invoice.currencyCode+'. تم تسجيلها في ذمم الموردين.');}
 catch(err){msg(err.message||'تعذر ترحيل الفاتورة.',true);}finally{b.disabled=false;}});

function syncPaymentFields(){
 const method=state.methods.find(x=>x.id===$('#payment-method').value);
 $('#cash-shift-field').hidden=!method||!method.requiresCashShift;
 $('#external-reference-field').hidden=!method||!method.requiresExternalReference;
}
$('#payment-method').addEventListener('change',syncPaymentFields);
$('#supplier-payment-form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button');b.disabled=true;
 try{const method=state.methods.find(x=>x.id===$('#payment-method').value);
 const body={paymentMethodId:$('#payment-method').value,amountMinor:$('#payment-amount').value.trim(),
 allocations:[{invoiceId:$('#payment-invoice').value,amountMinor:$('#payment-amount').value.trim()}]};
 if(method?.requiresCashShift)body.cashShiftId=$('#cash-shift-id').value.trim();
 if(method?.requiresExternalReference)body.externalReference=$('#payment-reference').value.trim();
 const result=await api.request('/supplier-payments',{method:'POST',idempotencyKey:makeKey(),body});
 e.currentTarget.reset();syncPaymentFields();await load();msg('تم ترحيل دفعة المورد بقيمة '+result.payment.amountMinor+' '+result.payment.currencyCode+'.');
 }catch(err){msg(err.message||'تعذر ترحيل دفعة المورد.',true);}finally{b.disabled=false;}});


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
$('#supplier-return-form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button');b.disabled=true;
 try{const [receiptLineId,locationId]=$('#return-line').value.split('|');
 const result=await api.request('/supplier-returns',{method:'POST',idempotencyKey:makeKey(),body:{
  invoiceId:$('#return-invoice').value,returnNumber:$('#return-number').value.trim(),returnDate:$('#return-date').value,
  reason:$('#return-reason').value.trim(),lines:[{receiptLineId,locationId,quantityBase:$('#return-quantity').value.trim()}]}});
 e.currentTarget.reset();state.returnableLines=[];await load();msg('تم ترحيل مردود المورد بقيمة '+result.supplierReturn.totalMinor+' '+result.supplierReturn.currencyCode+'. تم تحديث المخزون وذمم الموردين.');
 }catch(err){msg(err.message||'تعذر ترحيل مردود المورد.',true);}finally{b.disabled=false;}});

$('#refresh').addEventListener('click',()=>load().catch(e=>msg(e.message,true)));
$('#logout').addEventListener('click',async()=>{try{await api.logout();showLogin('تم تسجيل الخروج.');}catch(e){msg(e.message,true);}});
(async()=>{try{const s=await api.session();if(s?.authenticated){showWorkspace();await load();}}catch{showLogin();}})();
