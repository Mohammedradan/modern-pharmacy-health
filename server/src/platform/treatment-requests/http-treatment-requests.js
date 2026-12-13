import {resolve} from 'node:path';
import {authorizePlatformRequest,PlatformPolicyError} from '../request-policy.js';
import {createTreatmentMediaStore,TreatmentAttachmentError,attachmentExtension} from './media.js';
import {
  TreatmentRequestError,customerContext,createTreatmentRequest,listCustomerTreatmentRequests,
  getCustomerTreatmentRequest,getCustomerTreatmentAttachment,cancelCustomerTreatmentRequest,
  listBranchTreatmentRequests,getBranchTreatmentRequest,startTreatmentReview,quoteTreatmentRequest,
  requestTreatmentClarification,verifyTreatmentPrescription,rejectTreatmentRequest,approveTreatmentRequest,
  messageAccess,listTreatmentMessages,sendTreatmentMessage,getTreatmentMessageAttachment
} from './service.js';

function response(status,body,headers={}){
  return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8',...headers},body};
}
function binaryResponse(bytes,mimeType,fileName){
  return {
    status:200,
    headers:{
      'content-type':mimeType,
      'content-length':String(bytes.length),
      'content-disposition':'inline; filename="'+fileName+'.'+attachmentExtension(mimeType)+'"',
      'cache-control':'private, no-store',
      'x-content-type-options':'nosniff',
      'content-security-policy':"default-src 'none'; sandbox"
    },
    body:bytes
  };
}
function mapError(error,onError){
  if(error instanceof PlatformPolicyError)return response(error.status,{error:error.code,message:error.message});
  if(error instanceof TreatmentAttachmentError)return response(error.status,{error:'INVALID_ATTACHMENT',message:error.message});
  if(error instanceof TreatmentRequestError){
    const status=error.code==='REQUEST_NOT_FOUND'||error.code==='REQUEST_UNAVAILABLE'?404:
      error.code==='PHARMACIST_ROLE_REQUIRED'?403:
      ['PRESCRIPTION_VERIFICATION_REQUIRED','QUOTE_NOT_READY','QUOTE_NOT_ACCEPTED'].includes(error.code)?409:409;
    return response(status,{error:error.code,message:error.message});
  }
  if(error instanceof TypeError||error instanceof RangeError){
    return response(400,{error:'INVALID_TREATMENT_REQUEST',message:error.message});
  }
  onError(error);
  return response(500,{error:'INTERNAL_ERROR'});
}
function idempotency(headers,name='Idempotency-Key'){
  const value=headers['idempotency-key'];
  if(typeof value!=='string'||value.length<8||value.length>128)throw new TypeError('A valid '+name+' is required.');
  return value;
}
function mimeBucket(mimeType){
  const value=String(mimeType||'').split(';')[0].trim().toLowerCase();
  return value;
}

