import { api, startWorkspace } from './platform-shell.js';

const $=s=>document.querySelector(s);
const state={products:[],units:[],locations:[],currency:null,receiptId:null,lineAdded:false,posted:false,createCmd:null,lineCmd:null,postCmd:null,posting:false};
function key(){return globalThis.crypto?.randomUUID?.()||('recv-'+Date.now()+'-'+Math.random().toString(36).slice(2,14));}
function pendingStep(slot,payload,withTimestamp=false){
 const signature=JSON.stringify(payload),current=state[slot];
 if(current&&current.signature===signature)return current;
 const next={signature,key:key(),...(withTimestamp?{receivedAt:new Date().toISOString()}:{})};
 state[slot]=next;return next;
}
function resetCreateKey(){state.createCmd=null;}
function resetLineKey(){state.lineCmd=null;}
function msg(t,e=false){const n=$('#message');n.textContent=t;n.className='message visible'+(e?' error':'');}
function status(t){$('#receipt-status').textContent=t;}
function decimalRatio(value,name,{maxScale=6,allowZero=false}={}){
 const s=String(value??'').trim();if(!/^(?:\d+)(?:\.\d+)?$/.test(s))throw new Error(name+' يجب أن يكون رقماً عشرياً موجباً.');
 const [whole,frac='']=s.split('.');if(frac.length>maxScale)throw new Error(name+' يحتوي منازل عشرية أكثر من المسموح.');
 const den=10n**BigInt(frac.length),num=BigInt(whole)*den+BigInt(frac||'0');
 if((allowZero?num<0n:num<=0n))throw new Error(name+' يجب أن يكون موجباً.');
 return {numerator:num.toString(),denominator:den.toString(),scaled:num*10n**BigInt(6-frac.length)};
}
function roundHalfUp(n,d){return (2n*n+d)/(2n*d);}
function setSelectOptions(node,items,placeholder,label){
 node.textContent='';
 const append=(value,text)=>{const option=document.createElement('option');option.value=String(value??'');option.textContent=String(text??'');node.appendChild(option);};
 if(placeholder!==null)append('',placeholder);
 for(const item of items)append(item.id,label(item));
}
function product(){return state.products.find(p=>p.id===$('#product').value)||null;}
function unit(){return state.units.find(u=>u.id===$('#unit').value)||null;}
async function loadContext(){
 const [context,catalog]=await Promise.all([api.request('/inventory/receiving-context'),api.request('/catalog/products?limit=100')]);
 state.locations=context.locations||[];state.currency=context.currency;state.products=(catalog.products||[]).filter(p=>p.isActive);
 setSelectOptions($('#location'),state.locations,null,x=>x.code+' — '+x.name);
 setSelectOptions($('#product'),state.products,'اختر الصنف',p=>p.sku+' — '+p.name);
 $('#cost-hint').textContent='التكلفة بعملة الأساس: '+state.currency.code+'؛ أدخلها لكل وحدة شراء.';
}
async function loadUnits(){
 const p=product();state.units=[];$('#unit').disabled=true;setSelectOptions($('#unit'),[],'تحميل الوحدات...',()=> '');
 if(!p)return;
 const d=await api.request('/catalog/products/'+encodeURIComponent(p.id)+'/units');
 state.units=(d.units||[]).filter(u=>u.canPurchase===1||u.canPurchase===true);
 setSelectOptions($('#unit'),state.units,'اختر وحدة الشراء',u=>u.name+(u.symbol?' ('+u.symbol+')':'')+' — '+u.toBaseNumerator+'/'+u.toBaseDenominator+' وحدة أساس');
 $('#unit').disabled=false;
}
async function submitReceipt(){
 if(state.posting||state.posted)return;state.posting=true;$('#post-receipt').disabled=true;
 try{
  const p=product(),u=unit(),locationId=$('#location').value;
  if(!p||!u||!locationId)throw new Error('اختر الصنف ووحدة الشراء وموقع التخزين.');
  const qty=decimalRatio($('#quantity').value,'الكمية');
  const cost=decimalRatio($('#unit-cost').value,'التكلفة');
  const rejected=$('#rejected').value.trim()||'0';if(!/^\d+$/.test(rejected))throw new Error('الكمية المرفوضة يجب أن تكون عدداً صحيحاً بوحدة الأساس.');
  const baseCost=roundHalfUp(cost.scaled*BigInt(u.toBaseDenominator),BigInt(u.toBaseNumerator));
  if(baseCost>9223372036854775807n)throw new Error('التكلفة تتجاوز الحد المدعوم.');
  const headerBody={receiptNumber:$('#receipt-number').value.trim(),sourceType:$('#source-type').value,
   sourceReference:$('#source-reference').value.trim()||null};
  const lineBody={productId:p.id,productUnitId:u.id,quantityNumerator:qty.numerator,quantityDenominator:qty.denominator,
   batchNumber:$('#batch').value.trim()||null,expiryDate:$('#expiry').value||null,manufacturedDate:$('#manufactured').value||null,
   locationId,rejectedQuantityBase:rejected,unitCostScaled:baseCost.toString()};
  if(!state.receiptId){
   const step=pendingStep('createCmd',headerBody,true);
   const receipt=await api.request('/inventory/receipts',{method:'POST',idempotencyKey:step.key,
    body:{...headerBody,receivedAt:step.receivedAt}});
   state.receiptId=receipt.receipt.id;state.createCmd=null;status('تم إنشاء مسودة السند. يجري الآن إضافة الصنف.');
  }
  if(!state.lineAdded){
   const step=pendingStep('lineCmd',{receiptId:state.receiptId,...lineBody});
   const line=await api.request('/inventory/receipts/'+encodeURIComponent(state.receiptId)+'/lines',
    {method:'POST',idempotencyKey:step.key,body:lineBody});
   state.lineAdded=true;state.lineCmd=null;status('تمت إضافة الصنف بكمية أساس '+line.line.baseQuantity+'. يجري ترحيل السند.');
  }
  const postStep=pendingStep('postCmd',{receiptId:state.receiptId});
  const posted=await api.request('/inventory/receipts/'+encodeURIComponent(state.receiptId)+'/post',
   {method:'POST',idempotencyKey:postStep.key,body:{}});
  state.posted=true;state.postCmd=null;
  status('تم ترحيل السند بنجاح. رقم الحركة: '+posted.result.movementId+'؛ عدد الأسطر: '+posted.result.lineCount+'.');
  msg('اكتمل الاستلام وترحيل المخزون والتكلفة.');
  $('#post-receipt').disabled=true;
 }catch(e){status('توقفت العملية عند آخر خطوة ناجحة. يمكنك إعادة المحاولة دون إنشاء سند أو سطر مكرر.');msg(e.message||'تعذر ترحيل السند.',true);}
 finally{state.posting=false;if(!state.posted)$('#post-receipt').disabled=false;}
}
function reset(){state.receiptId=null;state.lineAdded=false;state.posted=false;state.createCmd=null;state.lineCmd=null;state.postCmd=null;$('#receipt-number').value='';$('#source-reference').value='';
 $('#quantity').value='';$('#unit-cost').value='';$('#batch').value='';$('#expiry').value='';$('#manufactured').value='';
 $('#rejected').value='0';$('#post-receipt').disabled=false;status('سند جديد. لن تتغير الأرصدة قبل نجاح الترحيل.');msg('');}
for(const selector of ['#receipt-number','#source-type','#source-reference']){
 $(selector).addEventListener('input',resetCreateKey);$(selector).addEventListener('change',resetCreateKey);
}
for(const selector of ['#location','#product','#unit','#quantity','#unit-cost','#batch','#expiry','#manufactured','#rejected']){
 $(selector).addEventListener('input',resetLineKey);$(selector).addEventListener('change',resetLineKey);
}
$('#product').addEventListener('change',()=>loadUnits().catch(e=>msg(e.message,true)));
$('#post-receipt').addEventListener('click',submitReceipt);
$('#reset').addEventListener('click',reset);

startWorkspace(loadContext, { shell: 'admin' });
