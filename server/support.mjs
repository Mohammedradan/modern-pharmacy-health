import { chatMessages, generateSupport, modelReady, needsClinicalStaff, selectHealthCard, supportLanguage } from './support-ai.mjs';
import { healthSignal, healthTopics, isHealthFollowUp, healthAnswer } from './health-knowledge.mjs';

const categories = {
  delivery: 'التوصيل',
  complaint: 'شكوى',
  account: 'مشكلة في الحساب أو التطبيق',
  clinical: 'سؤال دوائي أو وصفة',
  other: 'أخرى'
};
const topics = {
  upload: 'من الصفحة الرئيسية اختر «ارفع صورة الوصفة». أرفق صورة JPG أو PNG لا تتجاوز 5 ميغابايت، ثم أدخل بيانات التوصيل وأرسل الطلب.',
  search: 'أدخل اسم الدواء بالعربية أو الإنجليزية في خانة البحث. إذا لم يظهر، اختر «اطلب دواءً بالاسم» ليراجع الفريق توفره.',
  track: 'افتح «تتبع الطلب» للاطلاع على حالة طلبك وسجل التحديثات.'
};
const statuses = {pending:'بانتظار المراجعة', ready:'جاهز للتعيين', assigned:'مع وكيل التوصيل', delivering:'في الطريق', delivered:'تم التسليم', cancelled:'ملغي'};

const supportOrderLabels = {
  Arabic: statuses,
  German: {pending:'Wartet auf Prüfung',ready:'Bereit für die Zuweisung',assigned:'Zusteller zugewiesen',delivering:'Unterwegs',delivered:'Zugestellt',cancelled:'Storniert'},
  English: {pending:'Awaiting review',ready:'Ready to assign',assigned:'Courier assigned',delivering:'Out for delivery',delivered:'Delivered',cancelled:'Cancelled'}
};
const statusQuestion=/\bstatus\b|where is (?:my|the) order|wo ist (?:meine|die) bestellung|حالة الطلب|وين طلبي|أين طلبي/iu;
const unsupportedDelay=/\b(?:delayed|overdue|verspätet|verzögert)\b|متأخر|تأخر الطلب/iu;

