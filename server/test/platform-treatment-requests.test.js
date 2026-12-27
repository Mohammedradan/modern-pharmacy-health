import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readdirSync,existsSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateDatabase} from '../src/platform/data/migrations.js';
import {bootstrapPlatform} from '../src/platform/runtime/bootstrap.js';
import {createSession} from '../src/platform/auth/authentication.js';
import {createCustomer} from '../src/platform/orders/service.js';
import {linkCustomerAccount} from '../src/platform/customers/accounts.js';
import {createCatalogProduct,setBranchProductPrice} from '../src/platform/catalog/service.js';
import {createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt} from '../src/platform/inventory/service.js';
import {createStorefrontHttpHandlers} from '../src/platform/storefront/http-storefront.js';
import {createTreatmentRequestsHttpHandlers} from '../src/platform/treatment-requests/http-treatment-requests.js';

const now='2026-06-01T00:00:00.000Z',origin='https://pharmacy.example.test';
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const name=Buffer.from(type),length=Buffer.alloc(4),crc=Buffer.alloc(4);length.writeUInt32BE(data.length);const body=Buffer.concat([name,data]);crc.writeUInt32BE(crc32(body));return Buffer.concat([length,body,crc]);}
function png(){const signature=Buffer.from([137,80,78,71,13,10,26,10]),header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',Buffer.from([0x78,0x9c,0x63,0,0,0,2,0,1])),chunk('IEND',Buffer.alloc(0))]);}
function uuid(){return crypto.randomUUID();}

function sessionHeaders(db,userId){
 const session=createSession(db,{userId,now});
 return {origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken};
}

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'platform-treatment-'));
 const dbPath=join(dir,'db.sqlite'),storageDir=join(dir,'private'),publicDir=join(dir,'public');
 mkdirSync(publicDir,{recursive:true});
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 migrateDatabase({dbPath});
 const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001',now});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const ownerHeaders=sessionHeaders(db,boot.userId);

 const customer=createCustomer(db,{actorUserId:boot.userId,branchId:boot.branchId,displayName:'مريض أول',phone:'777123456',idempotencyKey:'tr-customer-0001',now});
 db.prepare('INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at) VALUES(?,?,?,1,?,?)').run('tr-patient-1','مريض أول','+967777123456',now,now);
 linkCustomerAccount(db,{actorUserId:boot.userId,branchId:boot.branchId,customerId:customer.id,userId:'tr-patient-1',verificationNote:'تم التحقق من الهوية شخصياً في الصيدلية.',now});
 const patientHeaders=sessionHeaders(db,'tr-patient-1');

 const second=createCustomer(db,{actorUserId:boot.userId,branchId:boot.branchId,displayName:'مريض ثانٍ',phone:'777123457',idempotencyKey:'tr-customer-0002',now});
 db.prepare('INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at) VALUES(?,?,?,1,?,?)').run('tr-patient-2','مريض ثانٍ','+967777123457',now,now);
 linkCustomerAccount(db,{actorUserId:boot.userId,branchId:boot.branchId,customerId:second.id,userId:'tr-patient-2',verificationNote:'تم التحقق من هوية العميل الثاني شخصياً.',now});
 const otherPatientHeaders=sessionHeaders(db,'tr-patient-2');

 function staff(id,roleId){
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(id,id,now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(boot.branchId,id,now,boot.userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
   .run(id+'-role',id,roleId,boot.branchId,now,boot.userId);
  return sessionHeaders(db,id);
 }
 // The bootstrapped owner is additionally a branch pharmacist here so that the
 // "pharmacist-only" verification rule is exercised by a genuine pharmacist role.
 db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
  .run('owner-pharmacist-role',boot.userId,'role-pharmacist',boot.branchId,now,boot.userId);
 const pharmacistHeaders=ownerHeaders;
 const agentHeaders=staff('tr-agent','role-support-agent');

 function product(sku,name,price,requiresPrescription=false){
  const created=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku,name,
   baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',requiresPrescription,now});
  setBranchProductPrice(db,{actorUserId:boot.userId,branchId:boot.branchId,productId:created.id,
   productUnitId:created.baseProductUnitId,currencyCode:'YER',amountMinor:price,effectiveAt:now,
   idempotencyKey:'tr-price-'+sku,now});
  return created;
 }
 function stock(target,prefix){
  const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:prefix+'-MAIN',name:'المخزن',
   locationType:'saleable',idempotencyKey:prefix+'-loc',now});
  const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:prefix+'-GR',
   sourceType:'opening',receivedAt:now,idempotencyKey:prefix+'-rec',now});
  addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:target.id,
   productUnitId:target.baseProductUnitId,quantityNumerator:20,batchNumber:prefix+'-LOT',expiryDate:'2027-01-01',
   locationId:location.id,unitCostScaled:'1000000',idempotencyKey:prefix+'-line',now});
  postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,idempotencyKey:prefix+'-post',now});
 }
 const storefrontHandler=createStorefrontHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(now)});
 async function publish(target,headers=ownerHeaders){
  const res=await storefrontHandler({method:'PATCH',path:'/api/v1/branches/'+boot.branchId+'/storefront/products/'+target.id,
   headers,body:{isVisible:true}});
  assert.equal(res.status,200,JSON.stringify(res.body));
  return res;
 }
 const handler=createTreatmentRequestsHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(now),storageDir,publicDir});
 return {dir,db,storageDir,publicDir,...boot,handler,storefrontHandler,publish,ownerHeaders,patientHeaders,otherPatientHeaders,pharmacistHeaders,agentHeaders,product,stock,staff};
}

