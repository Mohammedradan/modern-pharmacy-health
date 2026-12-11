import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=s=>document.querySelector(s);
const state={suppliers:[],receipts:[],currency:'YER',loading:false};
const makeKey=()=>globalThis.crypto?.randomUUID?.()||('purch-'+Date.now()+'-'+Math.random().toString(36).slice(2,12));
function msg(t,error=false){const e=$('#message');e.textContent=t;e.className='message visible'+(error?' error':'');}
function showLogin(t=''){$('#login-panel').hidden=false;$('#workspace').hidden=true;if(t)msg(t,true);}
function showWorkspace(){$('#login-panel').hidden=true;$('#workspace').hidden=false;}
function el(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function option(select,value,label){const o=el('option',label);o.value=value;select.append(o);}
async function load(){
 const [suppliers,receipts,invoices]=await Promise.all([api.request('/suppliers'),api.request('/purchase-receipts'),api.request('/purchase-invoices')]);
 state.suppliers=suppliers.suppliers||[];state.receipts=receipts.receipts||[];
 const ss=$('#supplier'),rs=$('#receipt');ss.replaceChildren();rs.replaceChildren();
 option(ss,'','اختر المورد');for(const x of state.suppliers)option(ss,x.id,x.code+' — '+x.name);
 option(rs,'','اختر سند الاستلام');for(const x of state.receipts)option(rs,x.id,x.receiptNumber+' — '+new Date(x.receivedAt).toLocaleDateString('ar'));
 const body=$('#invoice-rows');body.replaceChildren();
 if(!invoices.invoices?.length){const tr=el('tr','');const td=el('td','لا توجد فواتير موردين بعد.');td.colSpan=6;tr.append(td);body.append(tr);}
 else for(const x of invoices.invoices){const tr=document.createElement('tr');for(const v of [x.invoice_number,x.supplier_name,x.goods_receipt_id,x.invoice_date,x.total_minor+' '+x.currency_code,x.status==='posted'?'مرحّلة':'مسودة'])tr.append(el('td',v));body.append(tr);}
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
$('#refresh').addEventListener('click',()=>load().catch(e=>msg(e.message,true)));
$('#logout').addEventListener('click',async()=>{try{await api.logout();showLogin('تم تسجيل الخروج.');}catch(e){msg(e.message,true);}});
(async()=>{try{const s=await api.session();if(s?.authenticated){showWorkspace();await load();}}catch{showLogin();}})();
