import { api, confirmDialog, currencyName, startWorkspace } from './platform-shell.js';

const $=s=>document.querySelector(s);
const state={products:[],categories:new Map(),units:new Map(),categoryRows:[],unitRows:[],currencies:[],search:'',afterSku:null,hasMore:false,loading:false,detailLoading:false,detail:null,branchId:null,permissions:[],statusKeys:new Map()};
function idempotencyKey(){return globalThis.crypto?.randomUUID?.()||('catalog-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2));}
function commandKey(form,payload){
 const sig=payload===undefined?'':JSON.stringify(payload);
 if(!form.dataset.idempotencyKey||(payload!==undefined&&form.dataset.idempotencySig!==sig)){
  form.dataset.idempotencyKey=idempotencyKey();form.dataset.idempotencySig=sig;delete form.dataset.effectiveAt;
 }
 return form.dataset.idempotencyKey;
}
function commandEffectiveAt(form){
 if(!form.dataset.effectiveAt)form.dataset.effectiveAt=new Date().toISOString();
 return form.dataset.effectiveAt;
}
function resetCommandKey(form){delete form.dataset.idempotencyKey;delete form.dataset.idempotencySig;delete form.dataset.effectiveAt;}
function statusCommandKey(kind,id,isActive){
 const slot=kind+':'+id,current=state.statusKeys.get(slot);
 if(current&&current.isActive===isActive)return current.key;
 const generated=idempotencyKey();state.statusKeys.set(slot,{isActive,key:generated});return generated;
}
function clearStatusCommandKey(kind,id){state.statusKeys.delete(kind+':'+id);}
async function refreshAfter(okMessage,partialMessage,task){msg(okMessage);try{await task();}catch{msg(partialMessage,true);}}
function option(value,label){return '<option value="'+esc(value)+'">'+esc(label)+'</option>';}
function fillSelect(node,items,placeholder){node.innerHTML=option('',placeholder)+items.join('');node.value='';}
function fillCatalogOptions(){
 const categories=state.categoryRows.filter(isActiveRow).map(x=>option(x.id,x.name));
 fillSelect($('#create-category'),categories,'بدون تصنيف');
 fillSelect($('#edit-category'),categories,'بدون تصنيف');
 fillSelect($('#create-unit'),state.unitRows.filter(isActiveRow).map(x=>option(x.id,x.name+(x.symbol?' ('+x.symbol+')':''))),'اختر الوحدة الأساسية');
}
function isActiveRow(x){return x.isActive===undefined||x.isActive===1||x.isActive===true;}
function renderTaxonomy(){
 fillSelect($('#category-parent'),state.categoryRows.filter(isActiveRow).map(x=>option(x.id,x.name)),'بدون تصنيف أب');
 const rowClass=x=>isActiveRow(x)?'':' is-inactive';
 $('#category-list').innerHTML=state.categoryRows.length?[...state.categoryRows].sort((a,b)=>(isActiveRow(a)?0:1)-(isActiveRow(b)?0:1)).map(x=>{
  const active=isActiveRow(x);
  return `<article class="taxonomy-item${rowClass(x)}" data-category-id="${esc(x.id)}">
   <div><strong>${esc(x.name)}${active?'':' <i class="pill off">معطّل</i>'}</strong><small>${esc(x.code)} · ${esc(tracking[x.trackingPolicy]||x.trackingPolicy)}</small></div>
   ${active?`<form class="taxonomy-edit-form" data-kind="category" data-id="${esc(x.id)}">
    <input name="name" aria-label="اسم التصنيف" maxlength="128" value="${esc(x.name)}" required>
    <select name="trackingPolicy" aria-label="سياسة تتبع التصنيف">
     <option value="not_tracked" ${x.trackingPolicy==='not_tracked'?'selected':''}>غير متتبع</option>
     <option value="batch_required_only" ${x.trackingPolicy==='batch_required_only'?'selected':''}>دفعة إلزامية</option>
     <option value="batch_expiry_required" ${x.trackingPolicy==='batch_expiry_required'?'selected':''}>دفعة وصلاحية</option>
    </select><button class="secondary" type="submit">حفظ</button>
    <button class="danger" type="button" data-action="deactivate-category" data-id="${esc(x.id)}">تعطيل</button>
   </form>`:`<div class="taxonomy-edit-form"><button class="secondary" type="button" data-action="reactivate-category" data-id="${esc(x.id)}">تفعيل التصنيف</button></div>`}
  </article>`;
 }).join(''):'<p class="empty with-icon">لا توجد تصنيفات</p>';
 $('#unit-list').innerHTML=state.unitRows.length?[...state.unitRows].sort((a,b)=>(isActiveRow(a)?0:1)-(isActiveRow(b)?0:1)).map(x=>{
  const active=isActiveRow(x);
  return `<article class="taxonomy-item${rowClass(x)}" data-unit-id="${esc(x.id)}">
   <div><strong>${esc(x.name)}${active?'':' <i class="pill off">معطّل</i>'}</strong><small>${esc(x.code)} · ${x.precisionPolicy==='decimal'?'<i class="pill precision">كسري</i>':'<i class="pill precision">صحيح</i>'}${x.symbol?' · '+esc(x.symbol):''}</small></div>
   ${active?`<form class="taxonomy-edit-form" data-kind="unit" data-id="${esc(x.id)}">
    <input name="name" aria-label="اسم الوحدة" maxlength="128" value="${esc(x.name)}" required>
    <input name="symbol" aria-label="رمز الوحدة" maxlength="24" value="${esc(x.symbol||'')}">
    <button class="secondary" type="submit">حفظ</button>
    <button class="danger" type="button" data-action="deactivate-unit" data-id="${esc(x.id)}">تعطيل</button>
   </form>`:`<div class="taxonomy-edit-form"><button class="secondary" type="button" data-action="reactivate-unit" data-id="${esc(x.id)}">تفعيل الوحدة</button></div>`}
  </article>`;
 }).join(''):'<p class="empty with-icon">لا توجد وحدات</p>';
}
async function refreshTaxonomy(){
 const [categories,units]=await Promise.all([api.request('/catalog/categories?includeInactive=true'),api.request('/catalog/units?includeInactive=true')]);
 state.categoryRows=categories.categories||[];state.unitRows=units.units||[];
 state.categories=new Map(state.categoryRows.filter(isActiveRow).map(x=>[x.id,x.name]));
 state.units=new Map(state.unitRows.filter(isActiveRow).map(x=>[x.id,x.name+(x.symbol?' ('+x.symbol+')':'')]));
 fillCatalogOptions();renderTaxonomy();
}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function msg(t,e=false){const n=$('#message');n.textContent=t;n.className='message visible'+(e?' error':'');}
const tracking={not_tracked:'غير متتبع بالدفعات',batch_required_only:'يتطلب رقم دفعة',batch_expiry_required:'دفعة مع تاريخ صلاحية'};
function formatMinor(value,scale){
 const n=BigInt(value),digits=Number(scale),divisor=10n**BigInt(digits),whole=n/divisor;
 if(!digits)return whole.toLocaleString('en-US');
 const fraction=(n%divisor).toString().padStart(digits,'0').replace(/0+$/,'');
 return whole.toLocaleString('en-US')+(fraction?'.'+fraction:'');
}
async function showProductDetail(productId,rethrow=false){
 if(state.detailLoading)return;state.detailLoading=true;const panel=$('#product-detail');
 panel.hidden=false;$('#detail-name').textContent='جارٍ تحميل التفاصيل…';$('#detail-summary').textContent='';$('#detail-barcodes').textContent='';$('#detail-prices').innerHTML='<tr><td colspan="4">جارٍ التحميل…</td></tr>';
 try{
  const data=await api.request('/catalog/products/'+encodeURIComponent(productId));
  const p=data.product,unitNames=new Map((data.units||[]).map(u=>[u.id,u.name+(u.symbol?' ('+u.symbol+')':'')])),unitNamesById=new Map((data.units||[]).map(u=>[u.unitId,u.name+(u.symbol?' ('+u.symbol+')':'')]));
  state.detail=p;state.branchId=data.branchId;state.currencies=data.currencies||[];
  for(const id of ['#product-edit-form','#product-unit-form','#barcode-form','#branch-price-form','#wholesale-price-form'])resetCommandKey($(id));
  const statusButton=$('#product-status-button');
  statusButton.disabled=false;
  statusButton.hidden=!p.canManageLifecycle;
  statusButton.textContent=p.isActive?'أرشفة الصنف':'إعادة تفعيل الصنف';
  statusButton.className=p.isActive?'danger':'secondary';
  const editButton=$('#product-edit-focus');
  const canEdit=Boolean(state.permissions.includes('catalog.product.manage')&&p.isActive);
  editButton.hidden=!canEdit;
  $('.detail-admin').hidden=!p.isActive;
  const editBlock=$('#detail-edit-admin');
  if(editBlock)editBlock.hidden=!canEdit;
  $('#edit-sku').value=p.sku;$('#edit-name').value=p.name;$('#edit-generic').value=p.genericName||'';
  $('#edit-category').value=p.categoryId||'';$('#edit-tracking').value=p.trackingPolicy;
  const baseUnit=(data.units||[]).find(u=>u.unitId===p.baseUnitId||u.unitId===p.base_unit_id);
  $('#edit-baseunit').value=baseUnit?(baseUnit.name+(baseUnit.symbol?' ('+baseUnit.symbol+')':'')):(state.units.get(p.baseUnitId)||'');
  // The edit dropdown may keep the current archived category visible so it is not silently cleared.
  const editOptions=state.categoryRows.filter(x=>isActiveRow(x)||x.id===p.categoryId).map(x=>option(x.id,isActiveRow(x)?x.name:x.name+' (معطّل)'));
  fillSelect($('#edit-category'),editOptions,'بدون تصنيف');
  $('#edit-category').value=p.categoryId||'';
  const locked=Boolean(p.hasInventoryHistory);
  $('#edit-sku').disabled=locked;
  $('#edit-tracking').disabled=locked;
  const lockNote=$('#edit-lock-note');
  if(locked){
   lockNote.hidden=false;
   lockNote.textContent='هذا الصنف يمتلك حركات مخزنية مسجّلة؛ رمز الصنف وسياسة تتبّع المخزون مقفّلان للحفاظ على صحة الأرصدة والحركات.';
  }else{
   lockNote.hidden=true;lockNote.textContent='';
  }
  $('#edit-splittable').checked=Boolean(p.isSplittable);$('#edit-prescription').checked=Boolean(p.requiresPrescription);
  const currentUnits=(data.units||[]).filter(u=>!u.validTo);
  fillSelect($('#conversion-unit'),state.unitRows.filter(u=>isActiveRow(u)&&u.id!==p.baseUnitId).map(u=>option(u.id,u.name+(u.symbol?' ('+u.symbol+')':''))),'اختر وحدة بديلة');
  $('#detail-unit-versions').innerHTML=(data.units||[]).length?(data.units||[]).map(u=>'<div class="unit-version-item"><strong>'+esc(unitNamesById.get(u.unitId)||u.code)+'</strong><span>التحويل: '+esc(u.toBaseNumerator)+' / '+esc(u.toBaseDenominator)+'</span><span>الإصدار '+esc(u.versionNo)+'</span><span>'+(u.validTo?'منتهي':'ساري')+'</span><span>'+(u.canPurchase?'شراء':'')+(u.canPurchase&&u.canSell?' · ':'')+(u.canSell?'بيع':'')+'</span><small>'+esc(u.validFrom)+(u.validTo?' — '+esc(u.validTo):'')+'</small></div>').join(''):'<p class="muted">لا توجد تحويلات وحدات.</p>';
    fillSelect($('#barcode-unit'),currentUnits.map(u=>option(u.id,unitNames.get(u.id)||u.code)),'اختر الوحدة');
  fillSelect($('#price-unit'),currentUnits.map(u=>option(u.id,unitNames.get(u.id)||u.code)),'اختر الوحدة');
  fillSelect($('#price-currency'),state.currencies.map(x=>option(x.code,x.name+' ('+x.code+')')),'اختر العملة');
  fillSelect($('#wholesale-unit'),currentUnits.map(u=>option(u.id,unitNames.get(u.id)||u.code)),'اختر الوحدة');
  fillSelect($('#wholesale-currency'),state.currencies.map(x=>option(x.code,x.name+' ('+x.code+')')),'اختر العملة');
  $('#detail-name').textContent=p.name;$('#detail-sku').textContent='رمز الصنف: '+p.sku;
  $('#detail-summary').innerHTML='<div><span>الاسم العلمي</span><strong>'+esc(p.genericName||'—')+'</strong></div>'+
   '<div><span>الوحدة الأساسية</span><strong>'+esc(unitNamesById.get(p.baseUnitId)||p.baseUnitId)+'</strong></div>'+
   '<div><span>سياسة التتبع</span><strong>'+esc(tracking[p.trackingPolicy]||p.trackingPolicy)+'</strong></div>'+
   '<div><span>الوصفة الطبية</span><strong>'+(p.requiresPrescription?'مطلوبة قبل قبول الطلب':'غير مطلوبة')+'</strong></div>'+
   '<div><span>الحالة</span><strong>'+ (p.isActive?'نشط':'موقوف')+'</strong></div>';
  const bars=(data.barcodes||[]).filter(b=>!b.validTo);
  $('#detail-barcodes').innerHTML=bars.length?bars.map(b=>'<div class="detail-list-item"><strong>'+esc(b.code)+'</strong><span>'+esc(unitNames.get(b.productUnitId)||'وحدة غير معروفة')+'</span>'+(b.isPrimary?'<i class="pill">رئيسي</i>':'')+'</div>').join(''):'<p class="muted">لا يوجد باركود ساري لهذا الصنف.</p>';
  const priceRows=(data.prices||[]).map(p=>'<tr><td>'+esc(p.unitName)+'</td><td class="price-value">'+esc(formatMinor(p.amountMinor,p.minorUnitScale))+'</td><td>'+esc(currencyName(p.currencyCode))+'</td><td>'+ (p.source==='branch'?'سعر خاص بالفرع':'السعر العام')+'</td></tr>');
  for(const p of (data.wholesalePrices||[])) priceRows.push('<tr><td>'+esc(p.unitName)+'</td><td class="price-value">'+esc(formatMinor(p.amountMinor,p.minorUnitScale))+'</td><td>'+esc(currencyName(p.currencyCode))+'</td><td>سعر الجملة للشركاء</td></tr>');
  $('#detail-prices').innerHTML=priceRows.length?priceRows.join(''):'<tr><td colspan="4" class="empty">لا يوجد سعر ساري حالياً.</td></tr>';
  panel.scrollIntoView({behavior:'smooth',block:'start'});
 }catch(e){panel.hidden=true;if(rethrow)throw e;msg(e.message||'تعذر تحميل تفاصيل الصنف.',true);}
 finally{state.detailLoading=false;}
}
function render(){
 $('#count').textContent=state.products.length+' صنف';
 $('#products').innerHTML=state.products.length?state.products.map(p=>{
  const category=state.categories.get(p.categoryId)||'—',unit=state.units.get(p.baseUnitId)||p.baseUnitId;
  const canEdit=p.isActive&&state.permissions.includes('catalog.product.manage');
  const canArchive=state.permissions.includes('catalog.product.archive');
  return `<article class="product-card"><h2>${esc(p.name)}</h2><div class="sku">رمز الصنف: ${esc(p.sku)}</div>
   <div class="product-meta"><span>الاسم العلمي</span><span>${esc(p.genericName||'—')}</span><span>التصنيف</span><span>${esc(category)}</span>
   <span>الوحدة الأساسية</span><span>${esc(unit)}</span><span>تتبع المخزون</span><span>${esc(tracking[p.trackingPolicy]||p.trackingPolicy)}</span><span>الوصفة الطبية</span><span>${p.requiresPrescription?'مطلوبة':'غير مطلوبة'}</span>
   <span>الحالة</span><span><i class="pill ${p.isActive?'':'off'}">${p.isActive?'نشط':'موقوف'}</i></span></div>
   <div class="card-actions">
   ${canEdit?`<button class="secondary edit-button" type="button" data-edit-product-id="${esc(p.id)}">تعديل</button>`:''}
   ${canArchive?`<button class="${p.isActive?'danger':'secondary'} status-button" type="button" data-status-product-id="${esc(p.id)}" data-status-active="${p.isActive?'1':'0'}">${p.isActive?'أرشفة الصنف':'تفعيل الصنف'}</button>`:''}
   </div>
   <button class="secondary detail-button" type="button" data-product-id="${esc(p.id)}">عرض الباركود والأسعار والتفاصيل</button></article>`;
 }).join(''):'<div class="empty with-icon">لا توجد أصناف مطابقة</div>';
 $('#more').hidden=!state.hasMore;
}
async function load(reset=true,rethrow=false){
 if(state.loading)return;state.loading=true;
 if(reset){state.products=[];state.afterSku=null;}
 try{
  const q=new URLSearchParams({limit:'100'});if(state.search)q.set('search',state.search);if(state.afterSku)q.set('afterSku',state.afterSku);
  const data=await api.request('/catalog/products?'+q.toString());
  state.products=reset?(data.products||[]):state.products.concat(data.products||[]);
  state.afterSku=data.products?.length?data.products[data.products.length-1].sku:null;
  state.hasMore=(data.products||[]).length===100;
  render();
 }catch(e){if(rethrow)throw e;msg(e.message||'تعذر تحميل الأصناف.',true);}
 finally{state.loading=false;}
}
async function initialize(user){
 state.permissions=user?.permissions||[];
 await refreshTaxonomy();await load(true);
 if(user?.permissions?.includes('storefront.manage')) await loadStorefrontBranches();
}
async function loadStorefrontBranches(){
 const data=await api.request('/branches'), branches=(data.branches||[]).filter(b=>b.canManageStorefront); const select=$('#store-branch');select.replaceChildren();
 for(const branch of branches)select.add(new Option(branch.name,branch.id));
 if(!branches.length){$('#store-products').textContent='لا توجد فروع لديك صلاحية إدارة متجرها.';return;}
 state.storeBranch=branches[0].id;select.value=state.storeBranch;await loadStorefront();
}
async function loadStorefront(){
 if(!state.storeBranch)return;const data=await api.request('/branches/'+encodeURIComponent(state.storeBranch)+'/storefront');
 $('#store-enabled').checked=data.settings.isEnabled;$('#store-pickup').checked=data.settings.allowPickup;$('#store-delivery').checked=data.settings.allowDelivery;
 $('#store-pharmacy-name').value=data.settings.pharmacyDisplayName||'';$('#store-pharmacy-phone').value=data.settings.pharmacyPhone||'';$('#store-whatsapp-phone').value=data.settings.whatsappPhone||'';$('#store-whatsapp-url').value=data.settings.whatsappUrl||'';$('#store-demo-banner').checked=data.settings.showDemoBanner!==false;
 const root=$('#store-products');root.replaceChildren();
 for(const product of data.products||[]){const row=document.createElement('div');row.className='store-product-row';const title=document.createElement('span');title.textContent=product.name+(product.genericName?' · '+product.genericName:'');const status=document.createElement('span');status.className='muted';status.textContent=product.isActive?'متاح في الكتالوج':'مؤرشف';const label=document.createElement('label');label.className='check-label';const input=document.createElement('input');input.type='checkbox';input.checked=product.isVisible;input.disabled=!product.isActive;input.setAttribute('aria-label',(product.isVisible?'إخفاء ':'إظهار ')+product.name);input.addEventListener('change',async()=>{input.disabled=true;try{await api.request('/branches/'+encodeURIComponent(state.storeBranch)+'/storefront/products/'+encodeURIComponent(product.id),{method:'PATCH',body:{isVisible:input.checked}});show('تم تحديث ظهور المنتج في المتجر.');}catch(error){input.checked=!input.checked;show(error.message||'تعذر تحديث المنتج.',true);}finally{input.disabled=false;}});label.append(input,product.isVisible?'ظاهر في المتجر':'عرض في المتجر');row.append(title,status,label);root.append(row);}
}
function show(text,error=false){const n=$('#message');n.textContent=text;n.className='message visible'+(error?' error':'');setTimeout(()=>n.className='message',4000);}
$('#store-branch').addEventListener('change',e=>{state.storeBranch=e.target.value;loadStorefront().catch(err=>show(err.message,true));});
$('#save-store-settings').addEventListener('click',async e=>{const b=e.currentTarget;b.disabled=true;b.setAttribute('aria-busy','true');try{await api.request('/branches/'+encodeURIComponent(state.storeBranch)+'/storefront',{method:'PATCH',body:{isEnabled:$('#store-enabled').checked,allowPickup:$('#store-pickup').checked,allowDelivery:$('#store-delivery').checked,pharmacyDisplayName:$('#store-pharmacy-name').value.trim(),pharmacyPhone:$('#store-pharmacy-phone').value.trim(),whatsappPhone:$('#store-whatsapp-phone').value.trim(),whatsappUrl:$('#store-whatsapp-url').value.trim(),showDemoBanner:$('#store-demo-banner').checked}});show('تم حفظ إعدادات المتجر.');}catch(err){show(err.message||'تعذر حفظ إعدادات المتجر.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}});
let searchTimer=null;
$('#search').addEventListener('input',e=>{state.search=e.target.value.trim();clearTimeout(searchTimer);searchTimer=setTimeout(()=>load(true),250);});
$('#more').addEventListener('click',()=>load(false));
$('#category-create-form').addEventListener('submit',async e=>{
 e.preventDefault();const f=e.currentTarget,b=f.querySelector('button[type="submit"]');b.disabled=true;b.setAttribute('aria-busy','true');
 const body={code:$('#category-code').value.trim(),name:$('#category-name').value.trim(),
  parentId:$('#category-parent').value||null,trackingPolicy:$('#category-tracking').value};
 try{await api.request('/catalog/categories',{method:'POST',body,idempotencyKey:commandKey(f,body)});
  resetCommandKey(f);f.reset();$('#category-tracking').value='batch_expiry_required';
  await refreshAfter('تم إنشاء التصنيف.','تم إنشاء التصنيف، لكن تعذر تحديث القائمة. استخدم زر التحديث لمراجعة الحالة.',()=>refreshTaxonomy());}
 catch(err){msg(err.message||'تعذر إنشاء التصنيف.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}
});
$('#unit-create-form').addEventListener('submit',async e=>{
 e.preventDefault();const f=e.currentTarget,b=f.querySelector('button[type="submit"]');b.disabled=true;b.setAttribute('aria-busy','true');
 const body={code:$('#unit-code').value.trim(),name:$('#unit-name').value.trim(),
  symbol:$('#unit-symbol').value.trim()||null,precisionPolicy:$('#unit-precision').value};
 try{await api.request('/catalog/units',{method:'POST',body,idempotencyKey:commandKey(f,body)});
  resetCommandKey(f);f.reset();
  await refreshAfter('تم إنشاء وحدة القياس.','تم إنشاء وحدة القياس، لكن تعذر تحديث القائمة. استخدم زر التحديث لمراجعة الحالة.',()=>refreshTaxonomy());}
 catch(err){msg(err.message||'تعذر إنشاء وحدة القياس.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}
});
async function saveTaxonomyEdit(f){
 const b=f.querySelector('button[type="submit"]'),kind=f.dataset.kind,id=f.dataset.id;b.disabled=true;b.setAttribute('aria-busy','true');
 const data=new FormData(f),body=kind==='category'?{name:String(data.get('name')).trim(),trackingPolicy:String(data.get('trackingPolicy'))}:
  {name:String(data.get('name')).trim(),symbol:String(data.get('symbol')||'').trim()||null};
 try{await api.request('/catalog/'+(kind==='category'?'categories/':'units/')+encodeURIComponent(id),{method:'PATCH',body,idempotencyKey:commandKey(f,[kind,id,body])});
  resetCommandKey(f);
  await refreshAfter('تم حفظ التعديل.','تم حفظ التعديل، لكن تعذر تحديث القائمة. استخدم زر التحديث لمراجعة الحالة.',async()=>{await refreshTaxonomy();await load(true,true);});}
 catch(err){msg(err.message||'تعذر حفظ التعديل.',true);}finally{b.disabled=false;b.removeAttribute('aria-busy');}
}
async function deactivateTaxonomy(button){
 if(button.disabled)return;
 const kind=button.dataset.action.endsWith('category')?'category':'unit',id=button.dataset.id;
 if(!(await confirmDialog('سيتم تعطيل هذا التعريف ومنع استخدامه في عمليات جديدة. هل تريد المتابعة؟',{title:'تعطيل تعريف الكتالوج'})))return;
 let succeeded=false;
 button.disabled=true;button.setAttribute('aria-busy','true');try{await api.request('/catalog/'+(kind==='category'?'categories/':'units/')+encodeURIComponent(id)+'/status',
  {method:'PATCH',body:{isActive:false},idempotencyKey:statusCommandKey(kind,id,false)});
  succeeded=true;clearStatusCommandKey(kind,id);
  await refreshAfter('تم تعطيل التعريف.','تم تعطيل التعريف، لكن تعذر تحديث القائمة. استخدم زر التحديث لمراجعة الحالة.',async()=>{await refreshTaxonomy();await load(true,true);});}
 catch(err){msg(err.message||'تعذر التعطيل. قد يكون التعريف مستخدماً.',true);}finally{if(!succeeded&&button.isConnected)button.disabled=false;button.removeAttribute('aria-busy');}
}
async function reactivateTaxonomy(button){
 if(button.disabled)return;
 const kind=button.dataset.action.endsWith('category')?'category':'unit',id=button.dataset.id;
 if(!(await confirmDialog('سيعاد تفعيل هذا التعريف ويصبح قابلاً للاستخدام في عمليات جديدة. هل تريد المتابعة؟',{title:'إعادة تفعيل تعريف الكتالوج'})))return;
 let succeeded=false;
 button.disabled=true;button.setAttribute('aria-busy','true');try{await api.request('/catalog/'+(kind==='category'?'categories/':'units/')+encodeURIComponent(id)+'/status',
  {method:'PATCH',body:{isActive:true},idempotencyKey:statusCommandKey(kind,id,true)});
  succeeded=true;clearStatusCommandKey(kind,id);
  await refreshAfter('تم تفعيل التعريف.','تم تفعيل التعريف، لكن تعذر تحديث القائمة. استخدم زر التحديث لمراجعة الحالة.',async()=>{await refreshTaxonomy();await load(true,true);});}
 catch(err){msg(err.message||'تعذر التفعيل. قد يكون التعريف غير متاح.',true);}finally{if(!succeeded&&button.isConnected)button.disabled=false;button.removeAttribute('aria-busy');}
}
for(const id of ['#category-list','#unit-list']){
 const container=$(id);
 const resetTaxonomy=e=>{const f=e.target.closest('.taxonomy-edit-form');if(f)resetCommandKey(f);};
 container.addEventListener('submit',e=>{const f=e.target.closest('.taxonomy-edit-form');if(!f)return;e.preventDefault();saveTaxonomyEdit(f);});
 container.addEventListener('input',resetTaxonomy);
 container.addEventListener('change',resetTaxonomy);
 container.addEventListener('click',e=>{const b=e.target.closest('[data-action^="deactivate-"]');if(b)deactivateTaxonomy(b);const r=e.target.closest('[data-action^="reactivate-"]');if(r)reactivateTaxonomy(r);});
}

for(const form of document.querySelectorAll('.catalog-form')){
 const reset=()=>resetCommandKey(form);
 form.addEventListener('input',reset);form.addEventListener('change',reset);
}
$('#product-create-form').addEventListener('submit',async e=>{
 e.preventDefault();const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;button.setAttribute('aria-busy','true');
 const body={sku:$('#create-sku').value.trim(),name:$('#create-name').value.trim(),
  genericName:$('#create-generic').value.trim()||null,categoryId:$('#create-category').value||null,
  baseUnitId:$('#create-unit').value,trackingPolicy:$('#create-tracking').value,
  isSplittable:$('#create-splittable').checked,requiresPrescription:$('#create-prescription').checked};
 try{const result=await api.request('/catalog/products',{method:'POST',body,idempotencyKey:commandKey(form,body)});
  resetCommandKey(form);form.reset();$('#create-splittable').checked=true;$('#create-prescription').checked=false;
  await refreshAfter('تم إنشاء الصنف: '+result.product.sku,'تم إنشاء الصنف: '+result.product.sku+'، لكن تعذر تحديث العرض. استخدم زر التحديث لمراجعة الحالة.',async()=>{await load(true,true);await showProductDetail(result.product.id,true);});
 }catch(err){msg(err.message||'تعذر إنشاء الصنف.',true);}finally{button.disabled=false;button.removeAttribute('aria-busy');}
});
$('#product-edit-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!state.detail)return;const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;button.setAttribute('aria-busy','true');
 const productId=state.detail.id,skuInput=$('#edit-sku');
 const body={name:$('#edit-name').value.trim(),genericName:$('#edit-generic').value.trim()||null,
  categoryId:$('#edit-category').value||null,isSplittable:$('#edit-splittable').checked,requiresPrescription:$('#edit-prescription').checked};
 if(!skuInput.disabled) body.sku=skuInput.value.trim();
 if(!$('#edit-tracking').disabled) body.trackingPolicy=$('#edit-tracking').value;
 try{await api.request('/catalog/products/'+encodeURIComponent(productId),{method:'PATCH',body,idempotencyKey:commandKey(form,[productId,body])});
  resetCommandKey(form);
  await refreshAfter('تم تحديث بيانات الصنف بنجاح.','تم تحديث بيانات الصنف، لكن تعذر تحديث العرض. استخدم زر التحديث لمراجعة الحالة.',async()=>{await load(true,true);await showProductDetail(productId,true);});
 }catch(err){msg(err.message||'تعذر تحديث الصنف.',true);}finally{button.disabled=false;button.removeAttribute('aria-busy');}
});
$('#product-edit-focus').addEventListener('click',()=>{
 const panel=$('#product-detail');panel.hidden=false;
 const form=$('#product-edit-form');
 if(form){form.scrollIntoView({behavior:'smooth',block:'center'});$('#edit-name').focus();}
});
$('#product-unit-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!state.detail)return;const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;button.setAttribute('aria-busy','true');
 const productId=state.detail.id,canPurchase=$('#conversion-purchase').checked,canSell=$('#conversion-sale').checked;
 if(!canPurchase&&!canSell){msg('يجب تفعيل الشراء أو البيع على الأقل.',true);button.disabled=false;button.removeAttribute('aria-busy');return;}
 const base={unitId:$('#conversion-unit').value,numerator:$('#conversion-numerator').value,
  denominator:$('#conversion-denominator').value,canPurchase,canSell};
 const key=commandKey(form,[productId,base]);
 const body={...base,effectiveAt:commandEffectiveAt(form)};
 try{await api.request('/catalog/products/'+encodeURIComponent(productId)+'/units',{method:'POST',body,idempotencyKey:key});
  resetCommandKey(form);form.reset();$('#conversion-denominator').value='1';
  await refreshAfter('تم حفظ إصدار تحويل الوحدة مع الاحتفاظ بالسجل السابق.','تم حفظ إصدار تحويل الوحدة، لكن تعذر تحديث التفاصيل. استخدم زر التحديث لمراجعة الحالة.',()=>showProductDetail(productId,true));
 }catch(err){msg(err.message||'تعذر حفظ تحويل الوحدة.',true);}finally{button.disabled=false;button.removeAttribute('aria-busy');}
});
$('#barcode-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!state.detail)return;const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;button.setAttribute('aria-busy','true');
 const productId=state.detail.id,base={productUnitId:$('#barcode-unit').value,code:$('#barcode-code').value.trim(),isPrimary:$('#barcode-primary').checked};
 const key=commandKey(form,[productId,base]);
 const body={...base,effectiveAt:commandEffectiveAt(form)};
 try{await api.request('/catalog/products/'+encodeURIComponent(productId)+'/barcodes',{method:'POST',body,idempotencyKey:key});
  resetCommandKey(form);form.reset();
  await refreshAfter('تم ربط الباركود بالصنف.','تم ربط الباركود بالصنف، لكن تعذر تحديث التفاصيل. استخدم زر التحديث لمراجعة الحالة.',()=>showProductDetail(productId,true));
 }catch(err){msg(err.message||'تعذر إضافة الباركود.',true);}finally{button.disabled=false;button.removeAttribute('aria-busy');}
});
$('#branch-price-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!state.detail||!state.branchId){msg('تعذر تحديد الفرع النشط للجلسة.',true);return;}
 const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;button.setAttribute('aria-busy','true');
 const productId=state.detail.id,base={productUnitId:$('#price-unit').value,currencyCode:$('#price-currency').value,
  amountMinor:$('#price-amount').value};
 const key=commandKey(form,[state.branchId,productId,base]);
 const body={...base,effectiveAt:commandEffectiveAt(form)};
 try{await api.request('/branches/'+encodeURIComponent(state.branchId)+'/catalog/products/'+encodeURIComponent(productId)+'/prices',
  {method:'POST',body,idempotencyKey:key});
  resetCommandKey(form);form.reset();
  await refreshAfter('تم تحديث سعر الفرع.','تم تحديث سعر الفرع، لكن تعذر تحديث التفاصيل. استخدم زر التحديث لمراجعة الحالة.',()=>showProductDetail(productId,true));
 }catch(err){msg(err.message||'تعذر تحديث السعر.',true);}finally{button.disabled=false;button.removeAttribute('aria-busy');}
});

$('#wholesale-price-form').addEventListener('submit',async e=>{
 e.preventDefault();if(!state.detail){msg('اختر صنفاً أولاً.',true);return;}
 const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;button.setAttribute('aria-busy','true');
 const productId=state.detail.id,base={productUnitId:$('#wholesale-unit').value,currencyCode:$('#wholesale-currency').value,
  amountMinor:$('#wholesale-amount').value};
 const key=commandKey(form,[productId,base]);
 const body={...base,effectiveAt:commandEffectiveAt(form)};
 try{await api.request('/catalog/products/'+encodeURIComponent(productId)+'/wholesale-prices',
  {method:'POST',body,idempotencyKey:key});
  resetCommandKey(form);form.reset();
  await refreshAfter('تم تحديث سعر الجملة.','تم تحديث سعر الجملة، لكن تعذر تحديث التفاصيل. استخدم زر التحديث لمراجعة الحالة.',()=>showProductDetail(productId,true));
 }catch(err){msg(err.message||'تعذر تحديث سعر الجملة.',true);}finally{button.disabled=false;button.removeAttribute('aria-busy');}
});

$('#products').addEventListener('click',async e=>{
 const status=e.target.closest('[data-status-product-id]');
 if(status){await toggleProductArchive(status);return;}
 const edit=e.target.closest('[data-edit-product-id]');
 if(edit){await showProductDetail(edit.dataset.editProductId);$('#product-edit-focus')?.click();return;}
 const button=e.target.closest('[data-product-id]');
 if(button)showProductDetail(button.dataset.productId);
});

async function toggleProductArchive(button){
 if(button.disabled)return;
 const productId=button.dataset.statusProductId,active=button.dataset.statusActive==='1';
 const warning=active
  ?'سيتم أرشفة هذا الصنف. يجب أن يخلو من رصد المخزون الحالي والمخزون المحجوز والطلبات المفتوحة والاستلامات المسودة. هل تريد المتابعة؟'
  :'سيتم تفعيل هذا الصنف مجدداً. هل تريد المتابعة؟';
 if(!(await confirmDialog(warning,{title:active?'أرشفة الصنف':'إعادة تفعيل الصنف'})))return;
 let succeeded=false;
 button.disabled=true;button.setAttribute('aria-busy','true');
 try{
  await api.request('/catalog/products/'+encodeURIComponent(productId)+'/status',{method:'PATCH',body:{isActive:!active},idempotencyKey:statusCommandKey('product',productId,!active)});
  succeeded=true;clearStatusCommandKey('product',productId);
  const label=active?'تم أرشفة الصنف':'تم تفعيل الصنف';
  await refreshAfter(label+'.',label+'، لكن تعذر تحديث العرض. استخدم زر التحديث لمراجعة الحالة.',async()=>{
   await load(true,true);
   if(state.detail?.id===productId)await showProductDetail(productId,true);
  });
 }catch(err){msg(err.message||'تعذر تغيير حالة الصنف.',true);}
 finally{if(!succeeded&&button.isConnected)button.disabled=false;button.removeAttribute('aria-busy');}
}
$('#product-status-button').addEventListener('click',async()=>{
 const button=$('#product-status-button');
 if(!state.detail?.canManageLifecycle||button.disabled)return;
 const productId=state.detail.id,isActive=!state.detail.isActive;
 const warning=isActive
  ?'سيُعاد تفعيل الصنف في الكتالوج، لكنه لن يُنشر تلقائياً في أي فرع. هل تريد المتابعة؟'
  :'الأرشفة عامة على جميع الفروع، وتخفي الصنف من المتاجر. يجب أن يكون رصيده وحجوزاته صفراً وألا توجد طلبات مفتوحة أو استلامات مسودة. هل تريد المتابعة؟';
 if(!(await confirmDialog(warning,{title:active?'إلغاء نشر الصنف':'نشر الصنف'})))return;
 let succeeded=false;
 button.disabled=true;button.setAttribute('aria-busy','true');
 try{
  const result=await api.request('/catalog/products/'+encodeURIComponent(productId)+'/status',{
   method:'PATCH',body:{isActive},idempotencyKey:statusCommandKey('product',productId,isActive)
  });
  succeeded=true;clearStatusCommandKey('product',productId);
  const ok=isActive?'تمت إعادة تفعيل الصنف. أعد نشره يدوياً في الفروع المطلوبة.':
   'تمت أرشفة الصنف وإخفاؤه من '+result.result.storefrontsHidden+' متجر.';
  const partial=(isActive?'تمت إعادة تفعيل الصنف':'تمت أرشفة الصنف')+'، لكن تعذر تحديث العرض. استخدم زر التحديث لمراجعة الحالة.';
  await refreshAfter(ok,partial,async()=>{await load(true,true);await showProductDetail(productId,true);});
 }catch(error){msg(error.message||'تعذر تغيير حالة الصنف.',true);}
 finally{if(!succeeded&&button.isConnected)button.disabled=false;button.removeAttribute('aria-busy');}
});
$('#detail-close').addEventListener('click',()=>{$('#product-detail').hidden=true;});

$('#refresh').addEventListener('click',async event=>{
 const button=event.currentTarget;if(button.disabled)return;
 button.disabled=true;button.setAttribute('aria-busy','true');
 try{await initialize();}catch(error){msg(error.message,true);}
 finally{button.disabled=false;button.removeAttribute('aria-busy');}
});

startWorkspace(initialize, { shell: 'admin' });