async function enableStorefront(f){
 const res=await f.storefrontHandler({method:'PATCH',path:'/api/v1/branches/'+f.branchId+'/storefront',headers:f.ownerHeaders,
  body:{isEnabled:true,defaultCurrencyCode:'YER',allowPickup:true,allowDelivery:true}});
 assert.equal(res.status,200);
}

async function createImageRequest(f,{headers=f.patientHeaders,note='أحتاج هذا الدواء',key='tr-key-0001'}={}){
 const bytes=png();
 const upload=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/attachments',
  headers:{...headers,'content-type':'image/png'},body:bytes});
 assert.equal(upload.status,201);
 const created=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...headers,'idempotency-key':key},
  body:{requestType:'prescription_image',patientNote:note,attachment:upload.body.attachment}});
 return {bytes,upload,created,id:created.body?.request?.id};
}

test('migration creates the treatment request tables and grants only pharmacist/manager permissions',t=>{
 const f=fixture(t);
 const tables=['treatment_requests','treatment_request_items','treatment_request_messages','treatment_request_events','treatment_request_command_keys'];
 for(const table of tables){
  assert.ok(f.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),table);
 }
 const pharmacist=f.db.prepare(`SELECT COUNT(*) AS n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
   JOIN permissions p ON p.id=rp.permission_id WHERE r.code='pharmacist' AND p.code IN ('treatment_requests.read','treatment_requests.review')`).get().n;
 assert.equal(pharmacist,2);
 const agent=f.db.prepare(`SELECT COUNT(*) AS n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
   JOIN permissions p ON p.id=rp.permission_id WHERE r.code='support_agent' AND p.code LIKE 'treatment_requests%'`).get().n;
 assert.equal(agent,0);
});

test('customer uploads a private prescription image and reads it only through the protected endpoint',async t=>{
 const f=fixture(t);
 const {bytes,id}=await createImageRequest(f);
 assert.ok(id);
 const files=readdirSync(join(f.storageDir,'treatment-requests'));
 assert.equal(files.length,1);
 assert.equal(statSync(join(f.storageDir,'treatment-requests',files[0])).mode&0o777,0o600);
 assert.equal(readdirSync(f.publicDir).length,0,'private media must never land in public/');
 const own=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/attachment',headers:f.patientHeaders});
 assert.equal(own.status,200);
 assert.deepEqual(Buffer.from(own.body),bytes);
 assert.equal(own.headers['cache-control'],'private, no-store');
 assert.equal(own.headers['x-content-type-options'],'nosniff');
 const stolen=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/attachment',headers:f.otherPatientHeaders});
 assert.equal(stolen.status,403);
 const stolenDetail=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id,headers:f.otherPatientHeaders});
 assert.equal(stolenDetail.status,403);
 const anonymous=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/attachment',headers:{}});
 assert.equal(anonymous.status,401);
 const staffDenied=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/attachment',headers:f.agentHeaders});
 assert.equal(staffDenied.status,403);
 const staffAllowed=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/attachment',headers:f.pharmacistHeaders});
 assert.equal(staffAllowed.status,200);
 assert.deepEqual(Buffer.from(staffAllowed.body),bytes);
});

