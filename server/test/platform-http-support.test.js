import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateDatabase} from '../src/platform/migrations.js';
import {bootstrapPlatform} from '../src/platform/bootstrap.js';
import {createSession} from '../src/platform/authentication.js';
import {createCustomer} from '../src/platform/orders/service.js';
import {linkCustomerAccount} from '../src/platform/customer-accounts.js';
import {createSupportHttpHandlers} from '../src/platform/support/http-support.js';

const now='2026-06-01T00:00:00.000Z',origin='https://pharmacy.example.test';
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'platform-support-')),dbPath=join(dir,'support.sqlite');
 t.after(()=>rmSync(dir,{recursive:true,force:true}));migrateDatabase({dbPath});
 const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001',now});
 const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');t.after(()=>db.close());
 const ownerSession=createSession(db,{userId:boot.userId,now});
 const ownerHeaders={origin,cookie:'__Host-pharmacy_session='+ownerSession.token,'x-csrf-token':ownerSession.csrfToken,'idempotency-key':'support-owner-key-01'};
 const handler=createSupportHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(now)});
 function addCustomer(tag,phone){
  const customer=createCustomer(db,{actorUserId:boot.userId,branchId:boot.branchId,displayName:'Customer '+tag,phone,
   idempotencyKey:'support-customer-'+tag,now});
  const userId='customer-'+tag;
  db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
   .run(userId,'Customer '+tag,customer.phoneNormalized,now,now);
  linkCustomerAccount(db,{actorUserId:boot.userId,branchId:boot.branchId,customerId:customer.id,userId,
   verificationNote:'Verified customer identity in person.',now});
  const session=createSession(db,{userId,now});
  return {customer,userId,headers:{origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken,
   'idempotency-key':'customer-'+tag+'-key-01'}};
 }
 return {db,...boot,handler,ownerHeaders,addCustomer};
}
test('customer creates idempotent branch ticket and cannot read another customer ticket',async t=>{
 const {db,handler,addCustomer}=fixture(t),a=addCustomer('a','777123456'),b=addCustomer('b','777123457');
 const payload={category:'delivery',subject:'Delivery question',message:'Please check my delivery order.'};
 const created=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:a.headers,body:payload});
 assert.equal(created.status,201);
 const replay=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:a.headers,body:payload});
 assert.equal(replay.status,200);assert.equal(replay.body.ticket.id,created.body.ticket.id);
 const conflict=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:a.headers,body:{...payload,subject:'Changed subject'}});
 assert.equal(conflict.status,409);
 const own=await handler({method:'GET',path:'/api/v1/customer/support/tickets',headers:a.headers});
 assert.equal(own.status,200);assert.equal(own.body.tickets.length,1);
 const other=await handler({method:'GET',path:'/api/v1/customer/support/tickets',headers:b.headers});
 assert.equal(other.body.tickets.length,0);
 const ticketId=created.body.ticket.id;
 const forbidden=await handler({method:'POST',path:'/api/v1/customer/support/tickets/'+ticketId+'/messages',
  headers:b.headers,body:{message:'Trying to access another ticket.'}});
 assert.equal(forbidden.status,404);
 const message=await handler({method:'POST',path:'/api/v1/customer/support/tickets/'+ticketId+'/messages',
  headers:a.headers,body:{message:'Here is another detail.'}});
 assert.equal(message.status,201);
 assert.equal(db.prepare('SELECT count(*) AS n FROM support_messages WHERE ticket_id=?').get(ticketId).n,2);
 assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE entity_type='support_ticket' AND entity_id=?").get(ticketId).n,2);
});
test('staff ticket access is branch-scoped and clinical tickets are hidden from ordinary support agents',async t=>{
 const {db,branchId,handler,ownerHeaders,addCustomer}=fixture(t),a=addCustomer('clinical','777123458');
 const normal=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:a.headers,
  body:{category:'complaint',subject:'Service complaint',message:'I need a staff member to contact me.'}});
 const clinical=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:{...a.headers,'idempotency-key':'customer-clinical-key-02'},
  body:{category:'clinical',subject:'Prescription question',message:'Please have the pharmacist review my prescription.'}});
 assert.equal(normal.status,201);assert.equal(clinical.status,201);
 const agentId='support-agent-test';
 db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(agentId,'Support Agent',now,now);
 db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(branchId,agentId,now,agentId);
 db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
  .run('support-agent-role-test',agentId,'role-support-agent',branchId,now,agentId);
 const session=createSession(db,{userId:agentId,now});
 const agentHeaders={origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken};
 const list=await handler({method:'GET',path:'/api/v1/support/tickets',headers:agentHeaders});
 assert.equal(list.status,200);assert.equal(list.body.tickets.length,1);
 assert.equal(list.body.tickets[0].category,'complaint');
 const hidden=await handler({method:'GET',path:'/api/v1/support/tickets/'+clinical.body.ticket.id,headers:agentHeaders});
 assert.equal(hidden.status,404);
 const clinicalReply=await handler({method:'POST',path:'/api/v1/support/tickets/'+clinical.body.ticket.id+'/messages',
  headers:agentHeaders,body:{message:'I cannot review this prescription.'}});
 assert.equal(clinicalReply.status,404);
 const ownerList=await handler({method:'GET',path:'/api/v1/support/tickets',headers:ownerHeaders});
 assert.equal(ownerList.status,200);assert.equal(ownerList.body.tickets.length,2);
 const reply=await handler({method:'POST',path:'/api/v1/support/tickets/'+clinical.body.ticket.id+'/messages',
  headers:ownerHeaders,body:{message:'Your question has been referred to the pharmacist for review.'}});
 assert.equal(reply.status,201);
 const customerView=await handler({method:'GET',path:'/api/v1/customer/support/tickets',headers:a.headers});
 const clinicalTicket=customerView.body.tickets.find(x=>x.id===clinical.body.ticket.id);
 assert.equal(clinicalTicket.messages.at(-1).body,'Your question has been referred to the pharmacist for review.');
 assert.throws(()=>db.prepare('UPDATE support_messages SET body=? WHERE ticket_id=?').run('tampered',clinical.body.ticket.id));
 assert.throws(()=>db.prepare('DELETE FROM support_messages WHERE ticket_id=?').run(clinical.body.ticket.id));
});
test('staff status updates require CSRF and are audited',async t=>{
 const {db,handler,ownerHeaders,addCustomer}=fixture(t),a=addCustomer('status','777123459');
 const created=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:a.headers,
  body:{category:'account',subject:'Account access',message:'I cannot sign in to my account.'}});
 const path='/api/v1/support/tickets/'+created.body.ticket.id;
 const noCsrf=await handler({method:'PATCH',path,headers:{origin,cookie:ownerHeaders.cookie},body:{status:'in_progress'}});
 assert.equal(noCsrf.status,403);
 const updated=await handler({method:'PATCH',path,headers:ownerHeaders,body:{status:'in_progress'}});
 assert.equal(updated.status,200);assert.equal(updated.body.status,'in_progress');
 assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='support.ticket.status_changed'").get().n,1);
});

