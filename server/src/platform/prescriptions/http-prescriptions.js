import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile,readFile,unlink,realpath,chmod,lstat} from 'node:fs/promises';
import {resolve,join,relative,sep} from 'node:path';
import {authorizePlatformRequest,PlatformPolicyError} from '../runtime/request-policy.js';
import {
 createPrescriptionRecord,listCustomerPrescriptions,getCustomerPrescription,
 listBranchPrescriptions,getBranchPrescription,startPrescriptionReview,
 decidePrescriptionReview,getPrescriptionStorageKey,PrescriptionConflictError
} from './service.js';
import {validatePrescriptionImageBytes,MAX_PRESCRIPTION_BYTES} from '../../../prescription-image.mjs';

function response(status,body,headers={}){return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8',...headers},body};}
function idempotency(headers){
 const value=headers['idempotency-key'];
 if(typeof value!=='string'||value.length<8||value.length>128)throw new TypeError('A valid Idempotency-Key is required.');
 return value;
}
function mapError(error,onError){
 onError(error);
 if(error instanceof PlatformPolicyError)return response(error.status,{error:error.code,message:error.message});
 if(error instanceof PrescriptionConflictError){
  if(error.message==='PHARMACIST_ROLE_REQUIRED')return response(403,{error:'PHARMACIST_ROLE_REQUIRED'});
  return response(409,{error:error.message});
 }
 if(Number.isInteger(error?.status))return response(error.status,{error:'INVALID_PRESCRIPTION_IMAGE',message:error.message});
 if(error instanceof TypeError||error instanceof RangeError)return response(400,{error:'INVALID_PRESCRIPTION_REQUEST',message:error.message});
 return response(500,{error:'INTERNAL_ERROR'});
}
function inside(parent,child){
 const rel=relative(parent,child);
 return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!rel.startsWith(sep));
}
export function createPrescriptionsHttpHandlers(db,{
 allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{},
 storageDir=resolve('server/data/private'),publicDir=resolve('server/public')
}={}){
 if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length)throw new TypeError('Database and explicit allowedOrigins are required.');
 const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
 const root=resolve(storageDir),publicRoot=resolve(publicDir);
 async function ensurePrivateRoot(){
  await mkdir(join(root,'prescriptions'),{recursive:true,mode:0o700});
  await chmod(root,0o700);
  const privateDirectory=join(root,'prescriptions');
  await chmod(privateDirectory,0o700);
  const [realRoot,realPublic,realPrivate]=await Promise.all([realpath(root),realpath(publicRoot),realpath(privateDirectory)]);
  if(inside(realPublic,realRoot)||inside(realPublic,realPrivate)||!inside(realRoot,realPrivate))
    throw new Error('Prescription storage must remain private and outside the public directory.');
  return realPrivate;
 }
 function authorize(method,headers,permissionCode,resourceCheck=null){
  return authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,permissionCode,
   resourceCheck,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()});
 }
 function safeKey(value){
  if(typeof value!=='string'||!/^[0-9a-f-]{36}$/i.test(value))throw new Error('Invalid private storage key.');
  return value;
 }
 async function removeFile(key){
  try{const directory=await ensurePrivateRoot();await unlink(join(directory,safeKey(key)+'.bin'));}catch{}
 }
 async function loadFile(key){
  const directory=await ensurePrivateRoot();return readFile(join(directory,safeKey(key)+'.bin'));
 }
 return async function handlePrescriptions({method,path,headers={},body={},query={}}){
  const customerImage=/^\/api\/v1\/customer\/prescriptions\/([^/]+)\/image$/.exec(path);
  const staffImage=/^\/api\/v1\/prescriptions\/([^/]+)\/image$/.exec(path);
  const staffReviewStart=/^\/api\/v1\/prescriptions\/([^/]+)\/review\/start$/.exec(path);
  const staffReviewDecision=/^\/api\/v1\/prescriptions\/([^/]+)\/review\/decision$/.exec(path);
  const staffItem=/^\/api\/v1\/prescriptions\/([^/]+)$/.exec(path);
  try{
   if(path==='/api/v1/customer/prescriptions'&&method==='GET'){
    const {identity}=authorize(method,headers,'customer.self.read');
    return response(200,{prescriptions:listCustomerPrescriptions(db,{userId:identity.userId,limit:query.limit===undefined?50:Number(query.limit)})??[]});
   }
   if(path==='/api/v1/customer/prescriptions'&&method==='POST'){
    const {identity}=authorize(method,headers,'customer.self.read');
    if(!Buffer.isBuffer(body))throw new TypeError('An image body is required.');
    const mime=String(headers['content-type']||'').split(';')[0].trim().toLowerCase();
    const [mimeType,bytes]=validatePrescriptionImageBytes(mime,body);
    if(bytes.length>MAX_PRESCRIPTION_BYTES)throw Object.assign(new Error('الحد الأقصى للصورة 5 ميغابايت.'),{status:413});
    const storageKey=randomUUID(),directory=await ensurePrivateRoot(),file=join(directory,storageKey+'.bin');
    await writeFile(file,bytes,{flag:'wx',mode:0o600});
    try{
     const result=createPrescriptionRecord(db,{userId:identity.userId,orderId:typeof query.orderId==='string'&&query.orderId.trim()?query.orderId.trim():null,
      storageKey,mimeType,sizeBytes:bytes.length,contentHash:createHash('sha256').update(bytes).digest('hex'),
      idempotencyKey:idempotency(headers),now:clock().toISOString()});
     if(result.replayed)await removeFile(storageKey);
     return response(result.replayed?200:201,{prescription:result.prescription,replayed:result.replayed});
    }catch(error){await removeFile(storageKey);throw error;}
   }
   if(customerImage&&method==='GET'){
    const prescriptionId=decodeURIComponent(customerImage[1]);
    const {identity}=authorize(method,headers,'customer.self.read',
     ({db:database,userId})=>Boolean(database.prepare(`SELECT 1 FROM prescriptions p
      JOIN customer_user_links l ON l.customer_id=p.customer_id AND l.user_id=? AND l.revoked_at IS NULL
      WHERE p.id=?`).get(userId,prescriptionId)));
    const key=getPrescriptionStorageKey(db,{prescriptionId,customerId:db.prepare('SELECT customer_id FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL').get(identity.userId)?.customer_id});
    if(!key)return response(404,{error:'PRESCRIPTION_NOT_FOUND'});
    const mime=db.prepare('SELECT mime_type FROM prescriptions WHERE id=?').get(prescriptionId).mime_type;
    const bytes=await loadFile(key);
    return response(200,bytes,{'content-type':mime,'content-disposition':'attachment; filename="prescription-'+prescriptionId+'.'+(mime==='image/png'?'png':'jpg')+'"',
     'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"});
   }
   if(path==='/api/v1/prescriptions'&&method==='GET'){
    const {identity,branch}=authorize(method,headers,'prescriptions.read');
    const pharmacist=db.prepare(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.is_active=1
      WHERE ur.user_id=? AND r.code='pharmacist' AND (ur.branch_id=? OR ur.branch_id IS NULL) LIMIT 1`).get(identity.userId,branch.id);
    return response(200,{pharmacist:Boolean(pharmacist),prescriptions:listBranchPrescriptions(db,{actorUserId:identity.userId,branchId:branch.id,
     status:typeof query.status==='string'?query.status:null,limit:query.limit===undefined?100:Number(query.limit)})});
   }
   if(staffItem&&method==='GET'){
    const prescriptionId=decodeURIComponent(staffItem[1]);
    const {identity,branch}=authorize(method,headers,'prescriptions.read',
     ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId)));
    const prescription=getBranchPrescription(db,{actorUserId:identity.userId,branchId:branch.id,prescriptionId});
    return prescription?response(200,{prescription}):response(404,{error:'PRESCRIPTION_NOT_FOUND'});
   }
   if(staffImage&&method==='GET'){
    const prescriptionId=decodeURIComponent(staffImage[1]);
    const {branch}=authorize(method,headers,'prescriptions.read',
     ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId)));
    const row=db.prepare('SELECT storage_key,mime_type FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branch.id);
    if(!row)return response(404,{error:'PRESCRIPTION_NOT_FOUND'});
    const bytes=await loadFile(row.storage_key);
    return response(200,bytes,{'content-type':row.mime_type,'content-disposition':'attachment; filename="prescription-'+prescriptionId+'.'+(row.mime_type==='image/png'?'png':'jpg')+'"',
     'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"});
   }
   if(staffReviewStart&&method==='POST'){
    const prescriptionId=decodeURIComponent(staffReviewStart[1]);
    const {identity,branch}=authorize(method,headers,'prescriptions.review',
     ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId)));
    return response(200,startPrescriptionReview(db,{actorUserId:identity.userId,branchId:branch.id,prescriptionId,now:clock().toISOString()}));
   }
   if(staffReviewDecision&&method==='POST'){
    const prescriptionId=decodeURIComponent(staffReviewDecision[1]);
    const {identity,branch}=authorize(method,headers,'prescriptions.review',
     ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId)));
    return response(200,decidePrescriptionReview(db,{actorUserId:identity.userId,branchId:branch.id,prescriptionId,
     decision:body.decision,note:body.note??null,now:clock().toISOString()}));
   }
   return response(404,{error:'NOT_FOUND'});
  }catch(error){return mapError(error,onError);}
 };
}