test('uploads reject unsupported MIME types, signature mismatches and oversized files',async t=>{
 const f=fixture(t);
 const bad=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/attachments',
  headers:{...f.patientHeaders,'content-type':'image/gif'},body:png()});
 assert.equal(bad.status,415);
 const swapped=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/attachments',
  headers:{...f.patientHeaders,'content-type':'application/pdf'},body:png()});
 assert.equal(swapped.status,415);
 const corrupt=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/attachments',
  headers:{...f.patientHeaders,'content-type':'image/png'},body:Buffer.from('<svg onload=alert(1)></svg>')});
 assert.equal(corrupt.status,400);
 const oversized=Buffer.concat([png(),Buffer.alloc(5*1024*1024)]);
 const tooBig=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/attachments',
  headers:{...f.patientHeaders,'content-type':'image/png'},body:oversized});
 assert.equal(tooBig.status,413);
 // Rejected uploads never create a database row and normally never touch the disk.
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM treatment_request_messages').get().n,0);
 const storedDirectory=join(f.storageDir,'treatment-requests');
 const stored=existsSync(storedDirectory)?readdirSync(storedDirectory):[];
 assert.equal(stored.length,0,'no rejected upload may be persisted');
});

test('medicine-name and symptom consultations validate required fields and store row data',async t=>{
 const f=fixture(t);
 const missing=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-name-missing'},
  body:{requestType:'medicine_name'}});
 assert.equal(missing.status,400);
 const created=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-name-0001'},
  body:{requestType:'medicine_name',medicineName:'باراسيتامول 500 ملغ',dosageQuantity:'شريط واحد'}});
 assert.equal(created.status,201);
 assert.equal(created.body.request.status,'submitted');
 assert.equal(created.body.request.medicineName,'باراسيتامول 500 ملغ');
 const symptom=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-symptom-0001'},
  body:{requestType:'symptom_consultation',symptomsDescription:'صداع مستمر مع ارتفاع في درجة الحرارة',
   symptomDuration:'منذ ثلاثة أيام',ageGroup:'adult',allergies:'حساسية من البنسلين',chronicConditions:'لا يوجد'}});
 assert.equal(symptom.status,201);
 assert.equal(symptom.body.request.ageGroup,'adult');
 const badAge=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-symptom-bad'},
  body:{requestType:'symptom_consultation',symptomsDescription:'ألم في المعدة',ageGroup:'unknown'}});
 assert.equal(badAge.status,400);
 const list=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests',headers:f.patientHeaders});
 assert.equal(list.body.requests.length,2);
 // The intake acknowledgement is already read by the patient who sent it.
 assert.equal(list.body.requests.every(item=>item.unreadCount===0),true);
});

