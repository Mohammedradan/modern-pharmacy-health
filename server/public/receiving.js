import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=s=>document.querySelector(s);
const state={products:[],units:[],locations:[],currency:null,receiptId:null,keys:null,posting:false};
function key(){return globalThis.crypto?.randomUUID?.()||('recv-'+Date.now()+'-'+Math.random().toString(36).slice(2,14));}
function msg(t,e=false){const n=$('#message');n.textContent=t;n.className='message visible'+(e?' error':'');}
function status(t){$('#receipt-status').textContent=t;}
function showLogin(t=''){$('#login-panel').hidden=false;$('#workspace').hidden=true;if(t)msg(t,true);}
function showWorkspace(){$('#login-panel').hidden=true;$('#workspace').hidden=false;}
function decimalRatio(value,name,{maxScale=6,allowZero=false}={}){
 const s=String(value??'').trim();if(!/^(?:\d+)(?:\.\d+)?$/.test(s))throw new Error(name+' يجب أن يكون رقماً عشرياً موجباً.');
 const [whole,frac='']=s.split('.');if(frac.length>maxScale)throw new Error(name+' يحتوي منازل عشرية أكثر من المسموح.');
 const den=10n**BigInt(frac.length),num=BigInt(whole)*den+BigInt(frac||'0');
 if((allowZero?num<0n:num<=0n))throw new Error(name+' يجب أن يكون موجباً.');
 return {numerator:num.toString(),denominator:den.toString(),scaled:num*10n**BigInt(6-frac.length)};
}
function roundHalfUp(n,d){return (2n*n+d)/(2n*d);}
function product(){return state.products.find(p=>p.id===$('#product').value)||null;}
function unit(){return state.units.find(u=>u.id===$('#unit').value)||null;}
async function loadContext(){
 const [context,catalog]=await Promise.all([api.request('/inventory/receiving-context'),api.request('/catalog/products?limit=100')]);
 state.locations=context.locations||[];state.currency=context.currency;state.products=(catalog.products||[]).filter(p=>p.isActive);
 $('#location').innerHTML=state.locations.map(x=>'<option value="'+x.id+'">'+x.code+' — '+x.name+'</option>').join('');
 $('#product').innerHTML='<option value="">اختر الصنف</option>'+state.products.map(p=>'<option value="'+p.id+'">'+p.sku+' — '+p.name+'</option>').join('');
 $('#cost-hint').textContent='التكلفة بعملة الأساس: '+state.currency.code+'؛ أدخلها لكل وحدة شراء.';
}
async function loadUnits(){
 const p=product();state.units=[];$('#unit').disabled=true;$('#unit').innerHTML='<option value="">تحميل الوحدات...</option>';
 if(!p)return;
 const d=await api.request('/catalog/products/'+encodeURIComponent(p.id)+'/units');
 state.units=(d.units||[]).filter(u=>u.canPurchase===1||u.canPurchase===true);
 $('#unit').innerHTML='<option value="">اختر وحدة الشراء</option>'+state.units.map(u=>'<option value="'+u.id+'">'+u.name+(u.symbol?' ('+u.symbol+')':'')+' — '+u.toBaseNumerator+'/'+u.toBaseDenominator+' وحدة أساس</option>').join('');
 $('#unit').disabled=false;
}
async function submitReceipt(){
 if(state.posting)return;state.posting=true;$('#post-receipt').disabled=true;
 try{
  const p=product(),u=unit(),locationId=$('#location').value;
  if(!p||!u||!locationId)throw new Error('اختر الصنف ووحدة الشراء وموقع التخزين.');
  const qty=decimalRatio($('#quantity').value,'الكمية');
  const cost=decimalRatio($('#unit-cost').value,'التكلفة');
  const rejected=$('#rejected').value.trim()||'0';if(!/^\d+$/.test(rejected))throw new Error('الكمية المرفوضة يجب أن تكون عدداً صحيحاً بوحدة الأساس.');
  const baseCost=roundHalfUp(cost.scaled*BigInt(u.toBaseDenominator),BigInt(u.toBaseNumerator));
  if(baseCost>9223372036854775807n)throw new Error('التكلفة تتجاوز الحد المدعوم.');
  const now=new Date().toISOString();
  const lineBody={productId:p.id,productUnitId:u.id,quantityNumerator:qty.numerator,quantityDenominator:qty.denominator,
   batchNumber:$('#batch').value.trim()||null,expiryDate:$('#expiry').value||null,manufacturedDate:$('#manufactured').value||null,
   locationId,rejectedQuantityBase:rejected,unitCostScaled:baseCost.toString()};
  if(!state.keys)state.keys={create:key(),line:key(),post:key()};
  if(!state.receiptId){
   const receipt=await api.request('/inventory/receipts',{method:'POST',idempotencyKey:state.keys.create,
    body:{receiptNumber:$('#receipt-number').value.trim(),sourceType:$('#source-type').value,
     sourceReference:$('#source-reference').value.trim()||null,receivedAt:now}});
   state.receiptId=receipt.receipt.id;status('تم إنشاء مسودة السند. يجري الآن إضافة الصنف.');
  }
  if(!state.lineAdded){
   const line=await api.request('/inventory/receipts/'+encodeURIComponent(state.receiptId)+'/lines',
    {method:'POST',idempotencyKey:state.keys.line,body:lineBody});
   state.lineAdded=true;status('تمت إضافة الصنف بكمية أساس '+line.line.baseQuantity+'. يجري ترحيل السند.');
  }
  const posted=await api.request('/inventory/receipts/'+encodeURIComponent(state.receiptId)+'/post',
   {method:'POST',idempotencyKey:state.keys.post,body:{}});
  status('تم ترحيل السند بنجاح. رقم الحركة: '+posted.result.movementId+'؛ عدد الأسطر: '+posted.result.lineCount+'.');
  msg('اكتمل الاستلام وترحيل المخزون والتكلفة.');
  $('#post-receipt').disabled=true;
 }catch(e){status('توقفت العملية عند آخر خطوة ناجحة. يمكنك إعادة المحاولة دون إنشاء سند أو سطر مكرر.');msg(e.message||'تعذر ترحيل السند.',true);}
 finally{state.posting=false;if(!state.receiptId||!state.lineAdded)$('#post-receipt').disabled=false;}
}
function reset(){state.receiptId=null;state.keys=null;state.lineAdded=false;$('#receipt-number').value='';$('#source-reference').value='';
 $('#quantity').value='';$('#unit-cost').value='';$('#batch').value='';$('#expiry').value='';$('#manufactured').value='';
 $('#rejected').value='0';$('#post-receipt').disabled=false;status('سند جديد. لن تتغير الأرصدة قبل نجاح الترحيل.');msg('');}
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const d=new FormData(e.currentTarget),b=e.currentTarget.querySelector('button');b.disabled=true;
 try{await api.login(String(d.get('identifier')||'').trim(),String(d.get('password')||''));const s=await api.session();
 if(!s?.authenticated)throw new Error('تعذر إنشاء جلسة دخول.');showWorkspace();await loadContext();}catch(err){showLogin(err.message||'تعذر تسجيل الدخول.');}finally{b.disabled=false;}});
$('#product').addEventListener('change',()=>loadUnits().catch(e=>msg(e.message,true)));
$('#post-receipt').addEventListener('click',submitReceipt);
$('#reset').addEventListener('click',reset);
$('#logout').addEventListener('click',async()=>{try{await api.logout();reset();showLogin('تم تسجيل الخروج.');}catch(e){msg(e.message,true);}});
(async()=>{try{const s=await api.session();if(s?.authenticated){showWorkspace();await loadContext();}}catch{showLogin();}})();
