import {createPlatformApi} from './platform-api.js';
const api=createPlatformApi(),$=s=>document.querySelector(s);
const state={user:null,products:[],categories:new Map(),units:new Map(),search:'',afterSku:null,hasMore:false,loading:false};
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function msg(t,e=false){const n=$('#message');n.textContent=t;n.className='message visible'+(e?' error':'');}
function showLogin(t=''){$('#login-panel').hidden=false;$('#workspace').hidden=true;if(t)msg(t,true);}
function showWorkspace(){$('#login-panel').hidden=true;$('#workspace').hidden=false;}
const tracking={not_tracked:'غير متتبع بالدفعات',batch_required:'يتطلب رقم دفعة',batch_expiry_required:'دفعة مع تاريخ صلاحية'};
function render(){
 $('#count').textContent=state.products.length+' صنف';
 $('#products').innerHTML=state.products.length?state.products.map(p=>{
  const category=state.categories.get(p.categoryId)||'—',unit=state.units.get(p.baseUnitId)||p.baseUnitId;
  return `<article class="product-card"><h2>${esc(p.name)}</h2><div class="sku">SKU: ${esc(p.sku)}</div>
   <div class="product-meta"><span>الاسم العلمي</span><span>${esc(p.genericName||'—')}</span><span>التصنيف</span><span>${esc(category)}</span>
   <span>الوحدة الأساسية</span><span>${esc(unit)}</span><span>تتبع المخزون</span><span>${esc(tracking[p.trackingPolicy]||p.trackingPolicy)}</span>
   <span>الحالة</span><span><i class="pill ${p.isActive?'':'off'}">${p.isActive?'نشط':'موقوف'}</i></span></div></article>`;
 }).join(''):'<div class="empty">لا توجد أصناف مطابقة.</div>';
 $('#more').hidden=!state.hasMore;
}
async function load(reset=true){
 if(state.loading)return;state.loading=true;
 if(reset){state.products=[];state.afterSku=null;}
 try{
  const q=new URLSearchParams({limit:'100'});if(state.search)q.set('search',state.search);if(state.afterSku)q.set('afterSku',state.afterSku);
  const data=await api.request('/catalog/products?'+q.toString());
  state.products=reset?(data.products||[]):state.products.concat(data.products||[]);
  state.afterSku=data.products?.length?data.products[data.products.length-1].sku:null;
  state.hasMore=(data.products||[]).length===100;
  render();
 }catch(e){msg(e.message||'تعذر تحميل الأصناف.',true);}
 finally{state.loading=false;}
}
async function initialize(){
 const [categories,units]=await Promise.all([api.request('/catalog/categories'),api.request('/catalog/units')]);
 state.categories=new Map((categories.categories||[]).map(c=>[c.id,c.name]));
 state.units=new Map((units.units||[]).map(u=>[u.id,u.name+(u.symbol?' ('+u.symbol+')':'')]));
 await load(true);
}
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const d=new FormData(e.currentTarget),b=e.currentTarget.querySelector('button');b.disabled=true;try{await api.login(String(d.get('identifier')||'').trim(),String(d.get('password')||''));const session=await api.session();if(!session?.authenticated||!session.user)throw new Error('تعذر إنشاء جلسة دخول.');state.user=session.user;showWorkspace();await initialize();}catch(err){showLogin(err.message||'تعذر تسجيل الدخول.');}finally{b.disabled=false;}});
let searchTimer=null;
$('#search').addEventListener('input',e=>{state.search=e.target.value.trim();clearTimeout(searchTimer);searchTimer=setTimeout(()=>load(true),250);});
$('#more').addEventListener('click',()=>load(false));
$('#refresh').addEventListener('click',()=>initialize().catch(e=>msg(e.message,true)));
$('#logout').addEventListener('click',async()=>{try{await api.logout();state.user=null;state.products=[];showLogin('تم تسجيل الخروج.');}catch(e){msg(e.message,true);}});
(async()=>{try{const s=await api.session();if(s?.authenticated&&s.user){state.user=s.user;showWorkspace();await initialize();}}catch{showLogin();}})();