test('pharmacist review, quoting, embedded chat, unread counters, approval and order conversion',async t=>{
 const f=fixture(t);
 await enableStorefront(f);
 const product=f.product('TR-001','باراسيتامول أقراص',150);
 f.stock(product,'TRSTOCK');
 await f.publish(product);
 const {id}=await createImageRequest(f);

 const queue=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.pharmacistHeaders,query:{filter:'new'}});
 assert.equal(queue.status,200);
 assert.equal(queue.body.requests.length,1);
 assert.equal(queue.body.requests[0].id,id);
 // The opening system message is unread for the patient, not work for the pharmacist.
 assert.equal(queue.body.requests[0].unreadStaffMessages,0);
 // Opening the detail above marked the pharmacist side read; the patient still has
 // the queue-facing count of pharmacist replies they have not opened.
 assert.equal(typeof queue.body.requests[0].unreadPatientMessages,'number');

 const agentQueue=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.agentHeaders});
 assert.equal(agentQueue.status,403);

 const started=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/review',headers:f.pharmacistHeaders,body:{}});
 assert.equal(started.status,200);
 assert.equal(started.body.status,'under_review');
 const afterReview=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.pharmacistHeaders,query:{filter:'all'}});
 assert.ok(afterReview.body.requests.some(row=>row.id===id));

 // Pharmacist asks a clarifying question through the embedded chat.
 const reply=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/request-info',headers:f.pharmacistHeaders,
  body:{message:'يرجى توضيح العمر أو الوزن لتأكيد الجرعة'}});
 assert.equal(reply.status,200);
 assert.equal(reply.body.status,'needs_info');

 // Quoting a prescription-required product is blocked until the pharmacist verifies the image.
 const rxProduct=f.product('TR-RX','أموكسيسيلين',300,true);
 await f.publish(rxProduct);
 f.stock(rxProduct,'TRRX');
 const blocked=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/quote',headers:f.pharmacistHeaders,
  body:{items:[{productId:rxProduct.id,productUnitId:rxProduct.baseProductUnitId,quantityNumerator:'1'}]}});
 assert.equal(blocked.status,409);
 assert.equal(blocked.body.error,'PRESCRIPTION_VERIFICATION_REQUIRED');

 const verify=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/verify-prescription',headers:f.pharmacistHeaders,body:{note:'طابقت الصورة مع الصنف'}});
 assert.equal(verify.status,200);
 // A branch manager may quote but must never assert prescription matching.
 const managerHeaders=f.staff('tr-manager','role-branch-manager');
 const managerVerify=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/verify-prescription',headers:managerHeaders,body:{}});
 assert.equal(managerVerify.status,403);
 assert.equal(managerVerify.body.error,'PHARMACIST_ROLE_REQUIRED');
 // Non-pediatric (non prescription) products remain quotable without verification.
 const simpleQuote=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/quote',headers:managerHeaders,
  body:{items:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:'1'}]}});
 assert.equal(simpleQuote.status,200,'non-prescription items stay quotable by a manager');
 assert.equal(simpleQuote.body.quoteVersion,1);

 const quote=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/quote',headers:f.pharmacistHeaders,
  body:{items:[{productId:rxProduct.id,productUnitId:rxProduct.baseProductUnitId,quantityNumerator:"2",isAlternative:true,dosageNote:'قرص كل 8 ساعات'}],
   usageInstructions:'قرص كل ثماني ساعات بعد الأكل',pharmacistNotes:'تم اقتراح بديل مطابق للمادة الفعالة'}});
 assert.equal(quote.status,200);
 assert.equal(quote.body.status,'quoted');
 assert.equal(quote.body.totalMinor,'600');
 assert.equal(quote.body.quoteVersion,2,'a re-quote appends a new immutable version');
 assert.equal(f.db.prepare('SELECT COUNT(DISTINCT quote_version) AS n FROM treatment_request_items WHERE request_id=?').get(id).n,2);

 // Patient sees the quote, a system message and an unread counter.
 let patientView=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id,headers:f.patientHeaders});
 assert.equal(patientView.body.request.status,'quoted');
 assert.equal(patientView.body.request.items.length,1);
 assert.equal(patientView.body.request.items[0].isAlternative,true);
 assert.equal(patientView.body.request.items[0].dosageNote,'قرص كل 8 ساعات');
 assert.equal(patientView.body.request.quoteVersion,2);
 assert.equal(patientView.body.request.hasPrescriptionItems,true);
 const unreadBefore=patientView.body.request.unreadCount;
 assert.ok(unreadBefore>=2);

 // Patient reads the conversation; the counter drops to zero and after_id streams incrementally.
 const first=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.patientHeaders});
 assert.equal(first.status,200);
 assert.ok(first.body.messages.length>=3);
 assert.deepEqual(first.body.messages.map(m=>m.createdAt),[...first.body.messages.map(m=>m.createdAt)].sort());
 patientView=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id,headers:f.patientHeaders});
 assert.equal(patientView.body.request.unreadCount,0);
 const lastId=first.body.messages.at(-1).id;
 const none=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/messages',
  headers:f.patientHeaders,query:{after_id:lastId}});
 assert.equal(none.body.messages.length,0);

 const question=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.patientHeaders,
  body:{body:'نعم ممتاز، العمر 7 سنوات'}});
 assert.equal(question.status,201);
 assert.equal(question.body.message.senderRole,'patient');
 const incremental=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/messages',headers:f.pharmacistHeaders,query:{after_id:lastId}});
 assert.ok(incremental.body.messages.some(message=>message.body==='نعم ممتاز، العمر 7 سنوات'));
 assert.equal(incremental.body.messages.find(message=>message.body==='نعم ممتاز، العمر 7 سنوات').senderRole,'patient');

 // A patient attachment inside the chat is private too.
 const chatUpload=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/attachments',
  headers:{...f.patientHeaders,'content-type':'image/png'},body:png()});
 const chatMessage=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.patientHeaders,
  body:{body:'صورة أوضح للروشتة',attachment:chatUpload.body.attachment}});
 assert.equal(chatMessage.status,201);
 const chatAttachment=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/messages/'+chatMessage.body.message.id+'/attachment',
  headers:f.pharmacistHeaders});
 assert.equal(chatAttachment.status,200);
 const chatAttachmentDenied=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/messages/'+chatMessage.body.message.id+'/attachment',
  headers:f.otherPatientHeaders});
 assert.equal(chatAttachmentDenied.status,403);

 // Another patient can never write into this conversation.
 const intruder=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.otherPatientHeaders,
  body:{body:'رسالة غير مصرح بها'}});
 assert.equal(intruder.status,403);

 // Patient approves the quote: it becomes a real order in the orders table.
 const approved=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',
  headers:{...f.patientHeaders,'idempotency-key':'tr-approve-0001'},body:{deliveryMethod:'pickup'}});
 assert.equal(approved.status,201);
 assert.equal(approved.body.status,'converted_to_order');
 const order=f.db.prepare('SELECT id,status,channel,customer_id AS customerId FROM orders WHERE id=?').get(approved.body.orderId);
 assert.ok(order);assert.equal(order.channel,'storefront');
 const orderLines=f.db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE order_id=?').get(order.id).n;
 assert.equal(orderLines,1);
 const replay=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',
  headers:{...f.patientHeaders,'idempotency-key':'tr-approve-0001'},body:{deliveryMethod:'pickup'}});
 assert.equal(replay.body.replayed,true);
 assert.equal(replay.body.status,'converted_to_order');
 assert.equal(replay.body.orderNumber,approved.body.orderNumber);
 assert.equal(replay.body.order.orderNumber,approved.body.orderNumber);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n,1);
 const mismatch=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',
  headers:{...f.patientHeaders,'idempotency-key':'tr-approve-0001'},
  body:{deliveryMethod:'delivery',deliveryAddress:'صنعاء، شارع الزبيري'}});
 assert.equal(mismatch.status,409);
 assert.equal(mismatch.body.error,'IDEMPOTENCY_CONFLICT');

 // The conversation is now read-only for the patient.
 const closedSend=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.patientHeaders,
  body:{body:'رسالة بعد الإغلاق'}});
 assert.equal(closedSend.status,409);
 assert.equal(closedSend.body.error,'CONVERSATION_CLOSED');

 const auditCount=f.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type='treatment_request' AND entity_id=?").get(id).n;
 assert.ok(auditCount>=6,'every review action must be audited: '+auditCount);
 const actions=f.db.prepare("SELECT action FROM audit_logs WHERE entity_type='treatment_request' AND entity_id=? ORDER BY occurred_at").all(id).map(row=>row.action);
 for(const action of ['treatment_request.submitted','treatment_request.review_started','treatment_request.info_requested',
   'treatment_request.prescription_verified','treatment_request.quoted','treatment_request.converted_to_order']){
  assert.ok(actions.includes(action),action);
 }
 assert.throws(()=>f.db.prepare('DELETE FROM treatment_requests WHERE id=?').run(id));
 assert.throws(()=>f.db.prepare("UPDATE treatment_request_messages SET body='تعديل' WHERE request_id=?").run(id));
});

