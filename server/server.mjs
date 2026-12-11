import { createServer } from 'node:http';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSupport } from './support.mjs';
import { categories, seed } from './public/catalog.js';
import { createPlatformProxy } from './src/platform/http-proxy.js';

const base = fileURLToPath(new URL('.', import.meta.url));
const data = process.env.PHARMACY_DATA || join(base, 'data');
mkdirSync(data, {recursive:true});
const db = new DatabaseSync(join(data, 'pharmacy.sqlite'));
db.exec(readFileSync(join(base,'schema.sql'),'utf8'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
const get = (sql,...args) => db.prepare(sql).get(...args);
const all = (sql,...args) => db.prepare(sql).all(...args);
const run = (sql,...args) => db.prepare(sql).run(...args);
function tx(work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function passwordHash(value, salt=randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(value,salt,64).toString('hex');
}
function correctPassword(raw, stored) {
  return timingSafeEqual(Buffer.from(stored),Buffer.from(passwordHash(raw,stored.split(':')[0])));
}
const demos = {
  customer:['عميل تجريبي','customer@demo.test'],
  admin:['إدارة الصيدلية','admin@demo.test'],
  agent:['وكيل التوصيل','agent@demo.test']
};
tx(() => {
  if (!get('SELECT id FROM products LIMIT 1')) {
    for (const row of seed) run('INSERT INTO products(name,english,category,price,stock,image) VALUES(?,?,?,?,?,?)',...row);
  }
  for (const [role,[name,email]] of Object.entries(demos)) {
    if (!get('SELECT id FROM users WHERE email=?',email)) {
      run('INSERT INTO users(name,email,password,role) VALUES(?,?,?,?)',name,email,passwordHash('PharmacyDemo2026!'),role);
    }
  }
});
const digest = token => createHash('sha256').update(token).digest('hex');
const cookieToken = req => /(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
function session(req) {
  const token = cookieToken(req);
  return token && get('SELECT users.id,name,email,role FROM users JOIN sessions ON users.id=user_id WHERE token=? AND expires>?',digest(token),Date.now());
}
function authorize(user, ...roles) {
  if (!user) fail(401,'سجّل الدخول للمتابعة.');
  if (roles.length && !roles.includes(user.role)) fail(403,'ليست لديك صلاحية لهذه العملية.');
}
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
const str = (v,max) => typeof v==='string' ? v.trim().slice(0,max) : '';
function bounded(v,min,max) { return Number.isInteger(v) && v>=min && v<=max; }
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415,'تنسيق الطلب غير مدعوم.');
  let size=0;
  const chunks=[];
  for await (const part of req) {
    size+=part.length;
    if (size>7_100_000) fail(413,'حجم الملف أكبر من الحد المسموح.');
    chunks.push(part);
  }
  try {
    const result=JSON.parse(Buffer.concat(chunks).toString());
    if (result && typeof result==='object' && !Array.isArray(result)) return result;
  } catch {}
  fail(400,'تعذر قراءة الطلب.');
}
function photo(data) {
  if (!data) return null;
  const parsed=/^data:(image\/(?:jpeg|png));base64,([a-zA-Z0-9+/]+={0,2})$/.exec(data);
  if (!parsed) fail(400,'اختر صورة بصيغة JPG أو PNG.');
  const bytes=Buffer.from(parsed[2],'base64');
  if (bytes.length>5*1024*1024) fail(413,'الحد الأقصى للصورة 5 ميغابايت.');
  const header=parsed[1]==='image/png' ? '89504e470d0a1a0a' : 'ffd8ff';
  if (!bytes.toString('hex',0,header.length/2).startsWith(header)) fail(400,'تعذر قراءة صورة الوصفة.');
  return [parsed[1],bytes];
}
function createOrder(user, input) {
  const name=str(input.name,120), phone=str(input.phone,40), address=str(input.address,350);
  if (!name || !/^[+\d٠-٩۰-۹()\s-]{6,40}$/.test(phone) || address.length<5) fail(400,'أدخل الاسم ورقم الهاتف وعنوان التوصيل.');
  const kind=input.kind;
  if (!['catalog','request'].includes(kind)) fail(400,'نوع الطلب غير صالح.');
  const request=kind==='request'?str(input.request,600):'';
  const image=kind==='request'?photo(input.image):null;
  if (kind==='request' && !request && !image) fail(400,'أدخل اسم الدواء أو أرفق صورة الوصفة.');
  const items=kind==='catalog'?input.items:[];
  if (!Array.isArray(items) || (kind==='catalog' && (!items.length || items.length>50))) fail(400,'أضف منتجات إلى السلة.');
  return tx(() => {
    const unique=new Set();
    const rows=items.map(({id,quantity}={})=>{
      if (!bounded(id,1,Number.MAX_SAFE_INTEGER) || !bounded(quantity,1,99) || unique.has(id)) fail(400,'تحقق من كميات السلة.');
      unique.add(id);
      const p=get('SELECT * FROM products WHERE id=? AND active=1',id);
      if (!p || p.stock<quantity) fail(409,'تغيّر توفر أحد المنتجات. راجع السلة.');
      return {...p,quantity};
    });
    const total=rows.reduce((sum,p)=>sum+p.price*p.quantity,0);
    const id=Number(run('INSERT INTO orders(customer_id,kind,name,phone,address,request,total) VALUES(?,?,?,?,?,?,?)',
      user.id,kind,name,phone,address,request,total).lastInsertRowid);
    for (const p of rows) {
      run('INSERT INTO order_items VALUES(?,?,?,?,?)',id,p.id,p.name,p.price,p.quantity);
      run('UPDATE products SET stock=stock-? WHERE id=?',p.quantity,p.id);
    }
    if (image) run('INSERT INTO prescriptions VALUES(?,?,?)',id,...image);
    run('INSERT INTO order_events(order_id,actor_id,state) VALUES(?,?,?)',id,user.id,'pending');
    return {id};
  });
}
function listOrders(user) {
  const filter={customer:'WHERE o.customer_id=?',agent:'WHERE o.agent_id=?',admin:''}[user.role];
  const args=filter?[user.id]:[];
  return all('SELECT o.*, u.name AS agent, EXISTS(SELECT 1 FROM prescriptions WHERE order_id=o.id) AS has_image FROM orders o LEFT JOIN users u ON u.id=o.agent_id '+filter+' ORDER BY o.id DESC',...args).map(o=>{
    if (user.role==='agent') { delete o.request; delete o.has_image; }
    return {...o,items:all('SELECT name,unit_price,quantity FROM order_items WHERE order_id=?',o.id),
      events:all('SELECT state,created FROM order_events WHERE order_id=? ORDER BY id',o.id)};
  });
}
function updateOrder(user,id,{state,agent_id,total}) {
  return tx(() => {
    const order=get('SELECT * FROM orders WHERE id=?',id);
    if (!order || (user.role==='agent' && order.agent_id!==user.id)) fail(404,'الطلب غير موجود.');
    const transitions=user.role==='agent'?{assigned:['delivering'],delivering:['delivered']}:
      {pending:['ready','cancelled'],ready:['assigned','cancelled'],assigned:['cancelled']};
    if (!transitions[order.state]?.includes(state)) fail(409,'لا يمكن الانتقال إلى هذه الحالة.');
    let agent=order.agent_id, price=order.total;
    if (state==='assigned') {
      if (!get("SELECT id FROM users WHERE id=? AND role='agent'",Number(agent_id)||0)) fail(400,'اختر وكيل توصيل.');
      agent=Number(agent_id);
    }
    if (state==='ready' && order.kind==='request') {
      if (!bounded(total,0,100000000)) fail(400,'أدخل إجمالي الطلب.');
      price=total;
    }
    if (state==='cancelled') run('UPDATE products SET stock=stock+(SELECT quantity FROM order_items WHERE order_id=? AND product_id=products.id) WHERE id IN (SELECT product_id FROM order_items WHERE order_id=?)',id,id);
    run('UPDATE orders SET state=?,agent_id=?,total=? WHERE id=?',state,agent,price,id);
    run('INSERT INTO order_events(order_id,actor_id,state) VALUES(?,?,?)',id,user.id,state);
    return {ok:true};
  });
}
function product(input,id) {
  const name=str(input.name,100), english=str(input.english,100);
  const {category,price,stock}=input;
  if (!name || !categories.slice(1).some(([key])=>key===category) || !bounded(price,0,100000000) || !bounded(stock,0,1000000)) fail(400,'تحقق من اسم المنتج والفئة والسعر والمخزون.');
  const image={med:1,well:2,tools:3,care:4}[category];
  const fields=[name,english,category,price,stock,image,input.active===false?0:1];
  if (!id) { run('INSERT INTO products(name,english,category,price,stock,image,active) VALUES(?,?,?,?,?,?,?)',...fields); return {ok:true}; }
  if (!run('UPDATE products SET name=?,english=?,category=?,price=?,stock=?,image=?,active=? WHERE id=?',...fields,id).changes) fail(404,'المنتج غير موجود.');
  return {ok:true};
}
function send(res,status,value) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp'};
const support=createSupport({get,all,run,tx,authorize,body,send,fail});
const platformProxy=createPlatformProxy({
  upstreamUrl:process.env.PHARMACY_PLATFORM_PROXY_URL||'http://127.0.0.1:3211'
});
const server=createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const path=new URL(req.url,'http://localhost').pathname, method=req.method;
    if (path.startsWith('/api/v1/')) return platformProxy(req,res);
    if (!path.startsWith('/api/')) {
      const filename=path==='/'?'index.html':path.slice(1);
      if (method!=='GET' || !/^[\w.-]+$/.test(filename) || !mime[extname(filename)]) fail(404,'الصفحة غير موجودة.');
      let bytes;
      try { bytes=readFileSync(join(base,'public',filename)); } catch { fail(404,'الملف غير موجود.'); }
      res.writeHead(200,{'Content-Type':mime[extname(filename)]}); res.end(bytes); return;
    }
    const user=session(req);
    if (method==='GET' && path==='/api/me') return send(res,200,user||null);
    if (method==='GET' && path==='/api/products') return send(res,200,all('SELECT * FROM products WHERE active=1 ORDER BY id'));
    if (method==='POST' && ['/api/login','/api/register','/api/demo'].includes(path)) {
      const data=await body(req);
      let account;
      if (path==='/api/demo') {
        const demo=Object.hasOwn(demos,data.role)?demos[data.role]:null;
        if (!demo) fail(400,'اختر الحساب التجريبي.');
        account=get('SELECT id,name,email,role FROM users WHERE email=?',demo[1]);
      } else {
        const email=str(data.email,200).toLowerCase(), password=str(data.password,200);
        if (path==='/api/register') {
          const name=str(data.name,120);
          if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8) fail(400,'أدخل الاسم والبريد وكلمة مرور من 8 أحرف على الأقل.');
          if (get('SELECT id FROM users WHERE email=?',email)) fail(409,'هذا البريد مسجل بالفعل.');
          run("INSERT INTO users(name,email,password,role) VALUES(?,?,?,'customer')",name,email,passwordHash(password));
        }
        account=get('SELECT id,name,email,role,password FROM users WHERE email=?',email);
        if (!account || !correctPassword(password,account.password)) fail(401,'البريد أو كلمة المرور غير صحيحة.');
        delete account.password;
      }
      const token=randomBytes(32).toString('hex');
      const old=cookieToken(req);
      if (old) run('DELETE FROM sessions WHERE token=?',digest(old));
      run('DELETE FROM sessions WHERE expires<=?',Date.now());
      run('INSERT INTO sessions VALUES(?,?,?)',digest(token),account.id,Date.now()+86400000);
      res.setHeader('Set-Cookie','session='+token+'; Path=/; SameSite=Strict; HttpOnly; Max-Age=86400');
      return send(res,200,account);
    }
    if (method==='POST' && path==='/api/logout') {
      const token=cookieToken(req);
      if (token) run('DELETE FROM sessions WHERE token=?',digest(token));
      res.setHeader('Set-Cookie','session=; Path=/; SameSite=Strict; HttpOnly; Max-Age=0');
      return send(res,200,{ok:true});
    }
    if (path==='/api/support' || path.startsWith('/api/support/')) return await support({req,res,path,method,user});
    authorize(user);
    if (path==='/api/orders' && method==='GET') return send(res,200,listOrders(user));
    if (path==='/api/orders' && method==='POST') {
      authorize(user,'customer'); return send(res,201,createOrder(user,await body(req)));
    }
    if (path==='/api/admin' && method==='GET') {
      authorize(user,'admin');
      return send(res,200,{products:all('SELECT * FROM products ORDER BY id'),agents:all("SELECT id,name,email FROM users WHERE role='agent' ORDER BY id"),customers:all("SELECT id,name,email FROM users WHERE role='customer' ORDER BY id")});
    }
    if (path==='/api/agents' && method==='POST') {
      authorize(user,'admin');
      const input=await body(req);
      const name=str(input.name,120), email=str(input.email,200).toLowerCase(), password=str(input.password,200);
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8) fail(400,'تحقق من بيانات الوكيل وكلمة المرور.');
      if (get('SELECT id FROM users WHERE email=?',email)) fail(409,'هذا البريد مسجل بالفعل.');
      run("INSERT INTO users(name,email,password,role) VALUES(?,?,?,'agent')",name,email,passwordHash(password));
      return send(res,201,{ok:true});
    }
    const order=/^\/api\/orders\/(\d+)(\/image)?$/.exec(path);
    if (order && method==='GET' && order[2]) {
      authorize(user,'customer','admin');
      const owner=get('SELECT customer_id FROM orders WHERE id=?',Number(order[1]));
      if (!owner || (user.role!=='admin' && owner.customer_id!==user.id)) fail(404,'الصورة غير موجودة.');
      const image=get('SELECT mime,image FROM prescriptions WHERE order_id=?',Number(order[1]));
      if (!image) fail(404,'الصورة غير موجودة.');
      res.writeHead(200,{'Content-Type':image.mime,'Cache-Control':'private, no-store'}); res.end(image.image); return;
    }
    if (order && method==='PATCH' && !order[2]) {
      authorize(user,'admin','agent'); return send(res,200,updateOrder(user,Number(order[1]),await body(req)));
    }
    const item=/^\/api\/products(?:\/(\d+))?$/.exec(path);
    if (item && ((method==='POST' && !item[1]) || (method==='PATCH' && item[1]))) {
      authorize(user,'admin'); return send(res,200,product(await body(req),item[1]?Number(item[1]):null));
    }
    fail(404,'الصفحة غير موجودة.');
  } catch (error) {
    if (!error.status) console.error(error);
    send(res,error.status||500,{error:error.status?error.message:'حدث خطأ. حاول مجددًا.'});
  }
});
const port=Number(process.env.PHARMACY_PORT||3210);
const host=process.env.PHARMACY_HOST||'127.0.0.1';
server.listen(port,host,()=>console.log('Pharmacy running at http://'+host+':'+server.address().port));