export function createSupport({get,all,run,tx,authorize,body,send,fail}) {
  function settings() {
    return get('SELECT absence,deputy_id FROM support_settings WHERE id=1');
  }
  function scope(user) {
    const config=settings();
    return user.role==='admin'?'manager':user.role==='customer'?'customer':
      config.absence && config.deputy_id===user.id?'deputy':'none';
  }
  function requireStaff(user) {
    const access=scope(user);
    if (access!=='manager' && access!=='deputy') fail(403,'ليست لديك صلاحية لمتابعة الدعم.');
    return access;
  }
  function ticketForStaff(user,id) {
    const access=requireStaff(user);
    const ticket=get('SELECT * FROM support_tickets WHERE id=?',id);
    if (!ticket || (access==='deputy' && (ticket.assignee_id!==user.id || ticket.category==='clinical'))) fail(404,'التذكرة غير موجودة.');
    return ticket;
  }
  function list(user) {
    const access=scope(user), config=settings();
    if (access==='none') return {access};
    if (access==='customer') {
      return {access, orders:all('SELECT id,state FROM orders WHERE customer_id=? ORDER BY id DESC LIMIT 100',user.id),
        tickets:all('SELECT id,category,created,order_id,message,reply,replied FROM support_tickets WHERE customer_id=? ORDER BY id DESC',user.id)};
    }
    const cols='id,category,created,order_id,message,reply,replied,assignee_id';
    const tickets=access==='manager'?all('SELECT '+cols+' FROM support_tickets ORDER BY replied IS NOT NULL,id DESC'):
      all('SELECT '+cols+' FROM support_tickets WHERE assignee_id=? AND category<>? ORDER BY replied IS NOT NULL,id DESC',user.id,'clinical');
    const recommendations=[];
    const waiting=tickets.filter(t=>!t.replied && t.created<=new Date(Date.now()-30*60000).toISOString());
    if (waiting.length) recommendations.push({label:'راجع تذاكر الدعم المفتوحة منذ 30 دقيقة أو أكثر.',kind:'tickets',ids:waiting.map(t=>t.id).slice(0,10)});
    if (access==='manager') {
      const tasks=[
        ['ready',30,'عيّن وكيل توصيل للطلبات الجاهزة التي تنتظر منذ 30 دقيقة أو أكثر.'],
        ['delivering',120,'تحقق مع الوكيل من الطلبات التي مضى على خروجها ساعتان أو أكثر.']
      ];
      for (const [state,minutes,label] of tasks) {
        const ids=all("SELECT o.id FROM orders o WHERE o.state=? AND (SELECT max(created) FROM order_events WHERE order_id=o.id AND state=?) <= datetime('now',?) ORDER BY o.id LIMIT 10",state,state,'-'+minutes+' minutes').map(o=>o.id);
        if (ids.length) recommendations.push({label,kind:'orders',ids});
      }
    }
    return {access,tickets,recommendations,...(access==='manager'?{config,
      agents:all("SELECT id,name FROM users WHERE role='agent' ORDER BY id")}: {})};
  }

  return async ({req,res,path,method,user}) => {
    authorize(user);
    if (method==='GET' && path==='/api/support') return send(res,200,list(user));
    if (method==='GET' && path==='/api/support/ai') {
      if (scope(user)==='none') fail(403,'ليست لديك صلاحية لمتابعة الدعم.');
      return send(res,200,{ready:await modelReady()});
    }
    if (method==='POST' && path==='/api/support/chat') {
      const access=scope(user);
      if (access==='none') fail(403,'ليست لديك صلاحية لمتابعة الدعم.');
      const input=await body(req);
      const messages=chatMessages(input.messages);
      if (!messages) fail(400,'اكتب رسالة قصيرة وأعد المحاولة.');
      const question=messages.at(-1).content;
      const language=supportLanguage(question);
      let context={}, verifiedOrder=null;
      if (access==='customer' && input.order_id!=null) {
        const id=input.order_id;
        const order=Number.isSafeInteger(id) && get('SELECT state FROM orders WHERE id=? AND customer_id=?',id,user.id);
        if (!order) fail(404,'الطلب غير موجود.');
        context={confirmedOrderStatus:supportOrderLabels[language][order.state]};
        verifiedOrder={id,state:order.state};
      }
      const signal=healthSignal(question);
      const prior=input.health_topic;
      const remembered=!signal?.named && typeof prior==='string' && healthTopics.includes(prior) && isHealthFollowUp(question)?prior:null;
      if (signal || remembered || needsClinicalStaff(question)) {
        const intent=signal||{kind:'information',topic:null};
        if (intent.kind==='urgent') return send(res,200,{...healthAnswer(language,intent),verifiedOrder:null});
        const topic=intent.topic||remembered;
        const selected=intent.named&&!topic?null:await selectHealthCard({userId:user.id,messages,topics:healthTopics,topic});
        if (scope(user)!==access) fail(403,'تغيّرت صلاحيات الدعم. افتح الصفحة من جديد.');
        const result=healthAnswer(language,intent,topic||selected?.topic,selected?.focus);
        return send(res,200,{...result,verifiedOrder:null});
      }
      if (access!=='customer') {
        const view=list(user);
        context={openTickets:view.tickets.filter(t=>!t.replied).length,recommendations:view.recommendations};
      }
      const result=await generateSupport({userId:user.id,messages,context,mode:access==='customer'?'customer':'staff'});
      if (result.busy) fail(429,'المساعد مشغول الآن. أعد المحاولة بعد قليل.');
      if (!result.answer) fail(503,'نموذج الذكاء الاصطناعي غير متاح حاليًا. يمكنك إرسال تذكرة لفريق الدعم.');
      if (scope(user)!==access) fail(403,'تغيّرت صلاحيات الدعم. افتح الصفحة من جديد.');
      if (verifiedOrder && (unsupportedDelay.test(result.answer) ||
          (statusQuestion.test(question) && !result.answer.toLowerCase().includes(context.confirmedOrderStatus.toLowerCase())))) {
        return send(res,200,{answer:context.confirmedOrderStatus,kind:'verified',verifiedOrder});
      }
      return send(res,200,{answer:result.answer,kind:'ai',verifiedOrder});
    }
    if (method==='POST' && path==='/api/support/help') {
      authorize(user,'customer');
      const {topic,order_id}=await body(req);
      if (typeof topic==='string' && Object.hasOwn(topics,topic)) return send(res,200,{answer:topics[topic]});
      if (topic==='status' && Number.isSafeInteger(order_id)) {
        const order=get('SELECT state FROM orders WHERE id=? AND customer_id=?',order_id,user.id);
        if (!order) fail(404,'الطلب غير موجود.');
        return send(res,200,{answer:'حالة الطلب: '+statuses[order.state]+'.'});
      }
      fail(400,'اختر موضوع المساعدة.');
    }
    if (method==='POST' && path==='/api/support/tickets') {
      authorize(user,'customer');
      const {category,message,order_id}=await body(req);
      if (typeof category!=='string' || !Object.hasOwn(categories,category) || typeof message!=='string' || message.trim().length<5 || message.length>1200) fail(400,'اختر الفئة واكتب رسالة من 5 إلى 1200 حرف.');
      if (order_id!=null && (!Number.isSafeInteger(order_id)||!get('SELECT id FROM orders WHERE id=? AND customer_id=?',order_id,user.id))) fail(404,'الطلب غير موجود.');
      const id=tx(()=>{
        const config=settings();
        const assignee=category!=='clinical' && config.absence?config.deputy_id:null;
        return Number(run('INSERT INTO support_tickets(customer_id,category,message,order_id,assignee_id,created) VALUES(?,?,?,?,?,?)',
          user.id,category,message.trim(),order_id??null,assignee,new Date().toISOString()).lastInsertRowid);
      });
      return send(res,201,{id});
    }
    if (method==='PATCH' && path==='/api/support/settings') {
      authorize(user,'admin');
      const {absence,deputy_id}=await body(req);
      if (typeof absence!=='boolean' || (absence && deputy_id==null) ||
          (deputy_id!=null && (!Number.isSafeInteger(deputy_id)||!get("SELECT id FROM users WHERE id=? AND role='agent'",deputy_id)))) fail(400,'اختر وكيلًا ليكون مسؤول الدعم أثناء الغياب.');
      tx(()=>{
        run('UPDATE support_settings SET absence=?,deputy_id=? WHERE id=1',Number(absence),deputy_id??null);
        run("UPDATE support_tickets SET assignee_id=? WHERE replied IS NULL AND category<>'clinical'",absence?deputy_id:null);
      });
      return send(res,200,{ok:true});
    }
    const action=/^\/api\/support\/tickets\/(\d+)\/(draft|reply)$/.exec(path);
    if (action && method==='POST') {
      const id=Number(action[1]);
      if (action[2]==='draft') {
        const ticket=ticketForStaff(user,id);
        if (ticket.replied) fail(409,'سبق الرد على هذه التذكرة.');
        if (ticket.category==='clinical') return send(res,200,{
          draft:'أحيل سؤالك إلى فريق الصيدلية للمراجعة.',source:'template'
        });
        const order=ticket.order_id && get('SELECT state FROM orders WHERE id=? AND customer_id=?',ticket.order_id,ticket.customer_id);
        const result=await generateSupport({userId:user.id,mode:'draft',
          context:{category:ticket.category,confirmedOrderStatus:order?supportOrderLabels[supportLanguage(ticket.message)][order.state]:null},
          messages:[{role:'user',content:ticket.message}]});
        const current=ticketForStaff(user,id);
        if (current.replied) fail(409,'سبق الرد على هذه التذكرة.');
        if (result.busy) fail(429,'المساعد مشغول الآن. أعد المحاولة بعد قليل.');
        if (!result.answer) fail(503,'نموذج الذكاء الاصطناعي غير متاح حاليًا. يمكنك كتابة الرد يدويًا.');
        return send(res,200,{draft:result.answer,source:'ai'});
      }
      const {reply}=await body(req);
      if (typeof reply!=='string'||!reply.trim()||reply.length>1500) fail(400,'اكتب ردًا يصل إلى 1500 حرف.');
      tx(()=>{
        const ticket=ticketForStaff(user,id);
        if (ticket.replied) fail(409,'سبق الرد على هذه التذكرة.');
        run('UPDATE support_tickets SET reply=?,replied=?,replied_by=? WHERE id=?',reply.trim(),new Date().toISOString(),user.id,id);
      });
      return send(res,200,{ok:true});
    }
    fail(404,'الصفحة غير موجودة.');
  };
}