test('rejection with a reason closes the conversation, and cancellation is patient-only before approval',async t=>{
 const f=fixture(t);
 const first=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-cancel-0001'},
  body:{requestType:'medicine_name',medicineName:'فيتامين د'}});
 const id=first.body.request.id;
 const cancel=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/cancel',headers:f.patientHeaders,
  body:{reason:'أحضرت الوصفة إلى الفرع'}});
 assert.equal(cancel.status,200);
 assert.equal(cancel.body.request.status,'cancelled');
 const send=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.patientHeaders,
  body:{body:'مرحباً'}});
 assert.equal(send.status,409);
 const approve=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',
  headers:{...f.patientHeaders,'idempotency-key':'tr-approve-cancelled'},body:{deliveryMethod:'pickup'}});
 assert.equal(approve.status,409);
 assert.equal(approve.body.error,'REQUEST_CLOSED');

 const second=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-reject-0001'},
  body:{requestType:'symptom_consultation',symptomsDescription:'كحة جافة منذ يومين'}});
 const rejectId=second.body.request.id;
 const shortReason=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+rejectId+'/reject',headers:f.pharmacistHeaders,
  body:{reason:'قصير'}});
 assert.equal(shortReason.status,400);
 const rejected=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+rejectId+'/reject',headers:f.pharmacistHeaders,
  body:{reason:'الأعراض تستدعي مراجعة الطبيب قبل أي صرف دوائي.'}});
 assert.equal(rejected.status,200);
 assert.equal(rejected.body.status,'rejected');
 const detail=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+rejectId,headers:f.patientHeaders});
 assert.equal(detail.body.request.rejectionReason,'الأعراض تستدعي مراجعة الطبيب قبل أي صرف دوائي.');
 assert.equal(detail.body.request.isClosed,true);
 const closed=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+rejectId+'/messages',headers:f.pharmacistHeaders,body:{body:'ملاحظة'}});
 assert.equal(closed.status,409);
 const queue=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.pharmacistHeaders,query:{filter:'unread'}});
 assert.equal(queue.status,200);
});

