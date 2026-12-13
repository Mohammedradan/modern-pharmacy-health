import { randomUUID } from 'node:crypto';
import { mkdir,writeFile,readFile,unlink,realpath,chmod } from 'node:fs/promises';
import { resolve,join,relative,sep } from 'node:path';
import { authorizePlatformRequest,PlatformPolicyError } from '../request-policy.js';
import * as service from './service.js';
import { validatePrescriptionImageBytes } from '../../../prescription-image.mjs';
import { getLinkedCustomerForUser } from '../customer-accounts.js';
import { listStorefrontProducts } from '../storefront/service.js';

function response(status,body,headers={}){return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8',...headers},body};}
function inside(parent,child){const rel=relative(parent,child);return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!rel.startsWith(sep));}
function parseAttachment(data) {
 if(data==null)return null;
 if(typeof data!=='string'||data.length>7*1024*1024)throw Object.assign(new Error('Invalid attachment.'),{status:413});
 const match=/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
 if(!match||match[2].length%4)throw Object.assign(new Error('Unsupported attachment type.'),{status:415});
 const bytes=Buffer.from(match[2],'base64');
 if(!bytes.length||bytes.length>5*1024*1024||bytes.toString('base64')!==match[2])throw Object.assign(new Error('Attachment exceeds 5 MiB or is malformed.'),{status:413});
 const mime=match[1];
 if(mime==='image/jpeg'||mime==='image/png')validatePrescriptionImageBytes(mime,bytes);
 else if(mime==='image/webp'){
  if(bytes.length<20||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'||bytes.readUInt32LE(4)+8!==bytes.length||!['VP8 ','VP8L','VP8X'].includes(bytes.toString('ascii',12,16)))throw Object.assign(new Error('Invalid WEBP image.'),{status:415});
 }else{
  const tail=bytes.toString('latin1',Math.max(0,bytes.length-1024));
  if(bytes.toString('ascii',0,5)!=='%PDF-'||!tail.includes('%%EOF'))throw Object.assign(new Error('Invalid PDF document.'),{status:415});
 }
 return {bytes,mimeType:mime,sizeBytes:bytes.length};
}
export function createTreatmentRequestsHttpHandlers(db,{allowedOrigins,secureCookies=true,storageDir=resolve('server/data/private'),publicDir=resolve('server/public'),clock=()=>new Date(),defaultCountryCode='+967',onError=()=>{}}={}){
 if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length)throw new TypeError('Database and explicit allowedOrigins are required.');
 const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session',root=resolve(storageDir),publicRoot=resolve(publicDir);
 async function directory(){const dir=join(root,'treatment-requests');await mkdir(dir,{recursive:true,mode:0o700});await chmod(root,0o700);await chmod(dir,0o700);const [r,p,d]=await Promise.all([realpath(root),realpath(publicRoot),realpath(dir)]);if(inside(p,r)||inside(p,d)||!inside(r,d))throw new Error('Treatment files must be outside public root.');return d;}
 async function save(file){if(!file)return null;const storageKey=randomUUID(),dir=await directory();await writeFile(join(dir,storageKey+'.bin'),file.bytes,{flag:'wx',mode:0o600});return {storageKey,mimeType:file.mimeType,sizeBytes:file.sizeBytes};}
 async function remove(file){if(!file?.storageKey)return;try{await unlink(join(await directory(),file.storageKey+'.bin'));}catch{}}
 async function load(key){if(!/^[0-9a-f-]{36}$/i.test(key))return null;return readFile(join(await directory(),key+'.bin'));}
 function authorize(method,headers,permissionCode,resourceCheck=null){return authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,permissionCode,resourceCheck,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()});}
 function mapError(e){onError(e);if(e instanceof PlatformPolicyError)return response(e.status,{error:e.code,message:e.message});if(Number.isInteger(e?.status))return response(e.status,{error:e.message});if(e instanceof TypeError||e instanceof RangeError)return response(400,{error:'INVALID_TREATMENT_REQUEST',message:e.message});return response(500,{error:'INTERNAL_ERROR'});}
 return async function handle({method,path,headers={},body={},query={}}){const customer=path==='/api/v1/customer/treatment-requests';const staff=path==='/api/v1/treatment-requests';const item=/^\/api\/v1\/(customer\/)?treatment-requests\/([^/]+)$/.exec(path);const messages=/^\/api\/v1\/(customer\/)?treatment-requests\/([^/]+)\/messages$/.exec(path);const action=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/(approve|cancel)$/.exec(path);const attachment=/^\/api\/v1\/(customer\/)?treatment-requests\/([^/]+)\/attachments\/([0-9a-f-]{36})$/.exec(path);let stored=null;
 try{
  if(path==='/api/v1/customer/treatment-requests/catalog'&&method==='GET'){
   const {identity}=authorize(method,headers,'customer.self.read');
   const linked=getLinkedCustomerForUser(db,{userId:identity.userId});
   const branch=db.prepare('SELECT linked_branch_id AS branchId FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL').get(identity.userId);
   if(!linked||!branch?.branchId)return response(404,{error:'CUSTOMER_BRANCH_NOT_FOUND'});
   let products=[];try{const catalog=listStorefrontProducts(db,{branchId:branch.branchId,search:typeof query.search==='string'?query.search:'',limit:Math.min(20,Math.max(1,Number(query.limit)||10)),now:clock().toISOString()});products=catalog.products||[];}catch{products=[];}
   return response(200,{products});
  }
  if(customer&&method==='POST'){const {identity}=authorize(method,headers,'customer.self.read');const file=parseAttachment(body.attachmentBase64);stored=await save(file);try{const request=service.createTreatmentRequest(db,{...body,attachment:stored,userId:identity.userId,now:clock().toISOString()});return response(201,{request});}catch(e){await remove(stored);throw e;}}
  if(customer&&method==='GET'){const {identity}=authorize(method,headers,'customer.self.read');return response(200,{requests:service.listCustomerTreatmentRequests(db,{userId:identity.userId,limit:query.limit===undefined?50:Number(query.limit)})||[]});}
  if(staff&&method==='GET'){const {identity,branch}=authorize(method,headers,'treatment_requests.read');return response(200,{requests:service.listBranchTreatmentRequests(db,{userId:identity.userId,branchId:branch.id,status:query.status||null,type:query.type||null,unreadOnly:query.unread==='true',limit:query.limit===undefined?100:Number(query.limit)})});}
  if(item&&method==='GET'){const id=decodeURIComponent(item[2]);if(item[1]){const {identity}=authorize(method,headers,'customer.self.read',({db:d,userId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests r JOIN customer_user_links l ON l.customer_id=r.customer_id AND l.user_id=? AND l.revoked_at IS NULL WHERE r.id=?').get(userId,id)));return response(200,{request:service.getCustomerTreatmentRequest(db,{userId:identity.userId,requestId:id})});}const {identity,branch}=authorize(method,headers,'treatment_requests.read',({db:d,branchId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests WHERE id=? AND branch_id=?').get(id,branchId)));const r=service.listBranchTreatmentRequests(db,{userId:identity.userId,branchId:branch.id,limit:200}).find(x=>x.id===id);return r?response(200,{request:r}):response(404,{error:'TREATMENT_REQUEST_NOT_FOUND'});}
  if(messages&&method==='GET'){const id=decodeURIComponent(messages[2]);let side;if(messages[1]){const {identity}=authorize(method,headers,'customer.self.read',({db:d,userId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests r JOIN customer_user_links l ON l.customer_id=r.customer_id AND l.user_id=? AND l.revoked_at IS NULL WHERE r.id=?').get(userId,id)));side='patient';service.markTreatmentMessagesRead(db,{requestId:id,side,now:clock().toISOString()});return response(200,{messages:service.listTreatmentMessages(db,{requestId:id,side,afterId:Math.max(0,Number(query.after_id)||0),now:clock().toISOString()})});}const {identity,branch}=authorize(method,headers,'treatment_requests.read',({db:d,branchId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests WHERE id=? AND branch_id=?').get(id,branchId)));side='staff';service.markTreatmentMessagesRead(db,{requestId:id,side,now:clock().toISOString()});return response(200,{messages:service.listTreatmentMessages(db,{requestId:id,side,afterId:Math.max(0,Number(query.after_id)||0),now:clock().toISOString()})});}
  if(messages&&method==='POST'){
   const id=decodeURIComponent(messages[2]);
   let identity,branch,side;
   if(messages[1]){
    const auth=authorize(method,headers,'customer.self.read',({db:d,userId})=>Boolean(
     d.prepare('SELECT 1 FROM treatment_requests r JOIN customer_user_links l ON l.customer_id=r.customer_id AND l.user_id=? AND l.revoked_at IS NULL WHERE r.id=?').get(userId,id)
    ));
    identity=auth.identity;side='patient';
   }else{
    const auth=authorize(method,headers,'treatment_requests.review',({db:d,branchId})=>Boolean(
     d.prepare('SELECT 1 FROM treatment_requests WHERE id=? AND branch_id=?').get(id,branchId)
    ));
    identity=auth.identity;branch=auth.branch;side='staff';
   }
   const file=parseAttachment(body.attachmentBase64);stored=await save(file);
   try{
    const result=side==='patient'
     ?service.sendTreatmentMessage(db,{userId:identity.userId,requestId:id,body:body.body,attachment:stored,now:clock().toISOString()})
     :service.sendPharmacistTreatmentMessage(db,{userId:identity.userId,branchId:branch.id,requestId:id,body:body.body,attachment:stored,now:clock().toISOString()});
    return response(201,{message:result});
   }catch(e){await remove(stored);throw e;}
  }
  if(action&&method==='POST'){const id=decodeURIComponent(action[1]),{identity}=authorize(method,headers,'customer.self.read',({db:d,userId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests r JOIN customer_user_links l ON l.customer_id=r.customer_id AND l.user_id=? AND l.revoked_at IS NULL WHERE r.id=?').get(userId,id)));if(action[2]==='cancel')return response(200,service.cancelCustomerTreatmentRequest(db,{userId:identity.userId,requestId:id,now:clock().toISOString()}));return response(201,service.approveTreatmentQuote(db,{userId:identity.userId,requestId:id,deliveryMethod:body.deliveryMethod,deliveryAddress:body.deliveryAddress,now:clock().toISOString(),defaultCountryCode}));}
  if(attachment&&method==='GET'){const id=decodeURIComponent(attachment[2]),key=attachment[3];let info;if(attachment[1]){const {identity}=authorize(method,headers,'customer.self.read',({db:d,userId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests r JOIN customer_user_links l ON l.customer_id=r.customer_id AND l.user_id=? AND l.revoked_at IS NULL WHERE r.id=?').get(userId,id)));info=service.getTreatmentAttachment(db,{requestId:id,storageKey:key,side:'patient',userId:identity.userId});}else{const {identity,branch}=authorize(method,headers,'treatment_requests.read',({db:d,branchId})=>Boolean(d.prepare('SELECT 1 FROM treatment_requests WHERE id=? AND branch_id=?').get(id,branchId)));info=service.getTreatmentAttachment(db,{requestId:id,storageKey:key,side:'staff',userId:identity.userId,branchId:branch.id});}if(!info)return response(404,{error:'ATTACHMENT_NOT_FOUND'});const bytes=await load(key);return response(200,bytes,{'content-type':info.mimeType,'content-disposition':'inline; filename="medical-attachment"','cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"});}
  if(staff&&method==='POST'){const {identity,branch}=authorize(method,headers,'treatment_requests.review');const result=service.reviewTreatmentRequest(db,{userId:identity.userId,branchId:branch.id,requestId:body.requestId,action:body.action,items:body.items,notes:body.notes,usageInstructions:body.usageInstructions,rejectionReason:body.rejectionReason,prescriptionVerified:body.prescriptionVerified===true,now:clock().toISOString()});return response(200,{request:result});}
  return response(404,{error:'NOT_FOUND'});
 }catch(e){if(stored)await remove(stored);return mapError(e);}
 };
}
