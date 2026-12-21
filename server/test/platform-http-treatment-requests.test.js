import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateDatabase} from '../src/platform/data/migrations.js';
import {bootstrapPlatform} from '../src/platform/runtime/bootstrap.js';
import {createSession} from '../src/platform/auth/authentication.js';
import {createCustomer} from '../src/platform/orders/service.js';
import {linkCustomerAccount} from '../src/platform/customers/accounts.js';
import {createCatalogProduct,setBranchProductPrice} from '../src/platform/catalog/service.js';
import {createTreatmentRequestsHttpHandlers} from '../src/platform/treatment-requests/http-treatment-requests.js';

const now='2026-12-13T00:00:00.000Z',origin='https://pharmacy.example.test';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'platform-treatment-')),dbPath=join(dir,'db.sqlite'),storageDir=join(dir,'private'),publicDir=join(dir,'public');
 mkdirSync(publicDir,{recursive:true});
 migrateDatabase({dbPath});const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001',now});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 // t.after hooks run in registration order: close SQLite before removing the
 // temp dir, otherwise Windows keeps the db file locked (EPERM on rmSync).
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const ownerSession=createSession(db,{userId:boot.userId,now});
 const ownerHeaders={origin,cookie:'__Host-pharmacy_session='+ownerSession.token,'x-csrf-token':ownerSession.csrfToken};
 const customer=createCustomer(db,{actorUserId:boot.userId,branchId:boot.branchId,displayName:'Patient A',phone:'777123456',idempotencyKey:'tr-customer-001',now});
 const customerId='tr-customer-user';
 db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)').run(customerId,'Patient A',customer.phoneNormalized,now,now);
 linkCustomerAccount(db,{actorUserId:boot.userId,branchId:boot.branchId,customerId:customer.id,userId:customerId,verificationNote:'Verified customer identity.',now});
 const session=createSession(db,{userId:customerId,now});
 const customerHeaders={origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken};
 const pharmacistId='tr-pharmacist';
 db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(pharmacistId,'Pharmacist',now,now);
 db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(boot.branchId,pharmacistId,now,boot.userId);
 db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)').run('tr-pharmacist-role',pharmacistId,'role-pharmacist',boot.branchId,now,boot.userId);
 const staffSession=createSession(db,{userId:pharmacistId,now});
 const staffHeaders={origin,cookie:'__Host-pharmacy_session='+staffSession.token,'x-csrf-token':staffSession.csrfToken};
 const handler=createTreatmentRequestsHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(now),storageDir,publicDir});
 return {dir,storageDir,publicDir,db,...boot,handler,customer,customerId,customerHeaders,staffHeaders,pharmacistId};
}
test('migration creates isolated treatment, item and chat tables with pharmacist permissions',t=>{
 const f=fixture(t);
 for(const table of ['treatment_requests','treatment_request_items','treatment_request_messages'])assert.ok(f.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
 assert.ok(f.db.prepare("SELECT 1 FROM permissions WHERE code='treatment_requests.review'").get());
 assert.ok(f.db.prepare("SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.code='pharmacist' AND p.code='treatment_requests.review'").get());
});
test('patient can create name and symptom requests; private PDF upload is validated and stored outside public',async t=>{
 const f=fixture(t);
 const named=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'medicine_name',medicineName:'Paracetamol',concentration:'500 mg',requestedQuantity:'1 pack'}});
 assert.equal(named.status,201);assert.equal(named.body.request.status,'submitted');
 const symptoms=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'symptom_consultation',symptoms:'صداع خفيف',symptomDuration:'يوم واحد'}});
 assert.equal(symptoms.status,201);
 const invalid=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'prescription_image',attachmentBase64:'data:image/svg+xml;base64,PHN2Zy8+'}});
 assert.equal(invalid.status,415);
 const oversized=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'prescription_image',attachmentBase64:'data:image/png;base64,'+Buffer.alloc(5*1024*1024+1).toString('base64')}});
 assert.equal(oversized.status,413);
 const pdf=Buffer.from('%PDF-1.7\nprivate medical attachment\n%%EOF').toString('base64');
 const upload=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'prescription_image',attachmentBase64:'data:application/pdf;base64,'+pdf}});
 assert.equal(upload.status,201);const id=upload.body.request.id,key=upload.body.request.attachmentStorageKey;
 assert.ok(key);assert.equal(readdirSync(join(f.storageDir,'treatment-requests')).length,1);assert.equal(readdirSync(f.publicDir).length,0);
 const image=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/attachments/'+key,headers:f.customerHeaders});
 assert.equal(image.status,200);assert.match(image.headers['content-type'],/application\/pdf/);
 assert.deepEqual(Buffer.from(image.body),Buffer.from('%PDF-1.7\nprivate medical attachment\n%%EOF'));
});
test('patient and pharmacist exchange messages, read counters update, and another customer is denied',async t=>{
 const f=fixture(t);
 const created=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'medicine_name',medicineName:'Medicine A'}});
 const id=created.body.request.id;
 const staffSend=await f.handler({method:'POST',path:'/api/v1/treatment-requests/'+id+'/messages',headers:f.staffHeaders,body:{body:'يرجى إرسال صورة أوضح.'}});
 assert.equal(staffSend.status,201);
 let staffQueue=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.staffHeaders});assert.equal(staffQueue.body.requests[0].unreadStaff,0);
 let list=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders});
 assert.equal(list.body.requests[0].unreadPatient,1);
 const patientMessages=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.customerHeaders,query:{after_id:'0'}});
 assert.equal(patientMessages.status,200);
 // The intake greeting precedes the reply, so select the pharmacist line by author.
 assert.equal(patientMessages.body.messages.find(m=>m.senderRole==='pharmacist').body,'يرجى إرسال صورة أوضح.');
 list=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders});assert.equal(list.body.requests[0].unreadPatient,0);
 const messagePdf='data:application/pdf;base64,'+Buffer.from('%PDF-1.7\\nChat image\\n%%EOF').toString('base64');
 const patientSend=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.customerHeaders,body:{body:'تم إرفاق صورة أوضح.',attachmentBase64:messagePdf}});
 assert.equal(patientSend.status,201);
 staffQueue=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.staffHeaders});assert.equal(staffQueue.body.requests[0].unreadStaff,1);
 const staffMessages=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/messages',headers:f.staffHeaders,query:{after_id:'0'}});
 assert.equal(staffMessages.status,200);
 // Greeting + pharmacist reply + patient message with the chat attachment.
 assert.equal(staffMessages.body.messages.length,3);
 const chatAttachment=staffMessages.body.messages.find(m=>m.attachmentStorageKey)?.attachmentStorageKey;assert.ok(chatAttachment);
 const staffFile=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/attachments/'+chatAttachment,headers:f.staffHeaders});assert.equal(staffFile.status,200);
 const otherId='tr-other-user';
 const otherCustomer=createCustomer(f.db,{actorUserId:f.userId,branchId:f.branchId,displayName:'Other Patient',phone:'777123457',idempotencyKey:'tr-customer-002',now});
 f.db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)').run(otherId,'Other Patient',otherCustomer.phoneNormalized,now,now);
 linkCustomerAccount(f.db,{actorUserId:f.userId,branchId:f.branchId,customerId:otherCustomer.id,userId:otherId,verificationNote:'Verified.',now});
 const otherSession=createSession(f.db,{userId:otherId,now}),otherHeaders={origin,cookie:'__Host-pharmacy_session='+otherSession.token,'x-csrf-token':otherSession.csrfToken};
 const denied=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:otherHeaders});
 assert.equal(denied.status,403);
 const fileRequest=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'prescription_image',attachmentBase64:'data:application/pdf;base64,'+Buffer.from('%PDF-1.4\n%%EOF').toString('base64')}});
 const deniedFile=await f.handler({method:'GET',path:'/api/v1/customer/treatment-requests/'+fileRequest.body.request.id+'/attachments/'+fileRequest.body.request.attachmentStorageKey,headers:otherHeaders});
 assert.equal(deniedFile.status,403);
 const deniedChatFile=await f.handler({method:'GET',path:'/api/v1/treatment-requests/'+id+'/attachments/'+chatAttachment,headers:otherHeaders});assert.equal(deniedChatFile.status,403);
 assert.ok(f.db.prepare("SELECT 1 FROM audit_logs WHERE entity_type='treatment_request' AND entity_id=? AND action='treatment_request.message_sent'").get(id));
});
test('rejected requests close the conversation and block later patient messages',async t=>{
 const f=fixture(t);
 const created=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'symptom_consultation',symptoms:'أعراض بسيطة'}});
 const id=created.body.request.id;
 const rejected=await f.handler({method:'POST',path:'/api/v1/treatment-requests',headers:f.staffHeaders,body:{requestId:id,action:'reject',rejectionReason:'الطلب يحتاج تقييماً طبياً مباشراً.'}});
 assert.equal(rejected.status,200);assert.equal(rejected.body.request.status,'rejected');
 const blocked=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.customerHeaders,body:{body:'رسالة بعد الإغلاق'}});
 assert.equal(blocked.status,409);
 assert.ok(f.db.prepare("SELECT 1 FROM audit_logs WHERE entity_type='treatment_request' AND entity_id=? AND action='treatment_request.reject'").get(id));
});

