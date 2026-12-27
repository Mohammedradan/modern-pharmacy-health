import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {authorizePlatformRequest,PlatformPolicyError} from '../runtime/request-policy.js';
import {createTreatmentMediaStore,TreatmentAttachmentError,attachmentExtension} from './media.js';
import {getLinkedCustomerForUser} from '../customers/accounts.js';
import {listStorefrontProducts} from '../storefront/service.js';
import {setTreatmentPartnerShareConsent,expireRoutedRequests} from '../partner/service.js';
import {
  TreatmentRequestError,customerContext,createTreatmentRequest,listCustomerTreatmentRequests,
  getCustomerTreatmentRequest,getCustomerTreatmentAttachment,cancelCustomerTreatmentRequest,
  listBranchTreatmentRequests,getBranchTreatmentRequest,startTreatmentReview,quoteTreatmentRequest,
  requestTreatmentClarification,verifyTreatmentPrescription,rejectTreatmentRequest,approveTreatmentRequest,remindTreatmentPatient,
  messageAccess,listTreatmentMessages,sendTreatmentMessage,getTreatmentMessageAttachment
} from './service.js';

/**
 * Treatment-request HTTP surface.
 *
 * Two clients share these tables:
 *  - the embedded workflow (`/treatment-requests/:id/{review,quote,request-info,…}`
 *    with binary uploads and versioned quotes);
 *  - the standalone console (`/treatment-requests` command envelope plus
 *    `attachmentBase64` / `attachments/:key` reads).
 * Both contracts are served here so neither screen loses its route.
 */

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
      error.code==='PHARMACIST_ROLE_REQUIRED'?403:409;
    return response(status,{error:error.code,message:error.message});
  }
  if(Number.isInteger(error?.status))return response(error.status,{error:error.code??'INVALID_ATTACHMENT',message:error.message});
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
/**
 * Idempotency is mandatory for the embedded client (it always sends the header)
 * and for any replayable retry. Console callers that post a command envelope
 * without the header still get a deterministic per-payload key, so a double tap
 * cannot create two requests or two orders.
 */
function idempotencyFor(headers,body,method,scope){
  const provided=headers['idempotency-key'];
  if(typeof provided==='string'&&provided.length>=8&&provided.length<=128)return provided;
  if(provided!==undefined&&provided!==null)throw new TypeError('A valid Idempotency-Key is required.');
  if(method!=='POST')throw new TypeError('A valid Idempotency-Key is required.');
  return scope+'-'+createHash('sha256').update(JSON.stringify(body??{})).digest('hex').slice(0,40);
}
function mimeBucket(mimeType){
  return String(mimeType||'').split(';')[0].trim().toLowerCase();
}
const BASE64_PREFIX=/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/]+={0,2})$/;
/**
 * Legacy `attachmentBase64` envelopes (data URL) are normalised into the same
 * validated media store used by the binary endpoints.
 */
function base64Payload(value){
  if(typeof value!=='string'||value.length>8*1024*1024){
    throw new TreatmentAttachmentError('بيانات المرفق غير صالحة.',415);
  }
  const match=BASE64_PREFIX.exec(value);
  if(!match||match[2].length%4)throw new TreatmentAttachmentError('أنواع المرفقات المسموحة هي JPG أو PNG أو WebP أو PDF فقط.',415);
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.toString('base64')!==match[2])throw new TreatmentAttachmentError('تعذر قراءة الملف المرفق.',400);
  return {declared:mimeBucket(match[1]),bytes};
}

