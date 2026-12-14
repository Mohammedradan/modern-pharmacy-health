import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateDatabase} from '../src/platform/data/migrations.js';
import {bootstrapPlatform} from '../src/platform/runtime/bootstrap.js';
import {createSession} from '../src/platform/auth/authentication.js';
import {createCustomer} from '../src/platform/orders/service.js';
import {linkCustomerAccount} from '../src/platform/customers/accounts.js';
import {createPrescriptionsHttpHandlers} from '../src/platform/prescriptions/http-prescriptions.js';

const now='2026-06-01T00:00:00.000Z',origin='https://pharmacy.example.test';
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const name=Buffer.from(type),length=Buffer.alloc(4),crc=Buffer.alloc(4);length.writeUInt32BE(data.length);const body=Buffer.concat([name,data]);crc.writeUInt32BE(crc32(body));return Buffer.concat([length,body,crc]);}
function png(){const signature=Buffer.from([137,80,78,71,13,10,26,10]),header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;return Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',Buffer.from([0x78,0x9c,0x63,0,0,0,2,0,1])),chunk('IEND',Buffer.alloc(0))]);}
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'platform-prescriptions-')),dbPath=join(dir,'db.sqlite'),storageDir=join(dir,'private'),publicDir=join(dir,'public');
 mkdirSync(publicDir,{recursive:true});t.after(()=>rmSync(dir,{recursive:true,force:true}));
 migrateDatabase({dbPath});const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001',now});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const ownerSession=createSession(db,{userId:boot.userId,now});
 const ownerHeaders={origin,cookie:'__Host-pharmacy_session='+ownerSession.token,'x-csrf-token':ownerSession.csrfToken};
 const customer=createCustomer(db,{actorUserId:boot.userId,branchId:boot.branchId,displayName:'Customer A',phone:'777123456',idempotencyKey:'rx-customer-0001',now});
 const customerId='rx-customer-user';
 db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)').run(customerId,'Customer A',customer.phoneNormalized,now,now);
 linkCustomerAccount(db,{actorUserId:boot.userId,branchId:boot.branchId,customerId:customer.id,userId:customerId,
  verificationNote:'Verified customer identity in person.',now});
 const customerSession=createSession(db,{userId:customerId,now});
 const customerHeaders={origin,cookie:'__Host-pharmacy_session='+customerSession.token,'x-csrf-token':customerSession.csrfToken};
 const handler=createPrescriptionsHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(now),storageDir,publicDir});
 function addPharmacist(){
  const id='rx-pharmacist';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(id,'Pharmacist',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(boot.branchId,id,now,boot.userId);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
   .run('rx-pharmacist-role',id,'role-pharmacist',boot.branchId,now,boot.userId);
  const session=createSession(db,{userId:id,now});
  return {id,headers:{origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken}};
 }
 return {dir,storageDir,publicDir,db,...boot,handler,ownerHeaders,customer,customerId,customerHeaders,addPharmacist};
}
test('customer prescription upload is private, validated, idempotent and limited to the verified owner',async t=>{
 const f=fixture(t),bytes=png(),headers={...f.customerHeaders,'content-type':'image/png','idempotency-key':'rx-upload-key-001'};
 const invalid=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',headers:{...headers,'content-type':'image/svg+xml'},body:bytes});
 assert.equal(invalid.status,415);
 const corrupt=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',headers,body:Buffer.from('not a png')});
 assert.equal(corrupt.status,400);
 const wrongOrder=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',query:{orderId:'not-owned-order'},
  headers:{...headers,'idempotency-key':'rx-upload-wrong-order'},body:bytes});
 assert.equal(wrongOrder.status,409);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM prescriptions').get().n,0);
 const created=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',headers,body:bytes});
 assert.equal(created.status,201);
 const id=created.body.prescription.id;
 assert.equal(created.body.prescription.status,'pending_review');
 const replay=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',headers,body:bytes});
 assert.equal(replay.status,200);assert.equal(replay.body.prescription.id,id);
 const rows=f.db.prepare('SELECT storage_key,mime_type,size_bytes FROM prescriptions WHERE id=?').get(id);
 assert.equal(rows.mime_type,'image/png');assert.equal(rows.size_bytes,bytes.length);
 const files=readdirSync(join(f.storageDir,'prescriptions'));assert.deepEqual(files,[rows.storage_key+'.bin']);
 const mode=statSync(join(f.storageDir,'prescriptions',files[0])).mode&0o777;assert.equal(mode,0o600);
 assert.equal(readdirSync(f.publicDir).length,0);
 const own=await f.handler({method:'GET',path:'/api/v1/customer/prescriptions',headers:f.customerHeaders});
 assert.equal(own.body.prescriptions.length,1);
 const image=await f.handler({method:'GET',path:'/api/v1/customer/prescriptions/'+id+'/image',headers:f.customerHeaders});
 assert.equal(image.status,200);assert.deepEqual(image.body,bytes);
 assert.equal(image.headers['cache-control'],'private, no-store');assert.equal(image.headers['x-content-type-options'],'nosniff');
 const second=createCustomer(f.db,{actorUserId:f.userId,branchId:f.branchId,displayName:'Customer B',phone:'777123457',idempotencyKey:'rx-customer-0002',now});
 const secondUser='rx-customer-user-b';
 f.db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)').run(secondUser,'Customer B',second.phoneNormalized,now,now);
 linkCustomerAccount(f.db,{actorUserId:f.userId,branchId:f.branchId,customerId:second.id,userId:secondUser,
  verificationNote:'Verified second customer in person.',now});
 const secondSession=createSession(f.db,{userId:secondUser,now});
 const secondHeaders={origin,cookie:'__Host-pharmacy_session='+secondSession.token,'x-csrf-token':secondSession.csrfToken};
 const denied=await f.handler({method:'GET',path:'/api/v1/customer/prescriptions/'+id+'/image',headers:secondHeaders});
 assert.equal(denied.status,404);
});
test('only branch pharmacists can review; ordinary support staff cannot read prescription images',async t=>{
 const f=fixture(t),bytes=png(),upload=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',
  headers:{...f.customerHeaders,'content-type':'image/png','idempotency-key':'rx-review-key-001'},body:bytes});
 const id=upload.body.prescription.id;
 const ownerRead=await f.handler({method:'GET',path:'/api/v1/prescriptions',headers:f.ownerHeaders});
 assert.equal(ownerRead.status,200);assert.equal(ownerRead.body.prescriptions.length,1);
 const agentId='rx-support-agent';
 f.db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(agentId,'Support Agent',now,now);
 f.db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(f.branchId,agentId,now,f.userId);
 f.db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
  .run('rx-support-agent-role',agentId,'role-support-agent',f.branchId,now,f.userId);
 const agentSession=createSession(f.db,{userId:agentId,now});
 const agentHeaders={origin,cookie:'__Host-pharmacy_session='+agentSession.token,'x-csrf-token':agentSession.csrfToken};
 const hiddenQueue=await f.handler({method:'GET',path:'/api/v1/prescriptions',headers:agentHeaders});
 assert.equal(hiddenQueue.status,403);
 const ownerStart=await f.handler({method:'POST',path:'/api/v1/prescriptions/'+id+'/review/start',headers:f.ownerHeaders,body:{}});
 assert.equal(ownerStart.status,403);
 const pharmacist=f.addPharmacist();
 const queue=await f.handler({method:'GET',path:'/api/v1/prescriptions',headers:pharmacist.headers});
 assert.equal(queue.status,200);assert.equal(queue.body.prescriptions[0].id,id);
 const start=await f.handler({method:'POST',path:'/api/v1/prescriptions/'+id+'/review/start',headers:pharmacist.headers,body:{}});
 assert.equal(start.status,200);assert.equal(start.body.status,'in_review');
 const duplicateStart=await f.handler({method:'POST',path:'/api/v1/prescriptions/'+id+'/review/start',headers:pharmacist.headers,body:{}});
 assert.equal(duplicateStart.status,409);
 const missingReason=await f.handler({method:'POST',path:'/api/v1/prescriptions/'+id+'/review/decision',headers:pharmacist.headers,body:{decision:'rejected',note:'short'}});
 assert.equal(missingReason.status,400);
 const decided=await f.handler({method:'POST',path:'/api/v1/prescriptions/'+id+'/review/decision',headers:pharmacist.headers,body:{decision:'rejected',note:'Image is incomplete; please submit a clearer copy.'}});
 assert.equal(decided.status,200);assert.equal(decided.body.status,'rejected');
 const staffImage=await f.handler({method:'GET',path:'/api/v1/prescriptions/'+id+'/image',headers:pharmacist.headers});
 assert.equal(staffImage.status,200);assert.deepEqual(staffImage.body,bytes);
 assert.equal(staffImage.headers['cache-control'],'private, no-store');
 const detail=await f.handler({method:'GET',path:'/api/v1/prescriptions/'+id,headers:pharmacist.headers});
 assert.equal(detail.body.prescription.history.length,3);
 assert.equal(detail.body.prescription.order,null);
 assert.equal(detail.body.prescription.history.at(-1).eventType,'rejected');
 const again=await f.handler({method:'POST',path:'/api/v1/prescriptions/'+id+'/review/decision',headers:pharmacist.headers,body:{decision:'approved'}});
 assert.equal(again.status,409);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM audit_logs WHERE entity_type=\'prescription\' AND entity_id=?').get(id).n,3);
 assert.throws(()=>f.db.prepare('DELETE FROM prescriptions WHERE id=?').run(id));
});

test('care context preconditions reject stale account and branch without accepting a write',async t=>{
 const f=fixture(t), pharmacist=f.addPharmacist();
 const upload=await f.handler({method:'POST',path:'/api/v1/customer/prescriptions',body:png(),
  headers:{...f.customerHeaders,'content-type':'image/png','idempotency-key':'stale-viewer-001','x-expected-viewer':'different'}});
 assert.equal(upload.status,409);assert.equal(upload.body.error,'CONTEXT_CHANGED');
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM prescriptions').get().n,0);
 const list=headers=>f.handler({method:'GET',path:'/api/v1/prescriptions',headers});
 assert.equal((await list({...pharmacist.headers,'x-expected-branch':'other'})).status,409);
 assert.equal((await list({...pharmacist.headers,'x-expected-viewer':pharmacist.id,'x-expected-branch':f.branchId})).body.pharmacist,true);
 assert.equal((await list(f.ownerHeaders)).body.pharmacist,false);
});