test('approval is refused when stock or storefront pricing cannot honour the quote',async t=>{
 const f=fixture(t);
 await enableStorefront(f);
 const product=f.product('TR-NOSTOCK','دواء بدون مخزون',120);
 f.stock(product,'TRNO');
 await f.publish(product);
 const created=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',
  headers:{...f.patientHeaders,'idempotency-key':'tr-stock-0001'},
  body:{requestType:'medicine_name',medicineName:'دواء بدون مخزون'}});
 const id=created.body.request.id;
 const quote=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/quote',headers:f.pharmacistHeaders,
  body:{items:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:'500'}]}});
 assert.equal(quote.status,200);
 const failed=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',
  headers:{...f.patientHeaders,'idempotency-key':'tr-approve-nostock'},body:{deliveryMethod:'pickup'}});
 assert.equal(failed.status,409);
 assert.equal(failed.body.error,'ORDER_CONVERSION_FAILED');
 const row=f.db.prepare('SELECT status,order_id AS orderId FROM treatment_requests WHERE id=?').get(id);
 assert.equal(row.status,'quoted');
 assert.equal(row.orderId,null);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n,0);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM treatment_request_command_keys WHERE operation='treatment.approve' AND idempotency_key='tr-approve-nostock'").get().n,0);

 // Retrying with the exact same idempotency key after fixing the quote succeeds instead of replaying a null order.
 const revised=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/quote',headers:f.pharmacistHeaders,
  body:{items:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:'2'}]}});
 assert.equal(revised.status,200);
 const retried=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',
  headers:{...f.patientHeaders,'idempotency-key':'tr-approve-nostock'},body:{deliveryMethod:'pickup'}});
 assert.equal(retried.status,201);
 assert.equal(retried.body.replayed,false);
 assert.equal(retried.body.status,'converted_to_order');
 assert.ok(retried.body.orderId);
 assert.ok(retried.body.orderNumber);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n,1);
});

