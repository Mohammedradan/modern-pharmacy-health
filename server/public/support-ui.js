import { confirmDialog } from './platform-shell.js';

export const mountSupport=async(root,api,esc)=>{
const categories={delivery:'التوصيل',complaint:'شكوى',account:'مشكلة في الحساب أو التطبيق',clinical:'سؤال دوائي أو وصفة',other:'أخرى'};
const labels={pending:'بانتظار المراجعة',ready:'جاهز للتعيين',assigned:'مع وكيل التوصيل',delivering:'في الطريق',delivered:'تم التسليم',cancelled:'ملغي'};
const numbers=(id)=>'#'+String(id).padStart(4,'0');
const orderOption=order=>`<option value="${order.id}">${numbers(order.id)} · ${labels[order.state]}</option>`;
const control=(label,act,extra='')=>`<button class="btn line" type="button" data-support="${act}" ${extra}>${label}</button>`;
const feedback='<p class="support-feedback" role="status" aria-live="polite"></p>';
let data=await api('support');
function tickets(){
  const staff=data.access!=='customer';
  return data.tickets.length?data.tickets.map(t=>`<article class="order support-ticket"><div class="order-top"><h3>تذكرة <bdi>${numbers(t.id)}</bdi> · ${categories[t.category]}</h3><span class="badge ${t.replied?'':'pending'}">${t.replied?'تم الرد':'بانتظار الرد'}</span></div>
    <p class="muted"><bdi>${esc(t.created.slice(0,10))}</bdi>${t.order_id?' · طلب <bdi>'+numbers(t.order_id)+'</bdi>':''}</p>
    <p class="support-message">${esc(t.message)}</p>
    ${t.replied?`<div class="support-answer"><strong>رد فريق الصيدلية</strong><p class="support-message">${esc(t.reply)}</p></div>`:''}
    ${staff&&!t.replied?`<details><summary>إعداد الرد</summary><form class="support-form" data-support="reply" data-id="${t.id}">
      <label class="field">رد فريق الصيدلية<textarea name="reply" rows="3" maxlength="1500" required></textarea></label>
      <div class="buttons">${control('اقترح مسودة','draft',`data-id="${t.id}"`)}<button class="btn" type="submit">إرسال الرد للعميل</button></div>${feedback}
      </form></details>`:''}
    </article>`).join(''):'<div class="empty">لا توجد تذاكر دعم هنا.</div>';
}

let conversation=[], selectedOrder=null, verifiedOrder=null, aiReady=null, chatPending=false, healthTopic=null;
function chat(){
  const isCustomer=data.access==='customer';
  return `<section class="panel support-chat"><div class="section-head"><h2>محادثة مع مساعد الذكاء الاصطناعي</h2>${control('محادثة جديدة','reset-chat')}</div>
    <p class="support-ai-status muted" role="status"></p>
    ${isCustomer&&data.orders.length?`<label class="field">إضافة حالة طلب إلى المحادثة<select id="support-chat-order"><option value="">بدون طلب مرتبط</option>${data.orders.map(orderOption).join('')}</select></label>`:''}
    <div class="support-chat-feed" aria-live="polite" aria-label="سجل المحادثة"></div>
    ${isCustomer?'<div id="support-verified-order" class="support-answer" hidden></div>':''}
    <form class="support-form" data-support="chat">
      <label class="field">${isCustomer?'اكتب سؤالك':'اسأل عن متابعة العمل'}<textarea name="question" rows="2" maxlength="800" required dir="auto" placeholder="${isCustomer?'مثال: ما الذي قد يخفف ألم الحلق؟ أو كيف أرفع الوصفة؟':'مثال: ما الخطوة التالية التي تقترحها لفريق الدعم؟'}"></textarea></label>
      <button class="btn" type="submit">إرسال</button>${feedback}
    </form></section>`;
}
const chatLabels={handoff:'إحالة إلى فريق الصيدلية','health-handoff':'معلومات عامة واستشارة الفريق',health:'معلومات صحية عامة','health-clarify':'معلومات صحية عامة',emergency:'توجيه طارئ',verified:'حالة مؤكدة من قاعدة البيانات'};
function healthSources(sources) {
  if(!sources?.length) return '';
  const links=sources.map(source=>'<a href="'+esc(source.url)+'" '+(/; wv\)/.test(navigator.userAgent)?'':'target="_blank" ')+'rel="noopener noreferrer">'+esc(source.name)+'</a>').join('');
  return '<div class="chat-sources"><span>المصادر</span>'+links+'</div>';
}
function chatRefresh() {
  const feed=root.querySelector('.support-chat-feed');
  if(!feed) return;
  root.querySelector('.support-ai-status').textContent=aiReady===null?'جارٍ التحقق من النموذج…':aiReady?'نموذج ذكاء اصطناعي محلي · يمكنك الكتابة بالعربية أو الألمانية أو الإنجليزية.':'نموذج الذكاء الاصطناعي غير متاح حاليًا. شغّل التطبيق باستخدام START-PHONE-AI أو START-AI.';
  feed.innerHTML=conversation.length?conversation.map(item=>`<div class="support-chat-message ${item.role}${item.kind==='emergency'?' urgent':''}">
    <strong>${item.role==='user'?'أنت':(chatLabels[item.kind]||'مساعد الذكاء الاصطناعي')}</strong>
    <p dir="auto">${esc(item.content)}</p>${healthSources(item.sources)}${['handoff','health-handoff','health-clarify','health'].includes(item.kind)&&data.access==='customer'&&item===conversation.at(-1)?control('فتح تذكرة لفريق الصيدلية','handoff'):''}</div>`).join(''):'<p class="muted">اسأل عن طلبك أو عن أعراض شائعة. يمكنك المتابعة في المحادثة نفسها.</p>';
  const fact=root.querySelector('#support-verified-order');
  if(fact){
    fact.hidden=!verifiedOrder;
    fact.textContent=verifiedOrder?'حالة مؤكدة من قاعدة البيانات · '+numbers(verifiedOrder.id)+' · '+labels[verifiedOrder.state]:'';
  }
  feed.scrollTop=feed.scrollHeight;
}
async function submitChat(form,values,status){
  const question=String(values.get('question')||'').trim();
  if(!question) return;
  chatPending=true;
  status.textContent='جارٍ إعداد الرد…';
  const next={role:'user',content:question};
  try {
    const messages=[...conversation.slice(-6),next].map(({role,content})=>({role,content}));
    const result=await api('support/chat','POST',{messages,order_id:selectedOrder,health_topic:healthTopic});
    conversation.push(next,{role:'assistant',content:result.answer,kind:result.kind,sources:result.sources});
    verifiedOrder=result.verifiedOrder;
    healthTopic=result.topic||null;
    if(result.kind==='ai') aiReady=true;
    form.reset();
    status.textContent='';
    chatRefresh();
  } catch (error) {
    status.textContent=error.message;
  } finally {
    chatPending=false;
  }
}

