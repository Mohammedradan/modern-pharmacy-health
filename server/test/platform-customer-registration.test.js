import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession, authenticateSession } from '../src/platform/auth/authentication.js';
import { createAuthHttpHandlers } from '../src/platform/auth/http-auth.js';
import { createIdentityHttpHandlers } from '../src/platform/identity/http-identity.js';
import { getLinkedCustomerForUser } from '../src/platform/customers/accounts.js';
import { normalizeYemeniPhone } from '../src/platform/customers/registration.js';

const ORIGIN='https://pharmacy.example.test';
function setup(t, limits={}) {
  const dir=mkdtempSync(join(tmpdir(),'customer-registration-'));
  const dbPath=join(dir,'registration.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerEmail:'owner@example.test'});
  const db=new DatabaseSync(dbPath); db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  t.after(()=>db.close());
  const now='2026-06-01T00:00:00.000Z';
  db.prepare('INSERT INTO branch_storefront_settings(branch_id,is_enabled,updated_by,updated_at) VALUES(?,1,?,?)')
    .run(boot.branchId,boot.userId,now);
  const session=createSession(db,{userId:boot.userId,now});
  const headers={origin:ORIGIN,cookie:'pharmacy_session='+session.token,'x-csrf-token':session.csrfToken};
  const auth=createAuthHttpHandlers(db,{allowedOrigins:[ORIGIN],throttleSecret:randomBytes(32).toString('hex'),
    secureCookies:false,clock:()=>new Date(now),limits});
  const identity=createIdentityHttpHandlers(db,{allowedOrigins:[ORIGIN],secureCookies:false,clock:()=>new Date(now)});
  return {...boot,db,now,session,headers,auth,identity};
}
const regBody=(branchId,extra={})=>({displayName:'Customer One',phone:'0771234567',email:'customer@example.test',
  password:'customer-pass-8',branchId,...extra});
const call=(handler,method,path,headers,body={},remoteAddress='192.0.2.20',query={})=>
  handler({method,path,headers,body,query,remoteAddress});

test('normalizes supported Yemeni mobile forms and rejects malformed numbers',()=>{
  for(const value of ['771234567','0771234567','967771234567','+967771234567','00967771234567','٠٧٧١٢٣٤٥٦٧'])
    assert.equal(normalizeYemeniPhone(value),'+967771234567');
  assert.equal(normalizeYemeniPhone('071234567'),null);
  assert.equal(normalizeYemeniPhone('77123456'),null);
});

test('manual registration atomically creates inactive customer identity and admin approval enables customer role',async t=>{
  const x=setup(t);
  const created=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId));
  assert.equal(created.status,202);
  assert.equal(created.body.approvalRequired,true);
  const request=x.db.prepare('SELECT * FROM customer_registration_requests').get();
  assert.equal(request.status,'pending');
  assert.equal(request.decision_source,'pending');
  assert.equal(x.db.prepare('SELECT is_active FROM users WHERE id=?').get(request.user_id).is_active,0);
  assert.equal(x.db.prepare('SELECT is_active FROM customers WHERE id=?').get(request.customer_id).is_active,0);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code='customer'").get(request.user_id).n,1);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code<>'customer'").get(request.user_id).n,0);
  assert.equal(x.db.prepare('SELECT count(*) AS n FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(request.customer_id,x.branchId).n,1);

  const queue=await call(x.identity,'GET',`/api/v1/branches/${x.branchId}/customer-registrations`,x.headers);
  assert.equal(queue.status,200);
  assert.equal(queue.body.requests.length,1);
  assert.equal(Boolean(queue.body.requests[0].isActive), false);
  const decision=await call(x.identity,'POST',`/api/v1/branches/${x.branchId}/customer-registrations/${request.id}/decision`,
    x.headers,{decision:'approve',note:'Customer identity reviewed in branch'});
  assert.equal(decision.status,200);
  assert.equal(decision.body.result.status,'approved');
  const approvedQueue=await call(x.identity,'GET',`/api/v1/branches/${x.branchId}/customer-registrations`,x.headers,{},'192.0.2.20',{status:'all'});
  assert.equal(Boolean(approvedQueue.body.requests[0].isActive), true);
  assert.equal(x.db.prepare('SELECT is_active FROM users WHERE id=?').get(request.user_id).is_active,1);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code='customer'").get(request.user_id).n,1);
  assert.equal(getLinkedCustomerForUser(x.db,{userId:request.user_id}).id,request.customer_id);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='customer.registration.approved'").get().n,1);
});

test('automatic approval starts a session and grants only the customer role',async t=>{
  const x=setup(t);
  x.db.prepare("UPDATE storefront_registration_settings SET registration_mode='auto_approve' WHERE singleton_id=1").run();
  const result=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId));
  assert.equal(result.status,201);
  assert.equal(result.body.authenticated,true);
  assert.ok(result.headers['set-cookie']);
  const request=x.db.prepare('SELECT * FROM customer_registration_requests').get();
  assert.equal(request.status,'approved');
  assert.equal(request.decision_source,'self_service');
  assert.equal(request.reviewed_by,null);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code<>'customer'").get(request.user_id).n,0);
  assert.equal(getLinkedCustomerForUser(x.db,{userId:request.user_id}).id,request.customer_id);
});