test('the platform dispatcher routes treatment-request paths before the generic order handlers',async t=>{
 const {createPlatformApiHandler}=await import('../src/platform/services/dispatcher.js');
 const f=fixture(t);
 const notFound={status:404,headers:{},body:{error:'NOT_FOUND'}};
 const handler=createPlatformApiHandler({
  authHandler:()=>notFound,catalogHandler:()=>notFound,inventoryHandler:()=>notFound,identityHandler:()=>notFound,
  ordersHandler:()=>({status:599,headers:{},body:{error:'WRONG_HANDLER'}}),
  treatmentRequestsHandler:f.handler
 });
 const list=await handler({method:'GET',path:'/api/v1/customer/treatment-requests',headers:f.patientHeaders,query:{},body:{}});
 assert.equal(list.status,200);
 const staff=await handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.pharmacistHeaders,query:{},body:{}});
 assert.equal(staff.status,200);
 const image=await handler({method:'GET',path:'/api/v1/treatment-requests/does-not-exist/attachment',headers:f.pharmacistHeaders,query:{},body:{}});
 assert.equal(image.status,404);
});

test('patient reminder fires only while quoted, throttles repeats and stays staff-only',async t=>{
 const f=fixture(t);
 await enableStorefront(f);
 const product=f.product('TR-REMIND','باراسيتامول أقراص',150);
 f.stock(product,'TRREMIND');
 await f.publish(product);
 const {id}=await createImageRequest(f,{key:'tr-remind-key-01'});

 // Too early: the request is still new.
 const early=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/remind',headers:f.pharmacistHeaders,body:{}});
 assert.equal(early.status,409);
 assert.equal(early.body.error,'INVALID_STATE');

 await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/review',headers:f.pharmacistHeaders,body:{}});
 const quote=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/quote',headers:f.pharmacistHeaders,
  body:{items:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:'1'}]}});
 assert.equal(quote.status,200);
 assert.equal(quote.body.status,'quoted');
 const messagesBefore=f.db.prepare('SELECT COUNT(*) AS n FROM treatment_request_messages WHERE request_id=?').get(id).n;

 // The patient cannot remind themselves.
 const patientAttempt=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/remind',headers:f.patientHeaders,body:{}});
 assert.equal(patientAttempt.status,403);

 const reminded=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/remind',headers:f.pharmacistHeaders,body:{}});
 assert.equal(reminded.status,200,JSON.stringify(reminded.body));
 assert.equal(reminded.body.status,'quoted');
 assert.ok(reminded.body.remindedAt);
 const sys=f.db.prepare("SELECT body FROM treatment_request_messages WHERE request_id=? AND sender_role='system' ORDER BY created_at DESC LIMIT 1").get(id);
 assert.ok(sys.body.startsWith('تذكير بموافقة المريض:'),sys.body);
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM treatment_request_messages WHERE request_id=?').get(id).n,messagesBefore+1);
 assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='treatment_request.patient_reminded' AND entity_id=?").get(id).n,1);

 // A second immediate reminder is throttled instead of spamming the patient.
 const again=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/remind',headers:f.pharmacistHeaders,body:{}});
 assert.equal(again.status,409);
 assert.equal(again.body.error,'REMINDER_THROTTLED');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM treatment_request_messages WHERE request_id=?').get(id).n,messagesBefore+1);

 // The command-envelope form reaches the same action.
 const envelope=await f.handler({method:'POST',path:'/api/v1/treatment-requests',
  headers:f.pharmacistHeaders,body:{requestId:id,action:'remind'}});
 assert.equal(envelope.status,409);
 assert.equal(envelope.body.error,'REMINDER_THROTTLED');
});