function customer(){
  const options=data.orders.map(orderOption).join('');
  return `    <section class="panel"><h2>راسل فريق الصيدلية</h2><form class="support-form" data-support="ticket">
    <label class="field">موضوع التذكرة<select name="category" required><option value="">اختر موضوعًا</option>${Object.entries(categories).map(([key,name])=>`<option value="${key}">${name}</option>`).join('')}</select></label>
    ${options?`<label class="field">ربط بطلب اختياري<select name="order_id"><option value="">بدون طلب</option>${options}</select></label>`:''}
    <label class="field">رسالتك<textarea name="message" required minlength="5" maxlength="1200" rows="3" placeholder="اكتب تفاصيل المشكلة. للوصفات استخدم صفحة رفع الوصفة."></textarea></label>
    <button class="btn" type="submit">إرسال تذكرة</button>${feedback}
    </form></section></div>
    <h2 class="support-section-title">تذاكر الدعم الخاصة بي</h2><div class="orders">${tickets()}</div>`;
}
function staff(){
  const config=data.config;
  return `<div class="support-columns">
    <section class="panel"><h2>توصيات المتابعة</h2>
    ${data.recommendations.length?'<ul class="support-recs">'+data.recommendations.map(r=>`<li>${esc(r.label)} <bdi>${r.ids.map(numbers).join('، ')}</bdi></li>`).join('')+'</ul>':'<p class="muted">لا توجد متابعة متأخرة حاليًا.</p>'}
    </section>
    ${config?`<section class="panel"><h2>النيابة عند غياب الإدارة</h2><form class="support-form" data-support="absence">
    <label><input type="checkbox" name="absence" ${config.absence?'checked':''}> الإدارة غائبة</label>
    <label class="field">المسؤول المناوب<select name="deputy_id"><option value="">اختر وكيلًا</option>${data.agents.map(a=>`<option value="${a.id}" ${a.id===config.deputy_id?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label>
    <button class="btn" type="submit">حفظ إعدادات النيابة</button>${feedback}
    </form></section>`:''}</div>
    <h2 class="support-section-title">تذاكر الدعم</h2><div class="orders">${tickets()}</div>`;
}
function draw(message=''){
  root.innerHTML=`<div class="page-title"><h1>${data.access==='customer'?'مساعد الصيدلية':'مساعد الدعم'}</h1>
    <p>${data.access==='customer'?'تحقق من طلبك أو تواصل مع فريق الصيدلية.':'راجع التذاكر وتوصيات المتابعة.'}</p></div>
    ${data.access==='none'?'':chat()}<p class="support-notice" ${message?'':'hidden'} role="status">${esc(message)}</p>
    ${data.access==='customer'?customer():data.access==='none'?'<div class="empty">لا توجد لديك مناوبة دعم حاليًا.</div>':staff()}`;
  const orderSelect=root.querySelector('#support-chat-order');
  if(orderSelect) orderSelect.value=selectedOrder??'';
  chatRefresh();
}
async function reload(message){
  data=await api('support');
  draw(message);
}
root.addEventListener('click',async event=>{
  const button=event.target.closest('button[data-support]');
  if(!button) return;
  if(button.dataset.support==='handoff'){
    const form=root.querySelector('[data-support="ticket"]');
    form.elements.category.value='clinical';
    if(!form.elements.message.value.trim()) form.elements.message.value=conversation.at(-2)?.content||'';
    form.scrollIntoView({block:'center',behavior:'smooth'});
    form.elements.message.focus({preventScroll:true});
    return;
  }
  if(button.dataset.support==='reset-chat'){
    if(chatPending) return;
    conversation=[];verifiedOrder=null;healthTopic=null;
    const chatForm=root.querySelector('[data-support="chat"]');
    chatForm.reset();
    chatForm.querySelector('.support-feedback').textContent='';
    chatRefresh();
    return;
  }
  button.disabled=true;
  try {
    const action=button.dataset.support;
    if(action==='draft'){
      const form=button.closest('form');
      const field=form.elements.reply;
      if(field.value.trim() && !(await confirmDialog('استبدال النص الحالي بالمسودة المقترحة؟',{title:'استبدال نص الرد'}))) return;
      const result=await api('support/tickets/'+button.dataset.id+'/draft','POST',{});
      field.value=result.draft;
      form.querySelector('.support-feedback').textContent=result.source==='ai'?'مسودة بالذكاء الاصطناعي. راجعها قبل الإرسال.':'مسودة مقترحة. راجعها قبل الإرسال.';
      field.focus();
    }
  } catch(error){
    const feedback=button.closest('form')?.querySelector('.support-feedback');
    if(feedback) feedback.textContent=error.message;
  } finally {
    button.disabled=false;
  }
});
root.addEventListener('submit',async event=>{
  const form=event.target;
  if(!form.dataset.support) return;
  event.preventDefault();
  const button=form.querySelector('[type=submit]');
  if(button.disabled) return;
  const values=new FormData(form), type=form.dataset.support, status=form.querySelector('.support-feedback');
  button.disabled=true;
  status.textContent='';
  try {
    if(type==='chat'){
      await submitChat(form,values,status);
    } else if(type==='ticket'){
      const result=await api('support/tickets','POST',{category:values.get('category'),message:values.get('message'),order_id:Number(values.get('order_id'))||null});
      await reload('تم إرسال تذكرة الدعم '+numbers(result.id));
    } else if(type==='absence'){
      await api('support/settings','PATCH',{absence:values.has('absence'),deputy_id:Number(values.get('deputy_id'))||null});
      await reload('تم حفظ إعدادات النيابة.');
    } else if(type==='reply'){
      await api('support/tickets/'+form.dataset.id+'/reply','POST',{reply:values.get('reply')});
      await reload('أُرسل الرد إلى العميل.');
    }
  } catch(error){
    status.textContent=error.message;
  } finally {
    button.disabled=false;
  }
});
root.addEventListener('change',event=>{
  if(event.target.id!=='support-chat-order') return;
  if(chatPending){event.target.value=selectedOrder??'';return;}
  selectedOrder=Number(event.target.value)||null;
  conversation=[];verifiedOrder=null;healthTopic=null;
  chatRefresh();
});
draw();
if(data.access!=='none') {
  try {aiReady=(await api('support/ai')).ready;}
  catch {aiReady=false;}
  chatRefresh();
}
};