export function createTreatmentRequestsHttpHandlers(db,{
  allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{},
  storageDir=resolve('server/data/private'),publicDir=resolve('server/public')
}={}){
  if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length){
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
  const media=createTreatmentMediaStore({storageDir,publicDir});
  const authorize=(method,headers,permissionCode,resourceCheck=null)=>authorizePlatformRequest(db,{
    method,headers,allowedOrigins,cookieName,permissionCode,resourceCheck,
    requireResourceCheck:resourceCheck!==null,now:clock().toISOString()
  });
  /**
   * Ownership gate for customer routes. A different patient must receive 403
   * (privacy isolation) while an unknown id stays 404 so ids cannot be probed.
   */
  function assertCustomerOwns(requestId,userId){
    const customer=customerContext(db,userId);
    if(!customer)throw new TreatmentRequestError('CUSTOMER_PROFILE_NOT_FOUND','لا يوجد ملف عميل مرتبط بحسابك.');
    const row=db.prepare('SELECT customer_id AS customerId FROM treatment_requests WHERE id=?').get(requestId);
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(row.customerId!==customer.id){
      throw new PlatformPolicyError(403,'FORBIDDEN','لا تملك صلاحية الوصول إلى هذا الطلب.');
    }
    return customer;
  }
  /** Branch isolation gate for staff routes. */
  function assertStaffBranch(requestId,branchId){
    if(!branchId)throw new PlatformPolicyError(403,'FORBIDDEN','لا تملك صلاحية الوصول إلى هذا الطلب.');
    const row=db.prepare('SELECT branch_id AS branchId FROM treatment_requests WHERE id=?').get(requestId);
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(row.branchId!==branchId)throw new PlatformPolicyError(403,'FORBIDDEN','لا تملك صلاحية الوصول إلى هذا الطلب.');
  }
  function attachmentFromRequest(body){
    const value=body?.attachment;
    if(value===undefined||value===null)return null;
    if(typeof value!=='object'||typeof value.storageKey!=='string'){
      throw new TypeError('بيانات المرفق غير صالحة.');
    }
    return {storageKey:value.storageKey,mimeType:mimeBucket(value.mimeType),sizeBytes:Number(value.sizeBytes)};
  }

  return async function handleTreatmentRequests({method,path,headers={},body={},query={}}){
    const customerAttachmentUpload=/^\/api\/v1\/customer\/treatment-requests\/attachments$/.exec(path);
    const customerMessages=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/messages$/.exec(path);
    const customerMessageAttachment=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/messages\/([^/]+)\/attachment$/.exec(path);
    const customerApprove=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/approve$/.exec(path);
    const customerCancel=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/cancel$/.exec(path);
    const customerAttachment=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/attachment$/.exec(path);
    const customerItem=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)$/.exec(path);
    const staffAttachmentUpload=/^\/api\/v1\/treatment-requests\/attachments$/.exec(path);
    const staffMessages=/^\/api\/v1\/treatment-requests\/([^/]+)\/messages$/.exec(path);
    const staffMessageAttachment=/^\/api\/v1\/treatment-requests\/([^/]+)\/messages\/([^/]+)\/attachment$/.exec(path);
    const staffAttachment=/^\/api\/v1\/treatment-requests\/([^/]+)\/attachment$/.exec(path);
    const staffAction=/^\/api\/v1\/treatment-requests\/([^/]+)\/(review|quote|request-info|verify-prescription|reject)$/.exec(path);
    const staffItem=/^\/api\/v1\/treatment-requests\/([^/]+)$/.exec(path);
    let pendingKey=null;
    try{
      /* ---------------- Customer: create and upload ---------------- */
      if(customerAttachmentUpload&&method==='POST'){
        const {identity}=authorize(method,headers,'customer.self.read');
        if(!customerContext(db,identity.userId))return response(404,{error:'CUSTOMER_PROFILE_NOT_FOUND'});
        if(!Buffer.isBuffer(body))throw new TypeError('A binary attachment body is required.');
        const saved=await media.save({mimeType:mimeBucket(headers['content-type']),bytes:body});
        pendingKey=saved.storageKey;
        return response(201,{attachment:saved});
      }
      if(path==='/api/v1/customer/treatment-requests'&&method==='POST'){
        const {identity}=authorize(method,headers,'customer.self.read');
        const attachment=attachmentFromRequest(body);
        try{
          const result=createTreatmentRequest(db,{userId:identity.userId,requestType:body.requestType,
            medicineName:body.medicineName,dosageQuantity:body.dosageQuantity,
            symptomsDescription:body.symptomsDescription,symptomDuration:body.symptomDuration,
            ageGroup:body.ageGroup,allergies:body.allergies,chronicConditions:body.chronicConditions,
            patientNote:body.patientNote,attachment,idempotencyKey:idempotency(headers),
            now:clock().toISOString()});
          if(result.replayed&&attachment)await media.remove(attachment.storageKey);
          return response(result.replayed?200:201,result);
        }catch(error){
          if(attachment)await media.remove(attachment.storageKey);
          throw error;
        }
      }
      if(path==='/api/v1/customer/treatment-requests'&&method==='GET'){
        const {identity}=authorize(method,headers,'customer.self.read');
        const requests=listCustomerTreatmentRequests(db,{userId:identity.userId,
          limit:query.limit===undefined?50:Number(query.limit)});
        return requests===null?response(404,{error:'CUSTOMER_PROFILE_NOT_FOUND'}):response(200,{requests});
      }
      if(customerItem&&method==='GET'){
        const requestId=decodeURIComponent(customerItem[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const request=getCustomerTreatmentRequest(db,{userId:identity.userId,requestId});
        return request?response(200,{request}):response(404,{error:'REQUEST_NOT_FOUND'});
      }
      if(customerAttachment&&method==='GET'){
        const requestId=decodeURIComponent(customerAttachment[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const file=getCustomerTreatmentAttachment(db,{userId:identity.userId,requestId});
        if(!file)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        const bytes=await media.load(file.storageKey);
        return binaryResponse(bytes,file.mimeType,file.fileName);
      }
      if(customerApprove&&method==='POST'){
        const requestId=decodeURIComponent(customerApprove[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        return response(200,approveTreatmentRequest(db,{userId:identity.userId,requestId,
          deliveryMethod:body.deliveryMethod,deliveryAddress:body.deliveryAddress,
          deliveryNotes:body.deliveryNotes,idempotencyKey:idempotency(headers),
          now:clock().toISOString()}));
      }
      if(customerCancel&&method==='POST'){
        const requestId=decodeURIComponent(customerCancel[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        return response(200,cancelCustomerTreatmentRequest(db,{userId:identity.userId,requestId,
          reason:body.reason??null,now:clock().toISOString()}));
      }

      /* ---------------- Customer conversation ---------------- */
      if(customerMessages&&method==='GET'){
        const requestId=decodeURIComponent(customerMessages[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        return response(200,{messages:listTreatmentMessages(db,{requestId,viewer:'patient',
          afterId:typeof query.after_id==='string'?query.after_id:null,
          limit:query.limit===undefined?200:Number(query.limit),markRead:true,now:clock().toISOString()})});
      }
      if(customerMessages&&method==='POST'){
        const requestId=decodeURIComponent(customerMessages[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const attachment=attachmentFromRequest(body);
        try{
          const result=sendTreatmentMessage(db,{requestId,actorUserId:identity.userId,viewer:'patient',
            body:body.body??null,attachment,now:clock().toISOString()});
          return response(201,result);
        }catch(error){
          if(attachment)await media.remove(attachment.storageKey);
          throw error;
        }
      }
      if(customerMessageAttachment&&method==='GET'){
        const requestId=decodeURIComponent(customerMessageAttachment[1]);
        const messageId=decodeURIComponent(customerMessageAttachment[2]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const file=getTreatmentMessageAttachment(db,{requestId,messageId,viewer:'patient'});
        if(!file)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        return binaryResponse(await media.load(file.storageKey),file.mimeType,'message-'+messageId);
      }

      /* ---------------- Staff queue and review ---------------- */
      if(path==='/api/v1/treatment-requests'&&method==='GET'){
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        const requests=listBranchTreatmentRequests(db,{actorUserId:identity.userId,branchId:branch.id,
          filter:typeof query.filter==='string'?query.filter:'all',
          requestType:typeof query.type==='string'&&query.type?query.type:null,
          search:typeof query.search==='string'?query.search:'',
          limit:query.limit===undefined?100:Number(query.limit)});
        return response(200,{requests,branchId:branch.id});
      }
      if(staffAction&&method==='POST'){
        const requestId=decodeURIComponent(staffAction[1]);
        const action=staffAction[2];
        const {identity,branch}=authorize(method,headers,'treatment_requests.review');
        assertStaffBranch(requestId,branch?.id??null);
        const now=clock().toISOString();
        if(action==='review'){
          return response(200,startTreatmentReview(db,{actorUserId:identity.userId,branchId:branch.id,requestId,now}));
        }
        if(action==='quote'){
          return response(200,quoteTreatmentRequest(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,items:body.items,pharmacistNotes:body.pharmacistNotes??null,
            usageInstructions:body.usageInstructions??null,now}));
        }
        if(action==='request-info'){
          return response(200,requestTreatmentClarification(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,message:body.message??null,suggestedReply:body.suggestedReply??null,now}));
        }
        if(action==='verify-prescription'){
          return response(200,verifyTreatmentPrescription(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,note:body.note??null,now}));
        }
        return response(200,rejectTreatmentRequest(db,{actorUserId:identity.userId,branchId:branch.id,
          requestId,reason:body.reason,now}));
      }
      if(staffAttachmentUpload&&method==='POST'){
        authorize(method,headers,'treatment_requests.review');
        if(!Buffer.isBuffer(body))throw new TypeError('A binary attachment body is required.');
        const saved=await media.save({mimeType:mimeBucket(headers['content-type']),bytes:body});
        pendingKey=saved.storageKey;
        return response(201,{attachment:saved});
      }
      if(staffMessages&&method==='GET'){
        const requestId=decodeURIComponent(staffMessages[1]);
        const {branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        return response(200,{messages:listTreatmentMessages(db,{requestId,viewer:'staff',
          afterId:typeof query.after_id==='string'?query.after_id:null,
          limit:query.limit===undefined?200:Number(query.limit),markRead:true,now:clock().toISOString()})});
      }
      if(staffMessages&&method==='POST'){
        const requestId=decodeURIComponent(staffMessages[1]);
        const {identity,branch}=authorize(method,headers,'treatment_requests.review');
        assertStaffBranch(requestId,branch?.id??null);
        const attachment=attachmentFromRequest(body);
        try{
          return response(201,sendTreatmentMessage(db,{requestId,actorUserId:identity.userId,viewer:'staff',
            body:body.body??null,attachment,now:clock().toISOString()}));
        }catch(error){
          if(attachment)await media.remove(attachment.storageKey);
          throw error;
        }
      }
      if(staffMessageAttachment&&method==='GET'){
        const requestId=decodeURIComponent(staffMessageAttachment[1]);
        const messageId=decodeURIComponent(staffMessageAttachment[2]);
        const {branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        const file=getTreatmentMessageAttachment(db,{requestId,messageId,viewer:'staff'});
        if(!file)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        return binaryResponse(await media.load(file.storageKey),file.mimeType,'message-'+messageId);
      }
      if(staffAttachment&&method==='GET'){
        const requestId=decodeURIComponent(staffAttachment[1]);
        const {branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        const row=db.prepare('SELECT attachment_storage_key AS key,attachment_mime_type AS mime FROM treatment_requests WHERE id=? AND branch_id=?')
          .get(requestId,branch.id);
        if(!row?.key)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        return binaryResponse(await media.load(row.key),row.mime,'treatment-request-'+requestId);
      }
      if(staffItem&&method==='GET'){
        const requestId=decodeURIComponent(staffItem[1]);
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        const request=getBranchTreatmentRequest(db,{actorUserId:identity.userId,branchId:branch.id,requestId,
          markStaffRead:query.markRead!=='false',now:clock().toISOString()});
        return request?response(200,{request}):response(404,{error:'REQUEST_NOT_FOUND'});
      }
      return response(404,{error:'NOT_FOUND'});
    }catch(error){
      const mapped=mapError(error,onError);
      // Only clean up an uploaded file when the message/request was not persisted.
      if(pendingKey&&mapped.status>=400)await media.remove(pendingKey);
      return mapped;
    }
  };
}