test('prescription-only quote requires attached prescription and pharmacist verification before order conversion',async t=>{
 const f=fixture(t);
 const product=createCatalogProduct(f.db,{actorUserId:f.userId,branchId:f.branchId,sku:'TR-RX-001',name:'دواء يتطلب وصفة',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',requiresPrescription:true,now});
 setBranchProductPrice(f.db,{actorUserId:f.userId,branchId:f.branchId,productId:product.id,productUnitId:product.baseProductUnitId,currencyCode:'YER',amountMinor:'250',effectiveAt:now,idempotencyKey:'tr-rx-price-001',now});
 const created=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests',headers:f.customerHeaders,body:{requestType:'medicine_name',medicineName:'دواء يتطلب وصفة'}});
 const id=created.body.request.id;
 const quoteBody={requestId:id,action:'quote',prescriptionVerified:true,items:[{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:'1',quantityDenominator:'1',currencyCode:'YER',prescriptionVerified:true}]};
 const withoutMedia=await f.handler({method:'POST',path:'/api/v1/treatment-requests',headers:f.staffHeaders,body:quoteBody});
 assert.equal(withoutMedia.status,409);
 const pdf='data:application/pdf;base64,'+Buffer.from('%PDF-1.7\nPrescription\n%%EOF').toString('base64');
 const attached=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/messages',headers:f.customerHeaders,body:{body:'هذه صورة الوصفة.',attachmentBase64:pdf}});
 assert.equal(attached.status,201);
 const quoted=await f.handler({method:'POST',path:'/api/v1/treatment-requests',headers:f.staffHeaders,body:quoteBody});
 assert.equal(quoted.status,200);assert.equal(quoted.body.request.status,'quoted');
 assert.equal(quoted.body.request.items[0].prescriptionVerified,true);
 assert.equal(quoted.body.request.items[0].unitPriceMinor,'250');
 assert.equal(quoted.body.request.items[0].scale,2);
 const approved=await f.handler({method:'POST',path:'/api/v1/customer/treatment-requests/'+id+'/approve',headers:f.customerHeaders,body:{deliveryMethod:'pickup'}});
 assert.equal(approved.status,201);assert.ok(approved.body.order.id);
 const row=f.db.prepare('SELECT status,order_id,prescription_verified_by FROM treatment_requests WHERE id=?').get(id);
 assert.equal(row.status,'converted_to_order');assert.equal(row.order_id,approved.body.order.id);assert.equal(row.prescription_verified_by,f.pharmacistId);
 assert.equal(f.db.prepare('SELECT customer_id FROM orders WHERE id=?').get(row.order_id).customer_id,f.customer.id);
 assert.ok(f.db.prepare("SELECT 1 FROM audit_logs WHERE entity_type='treatment_request' AND entity_id=? AND action='treatment_request.converted_to_order'").get(id));
});

test('replaying an intake preserves the linked file and removes duplicate inline media',async t=>{
 const f=fixture(t),path='/api/v1/customer/treatment-requests',headers=f.customerHeaders;
 const catalog=await f.handler({method:'GET',path:path+'/catalog',headers});
 assert.equal(catalog.status,200);
 const pdf=Buffer.from('%PDF-1.7\nTraining\n%%EOF');
 const upload=await f.handler({method:'POST',path:path+'/attachments',headers:{...headers,'content-type':'application/pdf'},body:pdf});
 assert.equal(upload.status,201);
 for(const [key,fields] of [['raw',{attachment:upload.body.attachment}],['inline',{attachmentBase64:'data:application/pdf;base64,'+pdf.toString('base64')}]]){
  const create=()=>f.handler({method:'POST',path,headers:{...headers,'idempotency-key':'care-intake-'+key},body:{requestType:'prescription_image',...fields}});
  const first=await create();assert.equal(first.status,201);
  const replay=await create();assert.equal(replay.status,200);assert.equal(first.body.request.id,replay.body.request.id);
  const file=await f.handler({method:'GET',path:path+'/'+first.body.request.id+'/attachment',headers});
  assert.equal(file.headers['cache-control'],'private, no-store');assert.deepEqual(file.body,pdf);
 }
 assert.equal(readdirSync(join(f.storageDir,'treatment-requests')).length,2);
});

test('treatment queue and detail preserve SQLite amounts outside the safe JS number range',async t=>{
 const f=fixture(t),path='/api/v1/customer/treatment-requests',headers=f.customerHeaders;
 const {body:{request}}=await f.handler({method:'POST',path,headers,body:{requestType:'medicine_name',medicineName:'Training'}});
 f.db.prepare("UPDATE treatment_requests SET quoted_total_minor=?, currency_code='YER' WHERE id=?").run(9007199254740993n,request.id);
 const list=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.staffHeaders});
 const own=await f.handler({method:'GET',path:path+'/'+request.id,headers});
 assert.equal(list.body.requests[0].quotedTotalMinor,'9007199254740993');
 assert.equal(own.body.request.quotedTotalMinor,'9007199254740993');
});

test('staff queue returns branch-wide summary counters regardless of the active filter',async t=>{
 const f=fixture(t),path='/api/v1/customer/treatment-requests',headers=f.customerHeaders;
 const first=await f.handler({method:'POST',path,headers,body:{requestType:'medicine_name',medicineName:'Paracetamol'}});
 assert.equal(first.status,201);
 const second=await f.handler({method:'POST',path,headers:{...headers,'idempotency-key':'care-summary-002'},body:{requestType:'symptom_consultation',symptoms:'صداع شديد',symptomDuration:'يوم واحد'}});
 assert.equal(second.status,201);
 const all=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.staffHeaders});
 assert.equal(all.status,200);
 assert.deepEqual(all.body.summary,{total:2,new:2,unread:0,awaitingPatient:0,needsInfo:0,completed:0});
 const filtered=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.staffHeaders,query:{filter:'new'}});
 assert.equal(filtered.body.requests.length,2);
 assert.deepEqual(filtered.body.summary,all.body.summary);
 const completed=await f.handler({method:'GET',path:'/api/v1/treatment-requests',headers:f.staffHeaders,query:{filter:'completed'}});
 assert.equal(completed.body.requests.length,0);
 assert.equal(completed.body.summary.new,2);
});
