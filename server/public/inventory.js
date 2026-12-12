import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=s=>document.querySelector(s);
const state={user:null,branchId:null,balances:[],batches:[],locations:[],tab:'balances'};
function idempotencyKey(){return globalThis.crypto?.randomUUID?.()||('inv-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2));}
function option(value,label){return '<option value="'+esc(value)+'">'+esc(label)+'</option>';}
function fillSelect(node,items,placeholder){
 node.innerHTML=option('',placeholder)+items.join('');
 node.value='';
}
function commandKey(form){if(!form.dataset.idempotencyKey)form.dataset.idempotencyKey=idempotencyKey();return form.dataset.idempotencyKey;}
function resetCommandKey(form){delete form.dataset.idempotencyKey;}
function renderCommands(){
 const sources=state.balances.filter(r=>BigInt(r.available_base)>0n);
 fillSelect($('#transfer-source'),sources.map(r=>option([r.batch_id,r.product_id,r.location_id].join('|'),r.product_name+' • '+r.batch_number+' • '+r.location_name+' • متاح '+fmt(r.available_base))),'اختر الرصيد المصدر');
 fillSelect($('#transfer-destination'),state.locations.filter(l=>l.isActive).map(l=>option(l.id,l.name+' ('+l.code+')')),'اختر الموقع المستلم');
 fillSelect($('#adjust-batch'),state.batches.map(b=>option(b.id,b.product_name+' • '+b.batch_number+' • '+b.status)),'اختر الدفعة');
 fillSelect($('#adjust-location'),state.locations.filter(l=>l.isActive).map(l=>option(l.id,l.name+' ('+l.code+')')),'اختر الموقع');
}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function msg(t,e=false){const n=$('#message');n.textContent=t;n.className='message visible'+(e?' error':'');}
function login(t=''){$('#login-panel').hidden=false;$('#workspace').hidden=true;if(t)msg(t,true);}
function workspace(){$('#login-panel').hidden=true;$('#workspace').hidden=false;}
function fmt(v){try{return BigInt(v??0).toLocaleString('en-US');}catch{return String(v??'0');}}
function statusPill(row){
 if(row.is_expired)return '<span class="pill danger">منتهي</span>';
 if(row.status==='blocked'||row.batch_status==='blocked')return '<span class="pill warning">محظور</span>';
 if(row.status==='quarantined'||row.batch_status==='quarantined')return '<span class="pill warning">حجر</span>';
 return '<span class="pill">نشط</span>';
}
function filtered(rows){const q=$('#search').value.trim().toLocaleLowerCase();if(!q)return rows;return rows.filter(r=>[r.sku,r.product_name,r.batch_number,r.location_name,r.location_code].some(v=>String(v??'').toLocaleLowerCase().includes(q)));}
function render(){
 const balances=state.balances,batches=state.batches;
 const expired=batches.filter(r=>r.is_expired).length;
 $('#summary').innerHTML=`<div class="summary-card"><small>سجلات أرصدة المخزون</small><strong>${fmt(balances.length)}</strong></div><div class="summary-card"><small>عدد الدفعات</small><strong>${fmt(batches.length)}</strong></div><div class="summary-card"><small>دفعات منتهية</small><strong>${fmt(expired)}</strong></div>`;
 document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===state.tab)));
 const isBalance=state.tab==='balances',rows=filtered(isBalance?balances:batches);
 $('#table-title').textContent=isBalance?'الأرصدة حسب الموقع والدفعة':'سجل الدفعات';
 $('#row-count').textContent=rows.length+' سجل';
 $('#table-head').innerHTML=isBalance?'<tr><th>الصنف</th><th>SKU</th><th>الموقع</th><th>الدفعة</th><th>الصلاحية</th><th>الحالة</th><th>الرصيد</th><th>المحجوز</th><th>المتاح</th></tr>':'<tr><th>الصنف</th><th>SKU</th><th>رقم الدفعة</th><th>تاريخ الصلاحية</th><th>تاريخ الاستلام</th><th>الحالة</th><th>الرصيد</th><th>المحجوز</th><th>المتاح</th></tr>';
 $('#table-body').innerHTML=rows.length?rows.map(r=>isBalance?`<tr><td>${esc(r.product_name)}</td><td>${esc(r.sku)}</td><td>${esc(r.location_name)} (${esc(r.location_code)})</td><td>${esc(r.batch_number)}</td><td>${esc(r.expiry_date||'—')}</td><td>${statusPill(r)}</td><td class="quantity">${fmt(r.on_hand_base)}</td><td class="quantity">${fmt(r.reserved_base)}</td><td class="quantity">${fmt(r.available_base)}</td></tr>`:`<tr><td>${esc(r.product_name)}</td><td>${esc(r.sku)}</td><td>${esc(r.batch_number)}</td><td>${esc(r.expiry_date||'—')}</td><td>${esc(r.received_at||'—')}</td><td>${statusPill(r)}</td><td class="quantity">${fmt(r.on_hand_base)}</td><td class="quantity">${fmt(r.reserved_base)}</td><td class="quantity">${fmt(r.available_base)}</td></tr>`).join(''):'<tr><td colspan="9" class="empty">لا توجد سجلات مطابقة.</td></tr>';
 renderCommands();
}
async function load(){
 const [b,bt,l]=await Promise.all([api.request('/inventory/balances'),api.request('/inventory/batches'),api.request('/inventory/locations')]);
 state.branchId=b.branchId;state.balances=b.balances||[];state.batches=bt.batches||[];state.locations=l.locations||[];
 $('#branch-label').textContent='الفرع النشط: '+state.branchId+' • المواقع: '+state.locations.length;
 render();
}
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const d=new FormData(e.currentTarget),button=e.currentTarget.querySelector('button');button.disabled=true;try{await api.login(String(d.get('identifier')||'').trim(),String(d.get('password')||''));const session=await api.session();if(!session?.authenticated||!session.user)throw new Error('تعذر إنشاء جلسة دخول.');state.user=session.user;workspace();await load();}catch(err){login(err.message||'تعذر تسجيل الدخول.');}finally{button.disabled=false;}});
$('#refresh').addEventListener('click',()=>load().catch(e=>msg(e.message,true)));
$('#logout').addEventListener('click',async()=>{try{await api.logout();state.user=null;state.balances=[];state.batches=[];login('تم تسجيل الخروج.');}catch(e){msg(e.message,true);}});
$('#search').addEventListener('input',render);
for(const form of document.querySelectorAll('.action-form'))form.addEventListener('input',()=>resetCommandKey(form));
$('#transfer-form').addEventListener('submit',async e=>{
 e.preventDefault();const form=e.currentTarget,button=form.querySelector('button[type="submit"]');
 const source=$('#transfer-source').value.split('|');
 if(source.length!==3||!source[0]){msg('اختر رصيداً مصدراً صالحاً.',true);return;}
 const body={batchId:source[0],productId:source[1],fromLocationId:source[2],
  toLocationId:$('#transfer-destination').value,quantityBase:$('#transfer-quantity').value,
  reason:$('#transfer-reason').value.trim()};
 button.disabled=true;
 try{const result=await api.request('/inventory/transfers',{method:'POST',body,idempotencyKey:commandKey(form)});
  resetCommandKey(form);form.reset();msg('تم تسجيل التحويل بنجاح. رقم الحركة: '+result.movement.id);await load();
 }catch(err){msg(err.message||'تعذر تنفيذ التحويل.',true);}
 finally{button.disabled=false;}
});
$('#adjust-form').addEventListener('submit',async e=>{
 e.preventDefault();const form=e.currentTarget,button=form.querySelector('button[type="submit"]');
 const batch=state.batches.find(b=>b.id===$('#adjust-batch').value);
 if(!batch){msg('اختر دفعة صالحة.',true);return;}
 const body={batchId:batch.id,productId:batch.product_id,locationId:$('#adjust-location').value,
  direction:$('#adjust-direction').value,quantityBase:$('#adjust-quantity').value,reason:$('#adjust-reason').value.trim()};
 button.disabled=true;
 try{const result=await api.request('/inventory/adjustments',{method:'POST',body,idempotencyKey:commandKey(form)});
  resetCommandKey(form);form.reset();msg('تم تسجيل التسوية بنجاح. رقم الحركة: '+result.movement.id);await load();
 }catch(err){msg(err.message||'تعذر تسجيل التسوية.',true);}
 finally{button.disabled=false;}
});
document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{state.tab=b.dataset.tab;render();}));
(async()=>{try{const s=await api.session();if(s?.authenticated&&s.user){state.user=s.user;workspace();await load();}}catch{login();}})();
