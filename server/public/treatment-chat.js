/**
 * Embedded treatment-request conversation (patient <-> pharmacist).
 *
 * Shared by the patient screen (treatment-request.html) and the pharmacist
 * review workspace (prescriptions.html).
 *
 *  - Message bodies are rendered exclusively with textContent: never raw markup.
 *  - Lightweight HTTP polling every 10s with `after_id`; it pauses whenever the
 *    tab is hidden (document.hidden / visibilitychange) and resumes on focus, so
 *    it stays cheap behind a reverse proxy and inside an Android WebView.
 *  - Attachments are fetched as blobs from the permission-checked endpoint and
 *    shown through short-lived object URLs that are revoked on unmount.
 *  - Closed requests render read-only with no composer.
 */

const POLL_INTERVAL_MS=10000;
const MAX_ATTACHMENT_BYTES=5*1024*1024;
const ALLOWED_TYPES=Object.freeze(['image/jpeg','image/png','image/webp','application/pdf']);

function icon(name,className='icon'){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('class',className);
  svg.setAttribute('aria-hidden','true');
  const use=document.createElementNS(ns,'use');
  use.setAttribute('href','/icons.svg#'+name);
  svg.append(use);
  return svg;
}
function node(tag,className,text){
  const element=document.createElement(tag);
  if(className)element.className=className;
  if(text!==undefined&&text!==null)element.textContent=text;
  return element;
}
function formatTime(value){
  const date=new Date(value);
  if(Number.isNaN(date.getTime()))return '';
  try{return new Intl.DateTimeFormat('ar-YE-u-nu-latn',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(date);}
  catch{return '';}
}

export function createTreatmentChat({
  api,root,viewer,requestId,closed:initiallyClosed=false,
  endpoints=null,onStatus=()=>{},onMessageCount=()=>{}
}){
  if(typeof api?.request!=='function')throw new TypeError('A platform API client is required.');
  if(!root||typeof root.replaceChildren!=='function')throw new TypeError('A chat root element is required.');
  if(!['patient','staff'].includes(viewer))throw new TypeError('viewer must be patient or staff.');
  if(typeof requestId!=='string'||!requestId)throw new TypeError('requestId is required.');

  const base=endpoints??(viewer==='patient'
    ?{
      messages:'/customer/treatment-requests/'+encodeURIComponent(requestId)+'/messages',
      upload:'/customer/treatment-requests/attachments',
      attachment:(messageId)=>'/customer/treatment-requests/'+encodeURIComponent(requestId)+'/messages/'+encodeURIComponent(messageId)+'/attachment'
    }
    :{
      messages:'/treatment-requests/'+encodeURIComponent(requestId)+'/messages',
      upload:'/treatment-requests/attachments',
      attachment:(messageId)=>'/treatment-requests/'+encodeURIComponent(requestId)+'/messages/'+encodeURIComponent(messageId)+'/attachment'
    });

  const state={closed:initiallyClosed,messages:[],lastId:null,objectUrls:new Map(),pollTimer:null,
    pollBusy:false,pendingAttachment:null,pendingObjectUrl:null,sending:false,rendered:0};

  /* ------------------------------------------------------------- chrome */
  const head=node('div','tr-chat-head');
  const headTitle=node('strong');
  headTitle.append(icon('chat'),viewer==='patient'?'محادثة مع الصيدلي':'محادثة مباشرة مع المريض');
  const headState=node('small');
  head.append(headTitle,headState);

  const stream=node('div','tr-chat-stream');
  stream.setAttribute('role','log');
  stream.setAttribute('aria-live','polite');
  stream.setAttribute('aria-relevant','additions');

  const form=node('form','tr-chat-form');
  form.setAttribute('novalidate','');
  const inputRow=node('div','tr-chat-input-row');
  const textarea=node('textarea');
  textarea.name='body';
  textarea.rows=2;
  textarea.maxLength=2000;
  textarea.placeholder=viewer==='patient'?'اكتب استفسارك للصيدلي عن البديل أو الجرعة…':'اكتب رداً صيدلانياً للمريض…';
  textarea.setAttribute('aria-label','نص الرسالة');

  const attachLabel=node('label','tr-icon-button attach');
  attachLabel.setAttribute('title','إرفاق صورة أو مستند PDF');
  const fileInput=node('input');
  fileInput.type='file';
  fileInput.accept='image/jpeg,image/png,image/webp,application/pdf,image/*';
  fileInput.hidden=true;
  attachLabel.append(icon('paperclip'));
  attachLabel.append(fileInput);
  attachLabel.setAttribute('aria-label','إرفاق صورة محمية');

  const sendButton=node('button','tr-icon-button primary');
  sendButton.type='submit';
  sendButton.setAttribute('aria-label','إرسال الرسالة');
  sendButton.append(icon('send'));

  inputRow.append(textarea,attachLabel,sendButton);
  const pending=node('div','tr-chat-pending');
  const status=node('p','tr-status info','');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  form.append(inputRow,pending,status);
  const closedNote=node('p','tr-chat-closed','المحادثة مغلقة للقراءة فقط بعد انتهاء هذا الطلب.');

  root.replaceChildren(head,stream);
  root.append(state.closed?closedNote:form);

  function setStatus(text,kind='info'){
    status.textContent=text;
    status.className='tr-status '+kind;
  }

  /* ------------------------------------------------------------- images */
  function objectUrlFor(messageId,blob){
    const previous=state.objectUrls.get(messageId);
    if(previous)URL.revokeObjectURL(previous);
    const url=URL.createObjectURL(blob);
    state.objectUrls.set(messageId,url);
    return url;
  }

  async function attachImage(message,container){
    try{
      const blob=await api.request(base.attachment(message.id),{responseType:'blob'});
      const url=objectUrlFor(message.id,blob);
      const image=node('img','tr-bubble-image');
      image.src=url;
      image.alt='مرفق طبي محمي';
      image.loading='lazy';
      image.decoding='async';
      image.addEventListener('click',()=>openLightbox(url));
      container.append(image);
    }catch{
      container.append(node('p','tr-inline-note','تعذر تحميل المرفق المحمي.'));
    }
  }

  function openLightbox(url){
    let box=document.querySelector('.tr-lightbox');
    if(!box){
      box=node('div','tr-lightbox');
      box.hidden=true;
      const inner=node('div','tr-lightbox-inner');
      const picture=node('img');
      picture.alt='مرفق طبي محمي';
      const tools=node('div','tr-lightbox-tools');
      box.append(inner);
      inner.append(picture,tools);
      document.body.append(box);
      const close=node('button','secondary','إغلاق');
      close.type='button';
      close.addEventListener('click',()=>{box.hidden=true;});
      tools.append(close);
      box.addEventListener('click',event=>{if(event.target===box)box.hidden=true;});
      document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!box.hidden)box.hidden=true;});
      box.dataset.ready='true';
    }
    box.querySelector('img').src=url;
    box.hidden=false;
  }

  /* ------------------------------------------------------------ bubbles */
  function bubbleFor(message){
    const mine=viewer==='patient'?message.senderRole==='patient':message.senderRole==='pharmacist';
    const kind=message.senderRole==='system'?'system':mine?'patient':'staff';
    const bubble=node('article','tr-bubble '+kind);
    bubble.dataset.messageId=message.id;
    if(message.senderRole!=='system'){
      const meta=node('div','tr-bubble-meta');
      const who=node('strong','',mine?(viewer==='patient'?'أنت':'أنت (الصيدلي)'):(message.senderRole==='patient'?'المريض':'الصيدلي'));
      const when=node('span','',formatTime(message.createdAt));
      meta.append(who,when);
      bubble.append(meta);
    }
    if(message.body){
      bubble.append(node('p','tr-bubble-body',message.body));
    }
    if(message.attachment){
      if(message.attachment.mimeType==='application/pdf'){
        const link=node('a','tr-inline-note','مستند PDF محمي');
        link.href='#';
        link.addEventListener('click',async event=>{
          event.preventDefault();
          try{
            const blob=await api.request(base.attachment(message.id),{responseType:'blob'});
            const url=objectUrlFor(message.id+'-pdf',blob);
            const opened=window.open(url,'_blank','noopener');
            if(!opened)setStatus('تعذر فتح المستند؛ اسمح بالنوافذ المنبثقة أو حمّله عبر الصيدلي.',true);
          }catch{setStatus('تعذر تحميل المستند المحمي.',true);}
        });
        bubble.append(link);
      }else{
        attachImage(message,bubble);
      }
    }
    return bubble;
  }

  function renderAll(){
    stream.replaceChildren();
    if(!state.messages.length){
      stream.append(node('p','tr-chat-empty','لا توجد رسائل بعد. ابدأ المحادثة لطلب توضيح أو صورة أوضح.'));
    }
    for(const message of state.messages)stream.append(bubbleFor(message));
    state.rendered=state.messages.length;
    scrollToEnd();
  }

  function appendMessages(messages){
    if(!messages.length)return;
    const empty=stream.querySelector('.tr-chat-empty');
    if(empty)empty.remove();
    for(const message of messages){
      if(state.messages.some(existing=>existing.id===message.id))continue;
      state.messages.push(message);
      stream.append(bubbleFor(message));
    }
    scrollToEnd();
  }

  function scrollToEnd(){
    // Keep the newest message visible without animating a long scroll.
    stream.scrollTop=stream.scrollHeight;
  }

  /* ------------------------------------------------------------ polling */
  function updateHeadState(){
    headState.textContent=state.closed?'للقراءة فقط':'تحديث تلقائي كل ١٠ ثوانٍ';
  }

  async function poll(){
    if(state.pollBusy)return;
    state.pollBusy=true;
    try{
      const query=state.lastId?'?after_id='+encodeURIComponent(state.lastId):'';
      const result=await api.request(base.messages+query);
      const messages=Array.isArray(result?.messages)?result.messages:[];
      if(!state.lastId&&!state.messages.length&&!messages.length)renderAll();
      if(state.lastId&&messages.length===0){state.pollBusy=false;return;}
      appendMessages(messages);
      if(messages.length){
        const latest=messages.at(-1);
        state.lastId=latest.id;
      }
      if(!state.rendered&&!state.messages.length)renderAll();
      onMessageCount(state.messages.length);
    }catch(error){
      if(error?.status===403||error?.status===404){
        stop();
        setStatus('لم يعد هذا الطلب متاحاً لحسابك.',true);
      }
      // Transient network failures are ignored; the next tick retries.
    }finally{
      state.pollBusy=false;
      schedulePoll();
    }
  }

  function schedulePoll(){
    clearTimeout(state.pollTimer);
    state.pollTimer=null;
    if(state.destroyed||document.hidden||state.closed)return;
    state.pollTimer=setTimeout(poll,POLL_INTERVAL_MS);
  }

  function onVisibility(){
    if(document.hidden){clearTimeout(state.pollTimer);state.pollTimer=null;}
    else if(!state.closed&&!state.destroyed)poll();
  }
  document.addEventListener('visibilitychange',onVisibility);

  /* --------------------------------------------------------------- send */
  function clearPending(){
    if(state.pendingObjectUrl)URL.revokeObjectURL(state.pendingObjectUrl);
    state.pendingObjectUrl=null;
    state.pendingAttachment=null;
    pending.replaceChildren();
    fileInput.value='';
  }

  function showPending(file){
    pending.replaceChildren();
    const label=node('span','','مرفق جاهز: '+(file.name||'ملف'));
    const remove=node('button','secondary','إزالة');
    remove.type='button';
    remove.addEventListener('click',clearPending);
    if(file.type.startsWith('image/')){
      state.pendingObjectUrl=URL.createObjectURL(file);
      const preview=node('img');
      preview.src=state.pendingObjectUrl;
      preview.alt='معاينة المرفق';
      pending.append(preview);
    }
    pending.append(label,remove);
  }

  fileInput.addEventListener('change',async()=>{
    const file=fileInput.files?.[0];
    if(!file)return;
    if(!ALLOWED_TYPES.includes(file.type)){
      setStatus('المرفقات المسموحة: JPG أو PNG أو WebP أو PDF.',true);fileInput.value='';return;
    }
    if(!file.size||file.size>MAX_ATTACHMENT_BYTES){
      setStatus('الحد الأقصى للمرفق 5 ميغابايت.',true);fileInput.value='';return;
    }
    setStatus('جارٍ رفع المرفق المحمي…','info');
    try{
      const result=await api.request(base.upload,{method:'POST',rawBody:file,contentType:file.type});
      state.pendingAttachment=result.attachment;
      showPending(file);
      setStatus('تم رفع المرفق. أضف نصاً إن رغبت ثم أرسل.','info');
    }catch(error){
      fileInput.value='';
      setStatus(error.message||'تعذر رفع المرفق.',true);
    }
  });

  textarea.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();form.requestSubmit();}
  });

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(state.closed||state.sending)return;
    const body=textarea.value.trim();
    if(!body&&!state.pendingAttachment){setStatus('اكتب رسالة أو أرفق صورة قبل الإرسال.',true);return;}
    state.sending=true;
    sendButton.disabled=true;
    textarea.disabled=true;
    setStatus('جارٍ الإرسال…','info');
    try{
      const result=await api.request(base.messages,{method:'POST',
        body:{body:body||null,attachment:state.pendingAttachment??null}});
      textarea.value='';
      clearPending();
      if(result?.message){
        appendMessages([result.message]);
        state.lastId=result.message.id;
        onMessageCount(state.messages.length);
      }
      setStatus('تم إرسال الرسالة.','info');
      if(result?.status&&typeof onStatus==='function')onStatus(result.status);
    }catch(error){
      setStatus(error.message||'تعذر إرسال الرسالة.',true);
    }finally{
      state.sending=false;
      sendButton.disabled=false;
      textarea.disabled=false;
      textarea.focus();
    }
  });

  /* --------------------------------------------------------------- API */
  let destroyed=false;
  Object.defineProperty(state,'destroyed',{get:()=>destroyed});

  async function start(){
    updateHeadState();
    try{
      const result=await api.request(base.messages);
      const messages=Array.isArray(result?.messages)?result.messages:[];
      state.messages=messages;
      state.lastId=messages.at(-1)?.id??null;
      renderAll();
      onMessageCount(state.messages.length);
    }catch(error){
      stream.replaceChildren(node('p','tr-chat-empty',error.message||'تعذر تحميل المحادثة.'));
    }
    schedulePoll();
    return api;
  }

  function stop(){
    clearTimeout(state.pollTimer);
    state.pollTimer=null;
  }

  function setClosed(value){
    state.closed=Boolean(value);
    updateHeadState();
    if(state.closed){
      stop();
      form.replaceWith(closedNote);
    }
  }

  function destroy(){
    stop();
    destroyed=true;
    document.removeEventListener('visibilitychange',onVisibility);
    for(const url of state.objectUrls.values())URL.revokeObjectURL(url);
    state.objectUrls.clear();
    if(state.pendingObjectUrl)URL.revokeObjectURL(state.pendingObjectUrl);
  }

  return Object.freeze({start,stop,setClosed,destroy,refresh:poll,
    get messageCount(){return state.messages.length;}});
}