test('registration mode is controlled only by an authorized owner and requires CSRF for changes',async t=>{
  const x=setup(t);
  const read=await call(x.identity,'GET','/api/v1/storefront/registration-settings',x.headers);
  assert.equal(read.status,200);
  assert.equal(read.body.mode,'manual_approval');
  const noCsrf=await call(x.identity,'PATCH','/api/v1/storefront/registration-settings',
    {origin:ORIGIN,cookie:x.headers.cookie},{mode:'auto_approve'});
  assert.equal(noCsrf.status,403);
  const changed=await call(x.identity,'PATCH','/api/v1/storefront/registration-settings',x.headers,{mode:'auto_approve'});
  assert.equal(changed.status,200);
  assert.equal(changed.body.result.mode,'auto_approve');
  const stale=await call(x.identity,'PATCH','/api/v1/identity/customer-registration-settings',x.headers,
    {mode:'disabled',expectedMode:'manual_approval'});
  assert.equal(stale.status,409);assert.equal(stale.body.error,'SETTINGS_CHANGED');
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='customer.registration.mode_changed'").get().n,1);
});

test('disabled registration rejects creation and extra privilege fields are rejected',async t=>{
  const x=setup(t);
  x.db.prepare("UPDATE storefront_registration_settings SET registration_mode='disabled' WHERE singleton_id=1").run();
  const disabled=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId));
  assert.equal(disabled.status,403);
  assert.equal(x.db.prepare('SELECT count(*) AS n FROM customer_registration_requests').get().n,0);
  x.db.prepare("UPDATE storefront_registration_settings SET registration_mode='manual_approval' WHERE singleton_id=1").run();
  const privilege=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId,{role:'owner',permissions:['*']}));
  assert.equal(privilege.status,400);
  assert.equal(x.db.prepare('SELECT count(*) AS n FROM users WHERE phone IS NOT NULL').get().n,0);
});

test('registration phone uniqueness is canonical and failed transactions leave no partial records',async t=>{
  const x=setup(t);
  const first=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId));
  assert.equal(first.status,202);
  const duplicate=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId,{phone:'+967771234567',email:'second@example.test'}),'192.0.2.21');
  assert.equal(duplicate.status,409);
  assert.equal(x.db.prepare('SELECT count(*) AS n FROM customer_registration_requests').get().n,1);
  x.db.prepare("UPDATE storefront_registration_settings SET registration_mode='auto_approve' WHERE singleton_id=1").run();
  x.db.prepare("UPDATE roles SET is_active=0 WHERE code='customer'").run();
  await assert.rejects(()=>call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},
    regBody(x.branchId,{phone:'0777654321',email:'third@example.test'}),'192.0.2.22'));
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM users WHERE phone='+967777654321'").get().n,0);
  assert.equal(x.db.prepare('SELECT count(*) AS n FROM customers WHERE phone_normalized=?').get('+967777654321').n,0);
});

test('registration rate limit applies to attempts by normalized identifier and source',async t=>{
  const x=setup(t,{identifierMax:1,sourceMax:3,windowMs:900000});
  const first=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId,{phone:'not-a-phone'}));
  assert.equal(first.status,400);
  const limited=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId,{phone:'not-a-phone'}));
  assert.equal(limited.status,429);
  assert.equal(limited.body.error,'REGISTRATION_THROTTLED');
});

test('rejection and suspension revoke sessions and append audit events',async t=>{
  const x=setup(t);
  const created=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},regBody(x.branchId));
  assert.equal(created.status,202);
  const pending=x.db.prepare('SELECT * FROM customer_registration_requests').get();
  const rejected=await call(x.identity,'POST',`/api/v1/branches/${x.branchId}/customer-registrations/${pending.id}/decision`,
    x.headers,{decision:'reject',note:'Duplicate identity confirmed by staff'});
  assert.equal(rejected.status,200);
  assert.equal(x.db.prepare('SELECT is_active FROM users WHERE id=?').get(pending.user_id).is_active,0);
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='customer.registration.rejected'").get().n,1);

  x.db.prepare("UPDATE storefront_registration_settings SET registration_mode='auto_approve' WHERE singleton_id=1").run();
  const approved=await call(x.auth,'POST','/api/v1/auth/register',{origin:ORIGIN},
    regBody(x.branchId,{phone:'0777654321',email:'approved@example.test'}),'192.0.2.30');
  assert.equal(approved.status,201);
  const active=x.db.prepare("SELECT * FROM customer_registration_requests WHERE normalized_phone='+967777654321'").get();
  const customerSession=createSession(x.db,{userId:active.user_id,now:x.now});
  const status=await call(x.identity,'PATCH',`/api/v1/branches/${x.branchId}/customers/${active.customer_id}/account-status`,
    x.headers,{isActive:false,note:'Customer account suspended after review'});
  assert.equal(status.status,200);
  assert.equal(status.body.result.revokedSessions,2);
  const suspendedQueue=await call(x.identity,'GET',`/api/v1/branches/${x.branchId}/customer-registrations`,x.headers,{},'192.0.2.20',{status:'all'});
  assert.equal(Boolean(suspendedQueue.body.requests.find(row=>row.customerId===active.customer_id).isActive), false);
  assert.throws(()=>authenticateSession(x.db,{token:customerSession.token,now:x.now,touch:false}),e=>e.code==='SESSION_INVALID');
  assert.equal(x.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='customer.account.suspended'").get().n,1);
});
