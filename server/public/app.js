import {categories} from './catalog.js';
import {mountSupport} from './support-ui.js';
await (async(categories)=>{
const icons={
 search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',truck:'<path d="M2 5h13v12H2zM15 9h4l3 4v4h-7"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
 bag:'<path d="M4 8h16l1 13H3zM9 10V6a3 3 0 0 1 6 0v4"/>',user:'<circle cx="12" cy="7" r="4"/><path d="M4 22v-2a8 8 0 0 1 16 0v2"/>',
 file:'<path d="M5 2h10l4 4v16H5zM14 2v5h5M8 12h8M8 16h6"/>',plus:'<path d="M12 5v14M5 12h14"/>',next:'<path d="m15 5-7 7 7 7"/>',
 grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
 pill:'<path d="M7 20a5 5 0 0 1-3-8l8-8a5 5 0 0 1 7 7l-8 8a5 5 0 0 1-4 1zm2-12 7 7"/>',
 drop:'<path d="M12 2c2 4 7 8 7 13a7 7 0 0 1-14 0c0-5 5-9 7-13z"/>',
 case:'<rect x="3" y="7" width="18" height="14" rx="3"/><path d="M8 7V4h8v3m-4 4v6m-3-3h6"/>',
 heart:'<path d="M12 21 4 13c-7-7 3-13 8-6 5-7 15-1 8 6z"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>'};
const icon=name=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||''}</svg>`;
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=value=>new Intl.NumberFormat('ar',{maximumFractionDigits:2}).format(value/100)+' ر.ي';
const orderNo=id=>'#'+String(id).padStart(4,'0');
const states={pending:'بانتظار المراجعة',ready:'جاهز للتعيين',assigned:'مع وكيل التوصيل',delivering:'في الطريق',delivered:'تم التسليم',cancelled:'ملغي'};
const roles={customer:'العميل',admin:'الإدارة',agent:'وكيل التوصيل'};
let user=null, products=[], orders=[], admin={}, page='home', tab='orders', filter='all', query='', orderFilter='all', toastTimer, afterLogin;
const cart=new Map();
function notify(message){
  $('toast').textContent=message;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('toast').textContent='',3600);
}
async function api(path, method='GET', payload){
  const res=await fetch('/api/'+path,{method,...(payload===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})});
  const data=await res.json();
  if(!res.ok) throw new Error(data.error);
  return data;
}
const button=(label,act,cls='btn',extra='')=>`<button type="button" class="${cls}" data-act="${act}" ${extra}>${label}</button>`;
const field=(label,name,type='text',attrs='')=>`<label class="field">${label}<input name="${name}" type="${type}" ${attrs}></label>`;
const submit=label=>`<button class="btn" type="submit">${label}</button>`;
const categoryName=key=>categories.find(c=>c[0]===key)?.[1]||key;
const searchKey=value=>value.toLowerCase().normalize('NFKD').replace(/[\u064B-\u065F\u0670\u0640]/g,'').replace(/ى/g,'ي').replace(/ة/g,'ه');
function shell(){
  $('top-note').innerHTML=icon('truck')+' توصيل الأدوية والمستلزمات إلى باب منزلك';
  $('portal').innerHTML=icon('user')+' بوابة الوكلاء والإدارة';
  const catalogView=!user || user.role==='customer';
  const nav=catalogView?[['home','الرئيسية'],['catalog','الأدوية والمستلزمات'],['orders','تتبع الطلب']]:[['workspace',user.role==='admin'?'لوحة الإدارة':'طلبات التوصيل'],['home','المتجر']];
  nav.push(['support','الدعم']);
  $('nav').innerHTML=nav.map(([act,label])=>button(label,act,page===act?'selected':'')).join('');
  const count=[...cart.values()].reduce((a,b)=>a+b,0);
  $('head-actions').innerHTML=button(icon('user')+`<span>${user?esc(user.name):'دخول'}</span>`,user?'account':'login','icon-button')
    +(catalogView?button(icon('bag')+`<span>السلة</span><span class="count">${count}</span>`,'cart','icon-button'):'');
}
function home(){
  $('main').innerHTML=`<section class="hero" aria-labelledby="hero-title">
    <div class="hero-art" aria-hidden="true"></div><div class="hero-content">
    <div class="hero-label">${icon('case')} صيدليتك الإلكترونية</div>
    <h1 id="hero-title">صحتك أقرب<br><span>مما تتخيّل.</span></h1>
    <p>ابحث عن دوائك أو أرسل وصفتك واطلب التوصيل إلى منزلك.</p>
    <form id="search-form" class="search">${icon('search')}<input id="search-input" aria-label="ابحث باسم الدواء" placeholder="ابحث باسم الدواء أو المنتج…" value="${esc(query)}"><button class="btn" type="submit">بحث</button></form>
    </div></section>
    <div class="actions">
      ${button(`<span class="quick-icon">${icon('file')}</span><span><strong>ارفع صورة الوصفة</strong><small>أرسل صورة لمراجعتها في الصيدلية</small></span><span class="end">${icon('next')}</span>`,'prescription','quick')}
      ${button(`<span class="quick-icon">${icon('pill')}</span><span><strong>اطلب دواءً بالاسم</strong><small>أرسل طلبًا للتحقق من توفر الدواء</small></span><span class="end">${icon('next')}</span>`,'named','quick')}
    </div>
    <section id="catalog" aria-labelledby="catalog-title"><div class="section-head"><h2 id="catalog-title">الأدوية والمستلزمات</h2>${button('عرض الكل','reset-catalog','link')}</div>
    <div id="chips" class="chips"></div><div id="product-grid" class="grid" aria-live="polite"></div></section>`;
  renderProducts();
}
function renderProducts(){
  $('chips').innerHTML=categories.map(([id,name,symbol])=>button(icon(symbol)+esc(name),'category',`chip${filter===id?' on':''}`,`data-id="${id}" aria-pressed="${filter===id}"`)).join('');
  const term=searchKey(query.trim());
  const list=products.filter(p=>(filter==='all'||p.category===filter)&&searchKey(p.name+' '+p.english).includes(term));
  $('product-grid').innerHTML=list.length?list.map(p=>`<article class="product">
    <div class="product-art art${Number(p.image)}" aria-hidden="true"></div><div class="product-info"><h3>${esc(p.name)}</h3><p lang="en" dir="ltr">${esc(p.english)}</p>
    <div class="product-bottom"><strong>${money(p.price)}</strong>${button(p.stock?icon('plus'):'نفد','add','btn soft add',`data-id="${p.id}" aria-label="إضافة ${esc(p.name)} إلى السلة" ${p.stock?'':'disabled'}`)}</div></div></article>`).join(''):'<div class="empty">لم نجد منتجات بهذا الاسم. جرّب اسمًا آخر أو اطلب الدواء بالاسم.</div>';
}
function render(){
  shell();
  if(page==='home'||page==='catalog') home();
  else if(page==='support') $('main').innerHTML='<section class="page" id="support-area"></section>';
  else workspace();
}
async function go(next){
  if(next==='support'&&!user){login(false,()=>go('support'));return;}
  if(next==='orders'&&!user){ login(false,()=>go('orders')); return; }
  if(next==='workspace'&&!user){ login();return; }
  if(next==='orders'&&user.role!=='customer') next='workspace';
  page=next;
  if(next==='workspace'||next==='orders'){
    const requests=[api('orders')];
    if(user.role==='admin') requests.push(api('admin'));
    [orders,admin={}]=await Promise.all(requests);
  }
  if(next==='home'||next==='catalog') products=await api('products');
  render();
  if(next==='support') await mountSupport($('support-area'),api,esc);
  if(next==='catalog') $('catalog').scrollIntoView({behavior:'smooth'});
  else window.scrollTo(0,0);
}
function modal(title, body){
  $('dialog').innerHTML=`<div class="modal"><header><h2 id="dialog-title">${title}</h2>${button(icon('close'),'close','icon-button','aria-label="إغلاق"')}</header>${body}</div>`;
  if(!$('dialog').open) $('dialog').showModal();
}
function form(kind,content,label){
  return `<form data-kind="${kind}">${content}<p class="error" role="alert"></p>${submit(label)}</form>`;
}
function login(register=false,next){
  if(next) afterLogin=next;
  modal(register?'إنشاء حساب عميل':'تسجيل الدخول',`<p class="muted">جرّب التطبيق بأحد الحسابات التجريبية.</p>
    <div class="demo-roles">${Object.entries(roles).map(([id,name])=>button(name,'demo','btn soft',`data-id="${id}"`)).join('')}</div>`+
    form(register?'register':'login',(register?field('الاسم','name','text','required autocomplete="name"'):'')+
      field('البريد الإلكتروني','email','email','required dir="ltr" autocomplete="email"')+
      field('كلمة المرور','password','password',register?'required minlength="8" autocomplete="new-password"':'required autocomplete="current-password"'),register?'إنشاء الحساب':'دخول')+
    `<div class="buttons">${button(register?'لدي حساب بالفعل':'إنشاء حساب عميل',register?'show-login':'show-register','link')}</div>`);
}
async function signedIn(account){
  user=account;
  $('dialog').close();
  const continuation=afterLogin;
  afterLogin=null;
  if(continuation&&user.role==='customer') await continuation();
  else await go(user.role==='customer'?'home':'workspace');
  notify('أهلًا، '+user.name);
}
function account(){
  if(!user){login();return;}
  modal('حسابي',`<p><strong>${esc(user.name)}</strong> · ${roles[user.role]}</p><p class="muted" dir="ltr">${esc(user.email)}</p><div class="buttons">
    ${button('تبديل الحساب','switch','btn line')}${button('تسجيل الخروج','logout','btn danger')}</div>`);
}
function showCart(){
  const items=[...cart].map(([id,quantity])=>({...products.find(p=>p.id===id),id,quantity}));
  modal('سلة الطلب',items.length?items.map(p=>`<div class="row cart-row"><div><strong>${esc(p.name||'منتج غير متاح')}</strong><br><small>${p.price===undefined?'غير متاح':money(p.price)}</small></div><div class="buttons">
    ${button('−','minus','icon-button',`data-id="${p.id}" aria-label="إنقاص الكمية"`)} <span>${p.quantity}</span> ${button('+','add-cart','icon-button',`data-id="${p.id}" aria-label="زيادة الكمية"`)}
    </div></div>`).join('')+`<div class="row buttons"><strong>الإجمالي ${money(items.reduce((a,p)=>a+(p.price||0)*p.quantity,0))}</strong>${button('متابعة الطلب','checkout')}</div>`:'<p class="empty">سلتك فارغة.</p>');
}
function checkout(mode){
  if(!user){login(false,()=>checkout(mode));return;}
  if(user.role!=='customer'){modal('حساب العميل',`<p>استخدم حساب عميل لإرسال طلب.</p>${button('تبديل الحساب','switch')}`);return;}
  const named=mode==='named', prescription=mode==='prescription';
  const controls=prescription?field('صورة الوصفة (JPG أو PNG، حتى 5 ميغابايت)','image','file','required accept="image/png,image/jpeg"'):
    named?field('اسم الدواء','request','text','required maxlength="600"'):'<p class="muted">الدفع عند الاستلام.</p>';
  modal(prescription?'رفع وصفة طبية':named?'طلب دواء بالاسم':'بيانات التوصيل',
    form('order',`<input type="hidden" name="mode" value="${mode}">${controls}${field('اسم المستلم','name','text',`value="${esc(user.name)}" required maxlength="120" autocomplete="name"`)}
    ${field('رقم الهاتف','phone','tel','required minlength="6" maxlength="40" dir="ltr" autocomplete="tel"')}
    <label class="field">عنوان التوصيل<textarea name="address" required minlength="5" maxlength="350" autocomplete="street-address" placeholder="المدينة، الحي، الشارع، وأقرب معلم"></textarea></label>`,
    'إرسال الطلب'));
}
function status(order){return `<span class="badge ${order.state}">${states[order.state]}</span>`;}
function orderCard(o){
  const management=user.role==='admin', driver=user.role==='agent';
  let actions='';
  const extra=`data-id="${o.id}"`;
  if(management&&o.state==='pending') actions=button('مراجعة وتجهيز','ready','btn',extra)+button('إلغاء الطلب','cancel','btn danger',extra);
  if(management&&o.state==='ready') actions=button('تعيين وكيل','assign','btn',extra)+button('إلغاء الطلب','cancel','btn danger',extra);
  if(management&&o.state==='assigned') actions=button('إلغاء الطلب','cancel','btn danger',extra);
  if(driver&&o.state==='assigned') actions=button('بدء التوصيل','delivering','btn',extra);
  if(driver&&o.state==='delivering') actions=button('تأكيد التسليم','delivered','btn',extra);
  if(o.has_image) actions+=button(icon('file')+' عرض صورة الوصفة','image','btn line',extra);
  return `<article class="order"><div class="order-top"><div><h3>طلب <bdi>${orderNo(o.id)}</bdi></h3><small class="muted">${o.kind==='request'?'طلب خاص':'طلب من المتجر'} · <bdi>${esc(o.created.slice(0,10))}</bdi></small></div>${status(o)}</div>
    <div class="order-body"><p>${esc(o.name)} · <bdi>${esc(o.phone)}</bdi></p><p>${esc(o.address)}</p>
    ${o.request?`<p>اسم الدواء: ${esc(o.request)}</p>`:''}
    ${o.items.length&&!driver?`<p>${o.items.map(i=>esc(i.name)+' × '+i.quantity).join('، ')}</p>`:''}
    <p>${o.kind==='request'&&o.state==='pending'?'السعر بعد المراجعة':`<strong>${money(o.total)}</strong>`}${o.agent?' · '+esc(o.agent):''}</p></div>
    <div class="timeline" aria-label="سجل الحالات">${o.events.map(e=>`<span>${states[e.state]}</span>`).join('')}</div>
    ${actions?`<div class="order-actions">${actions}</div>`:''}</article>`;
}
function workspace(){
  if(!user) return;
  const boss=user.role==='admin';
  const title=boss?'لوحة الإدارة':user.role==='agent'?'طلبات التوصيل':'طلباتي';
  const tabs=[['orders','الطلبات'],['inventory','المنتجات والمخزون'],['agents','الوكلاء'],['customers','العملاء']];
  let body='';
  if(!boss||tab==='orders'){
    const visible=orders.filter(o=>orderFilter==='all'||o.state===orderFilter);
    body=`<div class="chips status-filter">${[['all','كل الحالات'],...Object.entries(states)].map(([key,label])=>button(label,'status',`chip${key===orderFilter?' on':''}`,`data-id="${key}"`)).join('')}</div>
    <div class="orders">${visible.length?visible.map(orderCard).join(''):'<div class="empty">لا توجد طلبات في هذه القائمة.</div>'}</div>`;
  } else if(tab==='inventory'){
    body=`<div class="panel"><div class="section-head"><h2>المخزون</h2>${button(icon('plus')+' إضافة منتج','product')}</div><div class="table-wrap">
      <table class="table"><thead><tr><th>المنتج</th><th>الفئة</th><th>السعر</th><th>المخزون</th><th>الظهور</th><th></th></tr></thead><tbody>
      ${admin.products.map(p=>`<tr><td>${esc(p.name)}</td><td>${categoryName(p.category)}</td><td>${money(p.price)}</td><td>${p.stock}</td><td>${p.active?'ظاهر':'مخفي'}</td><td>${button('تعديل','product','btn line',`data-id="${p.id}"`)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  } else {
    body=`<div class="panel"><div class="section-head"><h2>${tab==='agents'?'الوكلاء':'العملاء'}</h2>${tab==='agents'?button('إضافة وكيل','new-agent'):''}</div>
      <div class="table-wrap"><table class="table"><thead><tr><th>الاسم</th><th>البريد الإلكتروني</th></tr></thead><tbody>
      ${admin[tab].map(a=>`<tr><td>${esc(a.name)}</td><td><bdi>${esc(a.email)}</bdi></td></tr>`).join('')}</tbody></table></div></div>`;
  }
  $('main').innerHTML=`<section class="page"><div class="page-title"><h1>${title}</h1></div>
    ${boss?`<div class="metrics"><div class="metric"><span>إجمالي الطلبات</span><strong>${orders.length}</strong></div>
    <div class="metric"><span>بانتظار المراجعة</span><strong>${orders.filter(o=>o.state==='pending').length}</strong></div>
    <div class="metric"><span>تم التسليم</span><strong>${orders.filter(o=>o.state==='delivered').length}</strong></div></div>
    <div class="chips">${tabs.map(([key,name])=>button(name,'tab',`chip${key===tab?' on':''}`,`data-id="${key}"`)).join('')}</div>`:''}${body}</section>`;
}
function editProduct(id){
  const p=admin.products.find(p=>p.id===id)||{name:'',english:'',category:'med',price:0,stock:0,active:1};
  modal(id?'تعديل المنتج':'إضافة منتج',form('product',`<input type="hidden" name="id" value="${id||''}">`+
    field('الاسم بالعربية','name','text',`required maxlength="100" value="${esc(p.name)}"`)+
    field('الاسم بالإنجليزية','english','text',`dir="ltr" maxlength="100" value="${esc(p.english)}"`)+
    `<label class="field">الفئة<select name="category">${categories.slice(1).map(([key,label])=>`<option value="${key}" ${p.category===key?'selected':''}>${label}</option>`).join('')}</select></label>`+
    field('السعر (ر.ي)','price','number',`required min="0" max="1000000" step=".01" value="${p.price/100}"`)+
    field('الكمية','stock','number',`required min="0" max="1000000" value="${p.stock}"`)+
    `<label class="field"><span><input type="checkbox" name="active" ${p.active?'checked':''}> عرض في المتجر</span></label>`,'حفظ المنتج'));
}
function changeOrder(id,state){
  const o=orders.find(o=>o.id===id);
  if(!o) return;
  let controls='';
  if(state==='assigned'){
    controls=`<label class="field">وكيل التوصيل<select name="agent_id" required><option value="">اختر وكيلًا</option>${admin.agents.map(a=>`<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></label>`;
  }
  if(state==='ready'&&o.kind==='request'){
    controls=field('الإجمالي (ر.ي)','total','number','required min="0" max="1000000" step=".01"');
  }
  modal('تحديث طلب '+orderNo(id),form('change',`<p>الحالة الجديدة: ${states[state]}</p><input type="hidden" name="id" value="${id}"><input type="hidden" name="state" value="${state}">${controls}`,'تأكيد'));
}
async function adjust(id,delta,fromCart=false){
  const p=products.find(p=>p.id===id), current=cart.get(id)||0;
  if(delta>0&&(!p||current>=p.stock||current>=99)){notify('لا تتوفر كمية إضافية.');return;}
  const next=current+delta;
  if(next>0) cart.set(id,next); else cart.delete(id);
  shell();
  if(fromCart) showCart(); else notify('أضيف '+p.name+' إلى السلة');
}
document.addEventListener('click',async event=>{
  const b=event.target.closest('[data-act]');
  if(!b) return;
  const act=b.dataset.act,key=b.dataset.id,id=Number(key);
  try {
    switch(act){
      case 'home': case 'catalog': case 'orders': case 'workspace': case 'support': return await go(act);
      case 'reset-catalog': query='';filter='all';$('search-input').value='';return renderProducts();
      case 'category': filter=key;return renderProducts();
      case 'login': case 'switch': afterLogin=null;return login();
      case 'show-login': return login();
      case 'show-register': return login(true);
      case 'demo': return await signedIn(await api('demo','POST',{role:key}));
      case 'account': return account();
      case 'logout': await api('logout','POST');user=null;cart.clear();tab='orders';orderFilter='all';$('dialog').close();return await go('home');
      case 'close': $('dialog').close();return;
      case 'cart': return showCart();
      case 'add': return await adjust(id,1);
      case 'add-cart': return await adjust(id,1,true);
      case 'minus': return await adjust(id,-1,true);
      case 'prescription': case 'named': case 'checkout': return checkout(act);
      case 'tab': tab=key;return workspace();
      case 'status': orderFilter=key;return workspace();
      case 'product': return editProduct(id);
      case 'new-agent': return modal('إضافة وكيل',form('agent',field('الاسم','name','text','required maxlength="120"')+
        field('البريد الإلكتروني','email','email','required dir="ltr"')+
        field('كلمة المرور','password','password','required minlength="8" autocomplete="new-password"'),'إنشاء حساب الوكيل'));
      case 'image': return modal('صورة الوصفة',`<img class="thumb" src="/api/orders/${id}/image" alt="صورة الوصفة الطبية">`);
      case 'ready': case 'assign': case 'cancel': case 'delivering': case 'delivered':
        return changeOrder(id,{assign:'assigned',cancel:'cancelled'}[act]||act);
      default: break;
    }
  } catch(error){notify(error.message);}
});
function fileData(file){
  if(!file||file.size===0) return null;
  if(!['image/png','image/jpeg'].includes(file.type)||file.size>5*1024*1024) throw new Error('اختر صورة JPG أو PNG لا تتجاوز 5 ميغابايت.');
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('تعذر قراءة الصورة.'));
    reader.readAsDataURL(file);
  });
}
document.addEventListener('submit',async event=>{
  const target=event.target;
  event.preventDefault();
  if(target.id==='search-form'){query=$('search-input').value;filter='all';renderProducts();$('catalog').scrollIntoView({behavior:'smooth'});return;}
  const kind=target.dataset.kind;
  if(!kind) return;
  const btn=target.querySelector('[type=submit]'), errorBox=target.querySelector('.error');
  if(btn.disabled) return;
  btn.disabled=true;errorBox.textContent='';
  const values=Object.fromEntries(new FormData(target));
  try{
    if(kind==='login'||kind==='register') return await signedIn(await api(kind,'POST',values));
    if(kind==='order'){
      const {mode,name,phone,address,request,image}=values;
      const result=await api('orders','POST',{kind:mode==='checkout'?'catalog':'request',name,phone,address,request,
        image:await fileData(image),items:[...cart].map(([id,quantity])=>({id,quantity}))});
      if(mode==='checkout') cart.clear();
      $('dialog').close();
      await go('orders');notify('تم إرسال الطلب '+orderNo(result.id));return;
    }
    if(kind==='change'){
      const payload={state:values.state,agent_id:Number(values.agent_id),total:values.total===undefined?undefined:Math.round(Number(values.total)*100)};
      await api('orders/'+values.id,'PATCH',payload);
    }
    if(kind==='product'){
      const {id,name,english,category,price,stock,active}=values;
      await api(id?'products/'+id:'products',id?'PATCH':'POST',{name,english,category,price:Math.round(Number(price)*100),stock:Number(stock),active:active==='on'});
    }
    if(kind==='agent') await api('agents','POST',values);
    $('dialog').close();await go('workspace');notify('تم حفظ التحديث.');
  }catch(error){errorBox.textContent=error.message;}
  finally{btn.disabled=false;}
});
document.addEventListener('input',e=>{
  if(e.target.id==='search-input'){query=e.target.value;filter='all';renderProducts();}
});
try{
  [user,products]=await Promise.all([api('me'),api('products')]);
  await go(user&&user.role!=='customer'?'workspace':'home');
}catch(error){$('main').textContent='تعذر الاتصال بالخادم.';notify(error.message);}
})(categories);