export function createTreatmentRequestsHttpHandlers(db,{
  allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{},
  storageDir=resolve('server/data/private'),publicDir=resolve('server/public'),
  defaultCountryCode='+967'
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
  async function discardUnused(attachment){
    if(!attachment)return;
    // A retry may refer to the exact file already committed by the first attempt.
    const used=db.prepare(`SELECT 1 FROM treatment_requests WHERE attachment_storage_key=?
      UNION ALL SELECT 1 FROM treatment_request_messages WHERE attachment_storage_key=? LIMIT 1`)
      .get(attachment.storageKey,attachment.storageKey);
    if(!used)await media.remove(attachment.storageKey);
  }
  function attachmentKeyFor(requestId){
    return db.prepare('SELECT attachment_storage_key AS storageKey,attachment_mime_type AS mimeType FROM treatment_requests WHERE id=?').get(requestId);
  }
  /**
   * Legacy `/attachments/:key` reads accept either the request's own intake image
   * or an attachment authored inside its conversation, and never anything else.
   */
  function attachmentByKey(requestId,key){
    const own=db.prepare(`SELECT attachment_storage_key AS storageKey,attachment_mime_type AS mimeType
      FROM treatment_requests WHERE id=? AND attachment_storage_key=?`).get(requestId,key);
    if(own?.storageKey)return own;
    return db.prepare(`SELECT attachment_storage_key AS storageKey,attachment_mime_type AS mimeType
      FROM treatment_request_messages WHERE request_id=? AND attachment_storage_key=?`).get(requestId,key)??null;
  }
  /**
   * Legacy `attachmentBase64` data URL -> the same validated private media store.
   * Returns the saved descriptor (or null) so callers can roll it back on failure.
   */
  async function saveInline(value){
    if(value===undefined||value===null)return null;
    const {declared,bytes}=base64Payload(value);
    return media.save({mimeType:declared,bytes});
  }
  function normaliseCursor(value){
    if(typeof value!=='string'||value==='')return null;
    // The standalone console sends `0` as "from the beginning".
    return value==='0'?null:value;
  }
  /** Staff-facing request projection shared by the detail and command responses. */
  function branchRequestView(db,{actorUserId,branchId,requestId,markStaffRead=false}){
    const request=getBranchTreatmentRequest(db,{actorUserId,branchId,requestId,markStaffRead,
      now:clock().toISOString()});
    if(!request)return null;
    return {...request,patientName:request.customer?.name??null,
      patientPhone:request.customer?.phone??null,symptoms:request.symptomsDescription,
      attachmentStorageKey:request.attachment?.storageKey??null,
      attachmentMimeType:request.attachment?.mimeType??null};
  }
  function statusFilter(status){
    if(typeof status!=='string'||!status)return 'all';
    return ({submitted:'new',quoted:'awaiting_patient',needs_info:'needs_info',converted_to_order:'completed'})[status]??'all';
  }

  return async function handleTreatmentRequests({method,path,headers={},body={},query={}}){
    const customerAttachmentUpload=/^\/api\/v1\/customer\/treatment-requests\/attachments$/.exec(path);
    const customerMessages=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/messages$/.exec(path);
    const customerMessageAttachment=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/messages\/([^/]+)\/attachment$/.exec(path);
    const customerApprove=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/approve$/.exec(path);
    const customerCancel=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/cancel$/.exec(path);
    const customerAttachment=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/attachment$/.exec(path);
    const customerLegacyAttachment=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/attachments\/([0-9a-fA-F-]{36})$/.exec(path);
    const customerItem=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)$/.exec(path);
    const customerCatalog=/^\/api\/v1\/customer\/treatment-requests\/catalog$/.exec(path);
    const customerConsent=/^\/api\/v1\/customer\/treatment-requests\/([^/]+)\/partner-consent$/.exec(path);
    const staffAttachmentUpload=/^\/api\/v1\/treatment-requests\/attachments$/.exec(path);
    const staffMessages=/^\/api\/v1\/treatment-requests\/([^/]+)\/messages$/.exec(path);
    const staffMessageAttachment=/^\/api\/v1\/treatment-requests\/([^/]+)\/messages\/([^/]+)\/attachment$/.exec(path);
    const staffAttachment=/^\/api\/v1\/treatment-requests\/([^/]+)\/attachment$/.exec(path);
    const staffLegacyAttachment=/^\/api\/v1\/treatment-requests\/([^/]+)\/attachments\/([0-9a-fA-F-]{36})$/.exec(path);
    const staffAction=/^\/api\/v1\/treatment-requests\/([^/]+)\/(review|quote|request-info|verify-prescription|reject|remind)$/.exec(path);
    const staffItem=/^\/api\/v1\/treatment-requests\/([^/]+)$/.exec(path);
    try{
      /* ---------------- Customer: create and upload ---------------- */
      if(customerAttachmentUpload&&method==='POST'){
        const {identity}=authorize(method,headers,'customer.self.read');
        if(!customerContext(db,identity.userId))return response(404,{error:'CUSTOMER_PROFILE_NOT_FOUND'});
        if(!Buffer.isBuffer(body))throw new TypeError('A binary attachment body is required.');
        const saved=await media.save({mimeType:mimeBucket(headers['content-type']),bytes:body});
        return response(201,{attachment:saved});
      }
      if(customerCatalog&&method==='GET'){
        // The intake form suggests published catalogue items for the customer's branch.
        const {identity}=authorize(method,headers,'customer.self.read');
        const linked=getLinkedCustomerForUser(db,{userId:identity.userId});
        const branch=db.prepare('SELECT linked_branch_id AS branchId FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL').get(identity.userId);
        if(!linked||!branch?.branchId)return response(404,{error:'CUSTOMER_BRANCH_NOT_FOUND'});
        let products=[];
        try{
          products=listStorefrontProducts(db,{branchId:branch.branchId,
            search:typeof query.search==='string'?query.search:'',
            limit:Math.min(20,Math.max(1,Number(query.limit)||10)),now:clock().toISOString()}).products||[];
        }catch{products=[];}
        return response(200,{products});
      }
      if(path==='/api/v1/customer/treatment-requests'&&method==='POST'){
        const {identity}=authorize(method,headers,'customer.self.read');
        // Inline data URLs keep the standalone console working; the embedded form
        // uploads binary first and sends `attachment`. Exactly one may be used.
        if(body.attachment && body.attachmentBase64)throw new TypeError('اختر مرفقاً واحداً فقط.');
        const inline=await saveInline(body.attachmentBase64);
        const mediaAttachment=attachmentFromRequest(body)??inline;
        try{
          const result=createTreatmentRequest(db,{userId:identity.userId,requestType:body.requestType,
            medicineName:body.medicineName??null,
            dosageQuantity:body.dosageQuantity??body.requestedQuantity??null,
            symptomsDescription:body.symptomsDescription??body.symptoms??null,
            symptomDuration:body.symptomDuration??null,ageGroup:body.ageGroup??null,
            allergies:body.allergies??null,chronicConditions:body.chronicConditions??null,
            patientNote:body.patientNote??body.note??null,
            attachment:mediaAttachment,idempotencyKey:idempotencyFor(headers,body,method,'create'),now:clock().toISOString()});
          if(result.replayed)await discardUnused(mediaAttachment);
          return response(result.replayed?200:201,result);
        }catch(error){
          await discardUnused(mediaAttachment);
          throw error;
        }
      }
      if(path==='/api/v1/customer/treatment-requests'&&method==='GET'){
        const {identity}=authorize(method,headers,'customer.self.read');
        const requests=listCustomerTreatmentRequests(db,{userId:identity.userId,
          limit:query.limit===undefined?50:Number(query.limit)});
        return requests===null?response(404,{error:'CUSTOMER_PROFILE_NOT_FOUND'}):response(200,{requests});
      }
      if(customerConsent&&method==='POST'){
        const requestId=decodeURIComponent(customerConsent[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        if(typeof body.consent!=='boolean')throw new TypeError('موافقة صريحة مطلوبة.');
        return response(200,setTreatmentPartnerShareConsent(db,{userId:identity.userId,requestId,
          consent:body.consent,now:clock().toISOString()}));
      }
      if(customerItem&&method==='GET'){
        const requestId=decodeURIComponent(customerItem[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const request=getCustomerTreatmentRequest(db,{userId:identity.userId,requestId});
        return request?response(200,{request}):response(404,{error:'REQUEST_NOT_FOUND'});
      }
      if((customerAttachment||customerLegacyAttachment)&&method==='GET'){
        const requestId=decodeURIComponent((customerAttachment??customerLegacyAttachment)[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        if(customerLegacyAttachment){
          const key=decodeURIComponent(customerLegacyAttachment[2]);
          const row=attachmentByKey(requestId,key);
          if(!row?.storageKey)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
          return binaryResponse(await media.load(row.storageKey),row.mimeType,row.storageKey);
        }
        const file=getCustomerTreatmentAttachment(db,{userId:identity.userId,requestId});
        if(!file)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        const bytes=await media.load(file.storageKey);
        return binaryResponse(bytes,file.mimeType,file.fileName);
      }
      if(customerApprove&&method==='POST'){
        const requestId=decodeURIComponent(customerApprove[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const result=approveTreatmentRequest(db,{userId:identity.userId,requestId,
          deliveryMethod:body.deliveryMethod,deliveryAddress:body.deliveryAddress,
          deliveryNotes:body.deliveryNotes,idempotencyKey:idempotencyFor(headers,body,method,'approve'),now:clock().toISOString()});
        // 201 Created: a real order row now exists. The flat `status`/`orderNumber`
        // fields serve the embedded client, the nested `order` serves the console.
        return response(201,{...result,order:result.orderId?{id:result.orderId,orderNumber:result.orderNumber}:null});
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
          afterId:normaliseCursor(query.after_id),
          limit:query.limit===undefined?200:Number(query.limit),markRead:true,now:clock().toISOString()})});
      }
      if(customerMessages&&method==='POST'){
        const requestId=decodeURIComponent(customerMessages[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const attachment=attachmentFromRequest(body)??(await saveInline(body.attachmentBase64));
        try{
          const result=sendTreatmentMessage(db,{requestId,actorUserId:identity.userId,viewer:'patient',
            body:body.body??null,attachment,now:clock().toISOString()});
          return response(201,result);
        }catch(error){
          await discardUnused(attachment);
          throw error;
        }
      }
      if(customerMessageAttachment&&method==='GET'){
        const requestId=decodeURIComponent(customerMessageAttachment[1]);
        const {identity}=authorize(method,headers,'customer.self.read');
        assertCustomerOwns(requestId,identity.userId);
        const file=getTreatmentMessageAttachment(db,{requestId,messageId:decodeURIComponent(customerMessageAttachment[2]),viewer:'patient'});
        if(!file)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        return binaryResponse(await media.load(file.storageKey),file.mimeType,file.storageKey);
      }

      /* ---------------- Staff: queue and review ---------------- */
      if(path==='/api/v1/treatment-requests'&&method==='GET'){
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        expireRoutedRequests(db,{now:clock().toISOString()});
        const {requests,summary}=listBranchTreatmentRequests(db,{actorUserId:identity.userId,branchId:branch?.id??null,
          filter:typeof query.filter==='string'?query.filter:statusFilter(query.status),
          requestType:typeof query.type==='string'&&query.type?query.type:null,
          search:typeof query.search==='string'?query.search:'',
          limit:query.limit===undefined?100:Number(query.limit),
          unreadOnly:query.unread==='true'||query.unread===true});
        // `unreadStaff`/`patientName` keep the standalone console bindings working.
        // `summary` carries branch-wide queue totals so KPI counters stay correct
        // regardless of the active filter or the 100-row page limit.
        return response(200,{requests:requests.map(row=>({...row,
          patientName:row.customerName,patientPhone:row.customerPhone,
          unreadStaff:row.unreadStaffMessages,unreadPatient:row.unreadPatientMessages,
          symptoms:row.symptomsDescription,
          attachmentStorageKey:row.attachment?.storageKey??null,
          attachmentMimeType:row.attachment?.mimeType??null})),branchId:branch?.id??null,summary});
      }
      if(staffAttachmentUpload&&method==='POST'){
        const {identity}=authorize(method,headers,'treatment_requests.review');
        if(!Buffer.isBuffer(body))throw new TypeError('A binary attachment body is required.');
        return response(201,{attachment:await media.save({mimeType:mimeBucket(headers['content-type']),bytes:body})});
      }
      if(path==='/api/v1/treatment-requests'&&method==='POST'&&body?.action){
        // Standalone console command envelope: POST /treatment-requests {requestId, action, ...}
        const {identity,branch}=authorize(method,headers,'treatment_requests.review');
        const requestId=String(body.requestId||'');
        assertStaffBranch(requestId,branch?.id??null);
        const now=clock().toISOString();
        const action=String(body.action);
        if(action==='start'||action==='review'){
          return response(200,startTreatmentReview(db,{actorUserId:identity.userId,branchId:branch.id,requestId,now}));
        }
        if(action==='needs_info'){
          return response(200,requestTreatmentClarification(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,message:body.notes??body.message??'',now}));
        }
        if(action==='reject'){
          rejectTreatmentRequest(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,reason:body.rejectionReason??body.reason,now});
          return response(200,{request:branchRequestView(db,{actorUserId:identity.userId,branchId:branch.id,requestId,now})});
        }
        if(action==='quote'){
          quoteTreatmentRequest(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,items:body.items,pharmacistNotes:body.notes??body.pharmacistNotes??null,
            usageInstructions:body.usageInstructions??null,
            prescriptionVerified:body.prescriptionVerified===true,now});
          return response(200,{request:branchRequestView(db,{actorUserId:identity.userId,branchId:branch.id,requestId,now})});
        }
        if(action==='remind'){
          return response(200,remindTreatmentPatient(db,{actorUserId:identity.userId,branchId:branch.id,requestId,now}));
        }
        throw new TypeError('إجراء مراجعة غير معروف.');
      }
      if(staffItem&&method==='GET'){
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        const requestId=decodeURIComponent(staffItem[1]);
        assertStaffBranch(requestId,branch?.id??null);
        const request=branchRequestView(db,{actorUserId:identity.userId,branchId:branch.id,requestId,
          markStaffRead:query.markRead!=='false'});
        return request?response(200,{request}):response(404,{error:'REQUEST_NOT_FOUND'});
      }
      if((staffAttachment||staffLegacyAttachment)&&method==='GET'){
        const requestId=decodeURIComponent((staffAttachment??staffLegacyAttachment)[1]);
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        const row=staffLegacyAttachment
          ?attachmentByKey(requestId,decodeURIComponent(staffLegacyAttachment[2]))
          :attachmentKeyFor(requestId);
        if(!row?.storageKey)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        return binaryResponse(await media.load(row.storageKey),row.mimeType,row.storageKey);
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
            usageInstructions:body.usageInstructions??null,
            prescriptionVerified:body.prescriptionVerified===true,now}));
        }
        if(action==='request-info'){
          return response(200,requestTreatmentClarification(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,message:body.message??body.notes??'',now}));
        }
        if(action==='verify-prescription'){
          return response(200,verifyTreatmentPrescription(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,note:body.note??null,now}));
        }
        if(action==='remind'){
          return response(200,remindTreatmentPatient(db,{actorUserId:identity.userId,branchId:branch.id,
            requestId,now}));
        }
        return response(200,rejectTreatmentRequest(db,{actorUserId:identity.userId,branchId:branch.id,
          requestId,reason:body.reason,now}));
      }

      /* ---------------- Staff conversation ---------------- */
      if(staffMessages&&method==='GET'){
        const requestId=decodeURIComponent(staffMessages[1]);
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        return response(200,{messages:listTreatmentMessages(db,{requestId,viewer:'staff',
          afterId:normaliseCursor(query.after_id),
          limit:query.limit===undefined?200:Number(query.limit),markRead:true,now:clock().toISOString()})});
      }
      if(staffMessages&&method==='POST'){
        const requestId=decodeURIComponent(staffMessages[1]);
        const {identity,branch}=authorize(method,headers,'treatment_requests.review');
        assertStaffBranch(requestId,branch?.id??null);
        const attachment=attachmentFromRequest(body)??(await saveInline(body.attachmentBase64));
        try{
          const result=sendTreatmentMessage(db,{requestId,actorUserId:identity.userId,viewer:'staff',
            body:body.body??null,attachment,now:clock().toISOString()});
          return response(201,result);
        }catch(error){
          await discardUnused(attachment);
          throw error;
        }
      }
      if(staffMessageAttachment&&method==='GET'){
        const requestId=decodeURIComponent(staffMessageAttachment[1]);
        const {identity,branch}=authorize(method,headers,'treatment_requests.read');
        assertStaffBranch(requestId,branch?.id??null);
        const file=getTreatmentMessageAttachment(db,{requestId,messageId:decodeURIComponent(staffMessageAttachment[2]),viewer:'staff'});
        if(!file)return response(404,{error:'ATTACHMENT_NOT_FOUND'});
        return binaryResponse(await media.load(file.storageKey),file.mimeType,file.storageKey);
      }
      return null;
    }catch(error){
      return mapError(error,onError);
    }
  };
}