test('pharmacist receives a separate clinical queue and cannot browse general support tickets',async t=>{
 const {db,branchId,handler,addCustomer}=fixture(t),a=addCustomer('pharmacist','777123460');
 const clinical=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:a.headers,
  body:{category:'clinical',subject:'Medicine review',message:'Please ask the pharmacist to review this medicine question.'}});
 const general=await handler({method:'POST',path:'/api/v1/customer/support/tickets',headers:{...a.headers,'idempotency-key':'customer-pharm-key-02'},
  body:{category:'delivery',subject:'Delivery status',message:'Please check the current delivery status.'}});
 const pharmacistId='pharmacist-support-test';
 db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(pharmacistId,'Pharmacist',now,now);
 db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)').run(branchId,pharmacistId,now,pharmacistId);
 db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,?,?,?)')
  .run('pharmacist-support-role',pharmacistId,'role-pharmacist',branchId,now,pharmacistId);
 const session=createSession(db,{userId:pharmacistId,now});
 const headers={origin,cookie:'__Host-pharmacy_session='+session.token,'x-csrf-token':session.csrfToken};
 const queue=await handler({method:'GET',path:'/api/v1/support/clinical-tickets',headers});
 assert.equal(queue.status,200);assert.equal(queue.body.tickets.length,1);
 const generalInClinical=await handler({method:'GET',path:'/api/v1/support/clinical-tickets/'+general.body.ticket.id,headers});
 assert.equal(generalInClinical.status,404);
 const generalQueue=await handler({method:'GET',path:'/api/v1/support/tickets',headers});
 assert.equal(generalQueue.status,403);
 const reply=await handler({method:'POST',path:'/api/v1/support/clinical-tickets/'+clinical.body.ticket.id+'/messages',
  headers,body:{message:'The pharmacy team will review your question.'}});
 assert.equal(reply.status,201);
});
