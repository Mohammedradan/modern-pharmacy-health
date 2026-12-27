import {createHash,randomUUID} from 'node:crypto';
import {appendAuditEvent} from '../services/audit.js';
import {assertPermission} from '../services/authorization.js';
import {getLinkedCustomerForUser} from '../customers/accounts.js';
import {convertToBase} from '../catalog/quantity.js';
import {resolveProductPrice} from '../catalog/service.js';
import {getEnabledStorefrontSettings} from '../storefront/service.js';
import {readStoreSettings} from '../services/settings.js';
import {createOrder,createStorefrontOrder,OrderConflictError} from '../orders/service.js';
import {TREATMENT_ATTACHMENT_MIME_TYPES} from './media.js';
import {partnerReturnBadgeLabel} from '../partner/badges.js';

export class TreatmentRequestError extends Error {
  constructor(code,message){super(message??code);this.name='TreatmentRequestError';this.code=code;}
}

export const REQUEST_TYPES=Object.freeze(['prescription_image','medicine_name','symptom_consultation']);
export const REQUEST_STATUSES=Object.freeze(['submitted','under_review','needs_info','quoted','approved','converted_to_order','rejected','cancelled']);
export const CLOSED_STATUSES=Object.freeze(['rejected','cancelled']);
const OPEN_STATUSES=Object.freeze(['submitted','under_review','needs_info','quoted']);
const AGE_GROUPS=Object.freeze(['child','teen','adult','elderly']);
const QUEUE_FILTERS=Object.freeze(['all','new','unread','awaiting_patient','needs_info','completed']);
const STATUS_ALIASES=Object.freeze({converted_to_order:'completed',under_review:'in_review'});
const MAX_SQLITE=9_223_372_036_854_775_807n;

function tx(db,work){db.exec('BEGIN IMMEDIATE');try{const value=work();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}}
function iso(value,name='now'){
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value){
    throw new TypeError(name+' must be a normalized ISO-8601 timestamp.');
  }
  return value;
}
function text(value,name,max,min=1){
  if(value===undefined||value===null)throw new TypeError(name+' is required.');
  if(typeof value!=='string')throw new TypeError(name+' must be a string.');
  const trimmed=value.trim();
  if(trimmed.length<min||trimmed.length>max)throw new TypeError(name+' must contain '+min+' to '+max+' characters.');
  return trimmed;
}
function optionalText(value,name,max){
  if(value===undefined||value===null)return null;
  if(typeof value!=='string')throw new TypeError(name+' must be a string.');
  const trimmed=value.trim();
  if(!trimmed)return null;
  if(trimmed.length>max)throw new TypeError(name+' must not exceed '+max+' characters.');
  return trimmed;
}
function idempotencyKey(value){
  if(typeof value!=='string'||value.length<8||value.length>128)throw new TypeError('A valid Idempotency-Key is required.');
  return value;
}
function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
function hash(value){return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');}
function safeDecode(value){
  try{return decodeURIComponent(value);}catch{return value;}
}

export function customerContext(db,userId){
  const linked=getLinkedCustomerForUser(db,{userId});
  if(!linked)return null;
  const link=db.prepare('SELECT linked_branch_id AS branchId FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL').get(userId);
  const registration=db.prepare("SELECT branch_id AS branchId FROM customer_registration_requests WHERE user_id=? AND status='approved'").get(userId);
  return {...linked,branchId:link?.branchId??registration?.branchId??null};
}

function assertPharmacist(db,userId,branchId){
  assertPermission(db,{userId,permissionCode:'treatment_requests.review',branchId});
  const role=db.prepare(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.is_active=1
    WHERE ur.user_id=? AND r.code='pharmacist' AND (ur.branch_id=? OR ur.branch_id IS NULL) LIMIT 1`).get(userId,branchId);
  if(!role)throw new TreatmentRequestError('PHARMACIST_ROLE_REQUIRED','اعتماد مطابقة الوصفة متاح للصيدلي المخوّل فقط.');
}

function audit(db,{actorUserId,branchId,id,action,before=null,after=null,reason=null,now}){
  appendAuditEvent(db,{actorUserId,branchId,action,entityType:'treatment_request',entityId:id,
    before,after,reason,requestId:randomUUID(),occurredAt:now});
}
function event(db,{requestId,actorUserId,eventType,note=null,now}){
  db.prepare('INSERT INTO treatment_request_events(id,request_id,actor_user_id,event_type,note,occurred_at) VALUES(?,?,?,?,?,?)')
    .run(randomUUID(),requestId,actorUserId,eventType,note,now);
}
const SYSTEM_SENDER='system';
function systemMessage(db,{requestId,branchId,body,now,readByPatient=false}){
  const actor=db.prepare("SELECT id FROM users WHERE id=?").get(SYSTEM_SENDER);
  const senderId=actor?.id??db.prepare("SELECT created_by AS id FROM treatment_requests WHERE id=?").get(requestId)?.id;
  if(!senderId)throw new TreatmentRequestError('REQUEST_NOT_FOUND');
  // A system update is addressed to the patient: the patient counts it until they
  // open the request, while staff never get their queue inflated by it.
  db.prepare(`INSERT INTO treatment_request_messages
    (id,request_id,sender_user_id,sender_role,body,patient_read_at,staff_read_at,created_at)
    VALUES(?,?,?,'system',?,?,?,?)`)
    .run(randomUUID(),requestId,senderId,body,readByPatient?now:null,now,now);
  db.prepare('UPDATE treatment_requests SET updated_at=? WHERE id=?').run(now,requestId);
}

function activeProductRow(db,{branchId,productId,productUnitId,at,requireStorefront=false}){
  const row=db.prepare(`SELECT p.id,p.sku,p.name,p.is_active,p.requires_prescription,
      pu.id AS product_unit_id,pu.can_sell,pu.valid_from,pu.valid_to,u.precision_policy,
      CAST(pu.to_base_numerator AS TEXT) AS conversion_numerator,
      CAST(pu.to_base_denominator AS TEXT) AS conversion_denominator
    FROM products p JOIN product_units pu ON pu.product_id=p.id JOIN units u ON u.id=pu.unit_id
    WHERE p.id=? AND pu.id=?`).get(productId,productUnitId);
  if(!row||row.is_active!==1||row.can_sell!==1||row.valid_from>at||(row.valid_to!==null&&row.valid_to<=at)){
    throw new TreatmentRequestError('PRODUCT_UNAVAILABLE','أحد الأصناف المختارة غير متاح للبيع حالياً.');
  }
  if(requireStorefront){
    const visible=db.prepare('SELECT 1 FROM branch_storefront_products WHERE branch_id=? AND product_id=? AND is_visible=1').get(branchId,productId);
    if(!visible)throw new TreatmentRequestError('PRODUCT_UNAVAILABLE','أحد الأصناف المختارة غير منشور في هذا الفرع.');
  }
  return row;
}

// The quote may use the full SQLite integer range. Only bounded metadata is numeric.
function requestRows(db,sql){
  const statement=db.prepare(sql);
  statement.setReadBigInts(true);
  function normalize(row){
    if(!row)return row;
    row.quote_version=Number(row.quote_version);
    if(row.attachment_size_bytes!==null)row.attachment_size_bytes=Number(row.attachment_size_bytes);
    return row;
  }
  return {get:(...args)=>normalize(statement.get(...args)),all:(...args)=>statement.all(...args).map(normalize)};
}
function shapeRow(row){
  return {
    id:row.id,branchId:row.branch_id,customerId:row.customer_id,requestType:row.request_type,
    status:row.status,medicineName:row.medicine_name,dosageQuantity:row.dosage_quantity,
    symptomsDescription:row.symptoms_description,symptomDuration:row.symptom_duration,
    ageGroup:row.age_group,allergies:row.allergies,chronicConditions:row.chronic_conditions,
    patientNote:row.patient_note,
    attachment:row.attachment_storage_key?{
      mimeType:row.attachment_mime_type,sizeBytes:row.attachment_size_bytes
    }:null,
    pharmacistNotes:row.pharmacist_notes,usageInstructions:row.usage_instructions,
    rejectionReason:row.rejection_reason,quoteVersion:row.quote_version,
    quotedTotalMinor:row.quoted_total_minor===null||row.quoted_total_minor===undefined?null:String(row.quoted_total_minor),
    currencyCode:row.currency_code,orderId:row.order_id,
    prescriptionVerifiedAt:row.prescription_verified_at,
    reviewedBy:row.reviewed_by,quotedAt:row.quoted_at,approvedAt:row.approved_at,
    convertedAt:row.converted_at,cancelledAt:row.cancelled_at,
    partnerShareConsent:row.partner_share_consent===1,
    partnerShareConsentAt:row.partner_share_consent_at,
    partnerReturnBadge:partnerReturnBadgeLabel(row.partner_return_badge),
    createdAt:row.created_at,updatedAt:row.updated_at,
    isClosed:CLOSED_STATUSES.includes(row.status),
    // The standalone console speaks a slightly older vocabulary; map it here so a
    // single status machine stays authoritative.
    displayStatus:STATUS_ALIASES[row.status]??row.status
  };
}

function quoteItems(db,{requestId,quoteVersion}){
  return db.prepare(`SELECT id,line_no AS lineNo,(SELECT minor_unit_scale FROM currencies WHERE code=currency_code) AS scale,product_id AS productId,product_unit_id AS productUnitId,
      CAST(quantity_numerator AS TEXT) AS quantityNumerator,CAST(quantity_denominator AS TEXT) AS quantityDenominator,
      CAST(unit_price_minor AS TEXT) AS unitPriceMinor,CAST(line_total_minor AS TEXT) AS lineTotalMinor,
      product_name_snapshot AS name,sku_snapshot AS sku,requires_prescription AS requiresPrescription,
      is_alternative AS isAlternative,dosage_note AS dosageNote
    FROM treatment_request_items WHERE request_id=? AND quote_version=? ORDER BY line_no`)
    .all(requestId,quoteVersion)
    .map(item=>({
      ...item,
      quantityNumerator:String(item.quantityNumerator),quantityDenominator:String(item.quantityDenominator),
      unitPriceMinor:String(item.unitPriceMinor),lineTotalMinor:String(item.lineTotalMinor),
      requiresPrescription:item.requiresPrescription===1,isAlternative:item.isAlternative===1,
      prescriptionVerified:item.requiresPrescription===1
    }));
}

function unreadCounts(db,requestId,viewer=null){
  // The patient counts every pharmacist reply and system update they have not opened.
  const patient=db.prepare(`SELECT COUNT(*) AS n FROM treatment_request_messages
    WHERE request_id=? AND sender_role<>'patient' AND patient_read_at IS NULL`).get(requestId).n;
  // Staff only count real patient messages: system updates are informational and
  // must not inflate the pharmacist review queue.
  const staff=db.prepare(`SELECT COUNT(*) AS n FROM treatment_request_messages
    WHERE request_id=? AND sender_role='patient' AND staff_read_at IS NULL`).get(requestId).n;
  // The branch list must not consume another viewer's unread badge: only the
  // embedded client marks messages read on an explicit detail open.
  if(viewer==='staff'){
    // Queue-facing badge: patient replies the pharmacist has not opened yet.
    return {patient:staff,staff};
  }
  return {patient,staff};
}

function lastMessageAt(db,requestId){
  return db.prepare('SELECT MAX(created_at) AS at FROM treatment_request_messages WHERE request_id=?').get(requestId).at??null;
}

function ownRequest(db,{customerId,requestId}){
  return requestRows(db,'SELECT * FROM treatment_requests WHERE id=? AND customer_id=?').get(requestId,customerId)??null;
}
function branchRequest(db,{branchId,requestId}){
  return requestRows(db,'SELECT * FROM treatment_requests WHERE id=? AND branch_id=?').get(requestId,branchId)??null;
}

function messageShape(row){
  return {id:row.id,requestId:row.request_id,senderRole:row.sender_role,senderUserId:row.sender_user_id,
    senderName:row.sender_role==='system'?null:(row.sender_name??null),body:row.body,
    attachment:row.attachment_storage_key?{mimeType:row.attachment_mime_type,sizeBytes:row.attachment_size_bytes}:null,
    attachmentStorageKey:row.attachment_storage_key,attachmentMimeType:row.attachment_mime_type,
    attachmentSizeBytes:row.attachment_size_bytes,
    patientReadAt:row.patient_read_at,staffReadAt:row.staff_read_at,createdAt:row.created_at};
}

/* ------------------------------------------------------------------------- */
/* Customer surface                                                          */
/* ------------------------------------------------------------------------- */

export function createTreatmentRequest(db,{
  userId,requestType,medicineName=null,dosageQuantity=null,symptomsDescription=null,
  symptomDuration=null,ageGroup=null,allergies=null,chronicConditions=null,patientNote=null,
  attachment=null,idempotencyKey:key,now=new Date().toISOString()
}){
  const at=iso(now);
  if(!REQUEST_TYPES.includes(requestType))throw new TypeError('نوع طلب العلاج غير معروف.');
  const customer=customerContext(db,userId);
  if(!customer)throw new TreatmentRequestError('CUSTOMER_PROFILE_NOT_FOUND','لا يوجد ملف عميل مرتبط بحسابك.');
  if(!customer.branchId)throw new TreatmentRequestError('CUSTOMER_BRANCH_UNAVAILABLE','لا يوجد فرع مرتبط بحسابك؛ راجع الصيدلية.');
  const storeSettings=readStoreSettings(db);
  if(storeSettings.maintenanceMode)throw new TreatmentRequestError('INTAKE_PAUSED','الصيدلية في وضع الصيانة حالياً؛ أعد المحاولة لاحقاً.');
  const normalized={
    requestType,
    medicineName:optionalText(medicineName,'medicineName',160),
    dosageQuantity:optionalText(dosageQuantity,'dosageQuantity',80),
    symptomsDescription:optionalText(symptomsDescription,'symptomsDescription',1200),
    symptomDuration:optionalText(symptomDuration,'symptomDuration',80),
    ageGroup:ageGroup===undefined||ageGroup===null||ageGroup===''?null:ageGroup,
    allergies:optionalText(allergies,'allergies',300),
    chronicConditions:optionalText(chronicConditions,'chronicConditions',300),
    patientNote:optionalText(patientNote,'patientNote',600)
  };
  if(normalized.ageGroup!==null&&!AGE_GROUPS.includes(normalized.ageGroup))throw new TypeError('الفئة العمرية غير صالحة.');
  if(requestType==='medicine_name'&&!normalized.medicineName)throw new TypeError('اكتب اسم الدواء المطلوب.');
  if(requestType==='symptom_consultation'&&(!normalized.symptomsDescription||normalized.symptomsDescription.length<5)){
    throw new TypeError('اشرح الأعراض بخمسة أحرف على الأقل لطلب الاستشارة.');
  }
  if(requestType==='prescription_image'&&!attachment)throw new TypeError('أرفق صورة الوصفة أو علبة الدواء أولاً.');
  if(attachment){
    if(typeof attachment!=='object'||typeof attachment.storageKey!=='string'||
       !TREATMENT_ATTACHMENT_MIME_TYPES.includes(attachment.mimeType)||
       !Number.isSafeInteger(attachment.sizeBytes)||attachment.sizeBytes<1||attachment.sizeBytes>5*1024*1024){
      throw new TypeError('بيانات المرفق المحمي غير صالحة.');
    }
  }
  const requestHash=hash({...normalized,attachment:attachment?{mimeType:attachment.mimeType,sizeBytes:attachment.sizeBytes}:null});
  const idem=idempotencyKey(key);
  return tx(db,()=>{
    const prior=db.prepare('SELECT request_hash,resource_id FROM treatment_request_command_keys WHERE actor_user_id=? AND operation=? AND idempotency_key=?')
      .get(userId,'treatment.create',idem);
    if(prior){
      if(prior.request_hash!==requestHash)throw new TreatmentRequestError('IDEMPOTENCY_CONFLICT','مفتاح الطلب مستخدم لطلب مختلف.');
      const row=ownRequest(db,{customerId:customer.id,requestId:prior.resource_id});
      if(!row)throw new TreatmentRequestError('REQUEST_UNAVAILABLE','الطلب السابق لم يعد متاحاً.');
      return {request:toCustomerRequest(db,row,{userId}),replayed:true};
    }
    const id=randomUUID();
    db.prepare(`INSERT INTO treatment_requests
      (id,branch_id,customer_id,request_type,status,medicine_name,dosage_quantity,symptoms_description,
       symptom_duration,age_group,allergies,chronic_conditions,patient_note,attachment_storage_key,
       attachment_mime_type,attachment_size_bytes,created_by,created_at,updated_at)
      VALUES(?,?,?,?,'submitted',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,customer.branchId,customer.id,requestType,normalized.medicineName,normalized.dosageQuantity,
        normalized.symptomsDescription,normalized.symptomDuration,normalized.ageGroup,normalized.allergies,
        normalized.chronicConditions,normalized.patientNote,attachment?.storageKey??null,
        attachment?.mimeType??null,attachment?.sizeBytes??null,userId,at,at);
    event(db,{requestId:id,actorUserId:userId,eventType:'submitted',now:at});
    db.prepare('INSERT INTO treatment_request_command_keys(id,actor_user_id,operation,idempotency_key,request_hash,resource_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(),userId,'treatment.create',idem,requestHash,id,at);
    const body=requestType==='prescription_image'
      ? 'تم استلام طلبك مع صورة الوصفة. سيراجعها الصيدلي ويوافيك بالتسعيرة أو يطلب توضيحاً عبر هذه المحادثة.'
      : requestType==='medicine_name'
        ? 'تم استلام طلبك للدواء المذكور. سيتحقق الصيدلي من توافره والبدائل المناسبة ويوافيك بالتسعيرة.'
        : 'تم استلام طلب الاستشارة. سيراجع الصيدلي الأعراض ويرد عليك في هذه المحادثة. الاستشارة لا تغني عن مراجعة الطبيب في الحالات الطارئة.';
    systemMessage(db,{requestId:id,branchId:customer.branchId,body,now:at,readByPatient:true});
    audit(db,{actorUserId:userId,branchId:customer.branchId,id,action:'treatment_request.submitted',
      after:{requestType,status:'submitted',hasAttachment:Boolean(attachment)},now:at});
    return {request:toCustomerRequest(db,requestRows(db,'SELECT * FROM treatment_requests WHERE id=?').get(id),{userId}),replayed:false};
  });
}

/**
 * Flat aliases (`attachmentStorageKey`, `attachmentMimeType`, `concentration`,
 * `requestedQuantity`, `symptoms`, `note`) keep the standalone console bindings
 * working next to the nested shape the embedded screens consume.
 */
function flatAliases(row){
  return {
    createdBy:row.created_by,
    concentration:row.dosage_quantity,requestedQuantity:row.dosage_quantity,
    symptoms:row.symptoms_description,note:row.patient_note,
    attachmentStorageKey:row.attachment_storage_key,
    attachmentMimeType:row.attachment_mime_type,
    attachmentSizeBytes:row.attachment_size_bytes
  };
}

function toCustomerRequest(db,row,{userId}){
  const items=quoteItems(db,{requestId:row.id,quoteVersion:row.quote_version});
  const unread=unreadCounts(db,row.id);
  const branch=db.prepare('SELECT name FROM branches WHERE id=?').get(row.branch_id);
  const last=lastMessageAt(db,row.id);
  return {
    ...shapeRow(row),...flatAliases(row),branchName:branch?.name??null,
    items,unreadCount:unread.patient,totalUnreadMessages:unread.patient,
    unreadPatient:unread.patient,unreadStaff:unread.staff,
    lastMessageAt:last,
    hasPrescriptionItems:items.some(item=>item.requiresPrescription),
    ownerUserId:row.created_by,viewerUserId:userId
  };
}

export function listCustomerTreatmentRequests(db,{userId,limit=50}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new RangeError('limit must be between 1 and 100.');
  const customer=customerContext(db,userId);
  if(!customer)return null;
  const rows=requestRows(db,'SELECT * FROM treatment_requests WHERE customer_id=? ORDER BY updated_at DESC,id DESC LIMIT ?')
    .all(customer.id,limit);
  return rows.map(row=>toCustomerRequest(db,row,{userId}));
}

export function getCustomerTreatmentRequest(db,{userId,requestId}){
  const customer=customerContext(db,userId);
  if(!customer)return null;
  const row=ownRequest(db,{customerId:customer.id,requestId});
  return row?toCustomerRequest(db,row,{userId}):null;
}

export function getCustomerTreatmentAttachment(db,{userId,requestId}){
  const customer=customerContext(db,userId);
  if(!customer)return null;
  const row=ownRequest(db,{customerId:customer.id,requestId});
  if(!row||!row.attachment_storage_key)return null;
  return {storageKey:row.attachment_storage_key,mimeType:row.attachment_mime_type,fileName:'treatment-request-'+row.id};
}

export function cancelCustomerTreatmentRequest(db,{userId,requestId,reason=null,now=new Date().toISOString()}){
  const at=iso(now);
  const customer=customerContext(db,userId);
  if(!customer)throw new TreatmentRequestError('CUSTOMER_PROFILE_NOT_FOUND');
  return tx(db,()=>{
    const row=ownRequest(db,{customerId:customer.id,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(row.status==='cancelled')return {request:toCustomerRequest(db,row,{userId}),changed:false};
    if(!OPEN_STATUSES.includes(row.status)){
      throw new TreatmentRequestError('INVALID_STATE','لا يمكن إلغاء الطلب بعد تحويله إلى طلب فعلي أو رفضه.');
    }
    db.prepare("UPDATE treatment_requests SET status='cancelled',cancelled_at=?,updated_at=? WHERE id=?").run(at,at,requestId);
    event(db,{requestId,actorUserId:userId,eventType:'cancelled',note:optionalText(reason,'reason',300),now:at});
    systemMessage(db,{requestId,branchId:row.branch_id,body:'أُلغي طلب العلاج بناءً على طلب المريض، وأُغلقت المحادثة للقراءة فقط.',now:at});
    audit(db,{actorUserId:userId,branchId:row.branch_id,id:requestId,action:'treatment_request.cancelled',
      before:{status:row.status},after:{status:'cancelled'},reason:optionalText(reason,'reason',300),now:at});
    return {request:toCustomerRequest(db,requestRows(db,'SELECT * FROM treatment_requests WHERE id=?').get(requestId),{userId}),changed:true};
  });
}

/* ------------------------------------------------------------------------- */
/* Pharmacist surface                                                        */
/* ------------------------------------------------------------------------- */

const QUEUE_WHERE=Object.freeze({
  all:null,
  new:"r.status='submitted'",
  unread:"EXISTS(SELECT 1 FROM treatment_request_messages m WHERE m.request_id=r.id AND m.sender_role='patient' AND m.staff_read_at IS NULL)",
  awaiting_patient:"r.status='quoted'",
  needs_info:"r.status='needs_info'",
  completed:"r.status='converted_to_order'"
});

export function listBranchTreatmentRequests(db,{actorUserId,branchId,filter='all',requestType=null,search='',limit=100,unreadOnly=false}){
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.read',branchId});
  if(!QUEUE_FILTERS.includes(filter))throw new TypeError('مرشح طابور المراجعة غير معروف.');
  // The standalone console toggles an explicit "unread only" switch on top of the filter.
  if(unreadOnly===true)filter='unread';
  if(requestType!==null&&!REQUEST_TYPES.includes(requestType))throw new TypeError('نوع طلب العلاج غير معروف.');
  if(typeof search!=='string'||search.length>120)throw new TypeError('نص البحث غير صالح.');
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new RangeError('limit must be between 1 and 100.');
  const term=search.trim().toLocaleLowerCase();
  const extra=QUEUE_WHERE[filter];
  const rows=requestRows(db,`SELECT r.*,c.display_name AS customerName,c.phone_display AS customerPhone
    FROM treatment_requests r JOIN customers c ON c.id=r.customer_id
    WHERE r.branch_id=? AND (? IS NULL OR r.request_type=?)
      AND (?='' OR instr(lower(c.display_name),?)>0 OR instr(lower(COALESCE(c.phone_display,'')),?)>0
        OR instr(lower(COALESCE(r.medicine_name,'')),?)>0)
      ${extra?'AND ('+extra+')':''}
    ORDER BY CASE WHEN r.status IN ('rejected','cancelled') THEN 1 ELSE 0 END,r.updated_at DESC,r.id DESC
    LIMIT ?`).all(branchId,requestType,requestType,term,term,term,term,limit);
  const allRows=db.prepare('SELECT status FROM treatment_requests WHERE branch_id=?').all(branchId);
  const summary={total:allRows.length,new:0,unread:0,awaitingPatient:0,needsInfo:0,completed:0};
  for(const row of allRows){
    if(row.status==='submitted')summary.new++;
    if(row.status==='quoted')summary.awaitingPatient++;
    if(row.status==='needs_info')summary.needsInfo++;
    if(row.status==='converted_to_order')summary.completed++;
  }
  summary.unread=db.prepare(`SELECT COUNT(*) AS n FROM treatment_requests r WHERE r.branch_id=?
    AND EXISTS(SELECT 1 FROM treatment_request_messages m WHERE m.request_id=r.id AND m.sender_role='patient' AND m.staff_read_at IS NULL)`).get(branchId).n;
  const mapped=rows.map(row=>{
    const unread=unreadCounts(db,row.id,'staff');
    const items=quoteItems(db,{requestId:row.id,quoteVersion:row.quote_version});
    return {...shapeRow(row),customerName:row.customerName,customerPhone:row.customerPhone,
      unreadStaffMessages:unread.staff,unreadPatientMessages:unread.patient,
      lastMessageAt:lastMessageAt(db,row.id),itemCount:items.length,
      hasPrescriptionItems:items.some(item=>item.requiresPrescription)};
  });
  // Branch-wide queue counters travel with every filtered page so the staff
  // workspace can render KPI totals that do not shrink with the active filter.
  return {requests:mapped,summary};
}

export function getBranchTreatmentRequest(db,{actorUserId,branchId,requestId,markStaffRead=false,now=new Date().toISOString()}){
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.read',branchId});
  const row=branchRequest(db,{branchId,requestId});
  if(!row)return null;
  if(markStaffRead){
    // Opening the request detail marks the whole stream as seen by staff.
    db.prepare('UPDATE treatment_request_messages SET staff_read_at=? WHERE request_id=? AND staff_read_at IS NULL')
      .run(now,requestId);
  }
  const customer=db.prepare('SELECT display_name AS name,phone_display AS phone,phone_normalized AS normalizedPhone FROM customers WHERE id=?').get(row.customer_id);
  const history=db.prepare(`SELECT e.event_type AS eventType,e.note,e.occurred_at AS occurredAt,u.display_name AS actorName
    FROM treatment_request_events e JOIN users u ON u.id=e.actor_user_id WHERE e.request_id=? ORDER BY e.occurred_at,e.rowid`).all(requestId);
  const linkedOrder=row.order_id?db.prepare('SELECT id,order_number AS orderNumber,status FROM orders WHERE id=? AND branch_id=?').get(row.order_id,branchId):null;
  const unread=unreadCounts(db,requestId);
  return {...shapeRow(row),customer,history,order:linkedOrder,
    items:quoteItems(db,{requestId,quoteVersion:row.quote_version}),
    unreadStaffMessages:unread.staff,unreadPatientMessages:unread.patient,
    lastMessageAt:lastMessageAt(db,requestId)};
}

function branchCurrencyCode(db,branchId){
  const row=db.prepare('SELECT default_currency_code AS code FROM branch_storefront_settings WHERE branch_id=?').get(branchId);
  if(row?.code)return row.code;
  const fallback=db.prepare('SELECT code FROM currencies ORDER BY (code=\'YER\') DESC,code LIMIT 1').get();
  return fallback?.code??'YER';
}

function buildQuote(db,{branchId,items,now}){
  if(!Array.isArray(items)||items.length<1||items.length>30)throw new TypeError('أضف بين صنف واحد و30 صنفاً إلى التسعيرة.');
  const settings=getEnabledStorefrontSettings(db,branchId);
  // Quoting is a pharmacy-counter action: it must work before the storefront is
  // published, so fall back to the branch's configured/default currency.
  const currencyCode=settings?.currencyCode??branchCurrencyCode(db,branchId);
  const seen=new Set();
  const built=items.map((line,index)=>{
    const productId=text(line?.productId,'productId',64);
    const productUnitId=text(line?.productUnitId,'productUnitId',64);
    if(seen.has(productId+':'+productUnitId))throw new TypeError('لا تكرر الصنف نفسه في التسعيرة؛ اجمع الكمية في سطر واحد.');
    seen.add(productId+':'+productUnitId);
    const numerator=text(String(line?.quantityNumerator??''),'quantityNumerator',20);
    const denominator=text(String(line?.quantityDenominator??'1'),'quantityDenominator',20);
    if(!/^\d+$/.test(numerator)||BigInt(numerator)<=0n)throw new TypeError('الكمية يجب أن تكون عدداً صحيحاً موجباً.');
    if(!/^\d+$/.test(denominator)||BigInt(denominator)<=0n)throw new TypeError('مقام الكمية غير صالح.');
    if(BigInt(numerator)>MAX_SQLITE||BigInt(denominator)>MAX_SQLITE)throw new RangeError('الكمية خارج النطاق المدعوم.');
    const product=activeProductRow(db,{branchId,productId,productUnitId,at:now});
    convertToBase({quantityNumerator:numerator,quantityDenominator:denominator,
      conversionNumerator:product.conversion_numerator,conversionDenominator:product.conversion_denominator,
      precisionPolicy:product.precision_policy});
    const price=resolveProductPrice(db,{branchId,productId,productUnitId,currencyCode,at:now});
    if(!price)throw new TreatmentRequestError('PRICE_UNAVAILABLE','أحد الأصناف لا يحمل سعراً سارياً في هذا الفرع.');
    const unitPrice=BigInt(price.amountMinor);
    const lineTotal=(unitPrice*BigInt(numerator)+BigInt(denominator)/2n)/BigInt(denominator);
    if(lineTotal>MAX_SQLITE)throw new RangeError('إجمالي السطر خارج النطاق المدعوم.');
    return {
      lineNo:index+1,productId,productUnitId,quantityNumerator:numerator,quantityDenominator:denominator,
      unitPriceMinor:unitPrice,lineTotalMinor:lineTotal,currencyCode,
      name:product.name,sku:product.sku,requiresPrescription:product.requires_prescription===1,
      isAlternative:line?.isAlternative===true,
      dosageNote:optionalText(line?.dosageNote,'dosageNote',300)
    };
  });
  const total=built.reduce((sum,line)=>sum+line.lineTotalMinor,0n);
  if(total>MAX_SQLITE)throw new RangeError('إجمالي التسعيرة خارج النطاق المدعوم.');
  return {lines:built,total,currencyCode};
}

export function startTreatmentReview(db,{actorUserId,branchId,requestId,now=new Date().toISOString()}){
  const at=iso(now);
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.review',branchId});
  return tx(db,()=>{
    const row=branchRequest(db,{branchId,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(row.status!=='submitted')throw new TreatmentRequestError('INVALID_STATE','لا يمكن استلام مراجعة إلا لطلب جديد.');
    db.prepare("UPDATE treatment_requests SET status='under_review',reviewed_by=?,updated_at=? WHERE id=?")
      .run(actorUserId,at,requestId);
    event(db,{requestId,actorUserId,eventType:'review_started',now:at});
    systemMessage(db,{requestId,branchId,body:'استلم الصيدلي طلبك وهو يراجعه الآن. يمكنك إضافة أي تفاصيل أو صور أوضح هنا.',now:at});
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.review_started',
      before:{status:row.status},after:{status:'under_review'},now:at});
    return {status:'under_review'};
  });
}

function replaceQuote(db,{requestId,branchId,quote,now}){
  const version=db.prepare('SELECT COALESCE(MAX(quote_version),0)+1 AS next FROM treatment_request_items WHERE request_id=?').get(requestId).next;
  const insert=db.prepare(`INSERT INTO treatment_request_items
    (id,request_id,quote_version,line_no,product_id,product_unit_id,quantity_numerator,quantity_denominator,
     unit_price_minor,line_total_minor,currency_code,product_name_snapshot,sku_snapshot,requires_prescription,
     is_alternative,dosage_note,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for(const line of quote.lines){
    insert.run(randomUUID(),requestId,version,line.lineNo,line.productId,line.productUnitId,
      BigInt(line.quantityNumerator),BigInt(line.quantityDenominator),BigInt(line.unitPriceMinor),
      BigInt(line.lineTotalMinor),line.currencyCode,line.name,line.sku,line.requiresPrescription?1:0,
      line.isAlternative?1:0,line.dosageNote,now);
  }
  return version;
}

export function quoteTreatmentRequest(db,{
  actorUserId,branchId,requestId,items,pharmacistNotes=null,usageInstructions=null,
  prescriptionVerified=false,now=new Date().toISOString()
}){
  const at=iso(now),notes=optionalText(pharmacistNotes,'pharmacistNotes',1500),usage=optionalText(usageInstructions,'usageInstructions',1500);
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.review',branchId});
  return tx(db,()=>{
    const row=branchRequest(db,{branchId,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(CLOSED_STATUSES.includes(row.status))throw new TreatmentRequestError('REQUEST_CLOSED','الطلب مغلق ولا يمكن تسعيره.');
    if(row.status==='converted_to_order')throw new TreatmentRequestError('REQUEST_CLOSED','الطلب محوّل بالفعل إلى طلب شراء.');
    const quote=buildQuote(db,{branchId,items,now:at});
    const requiresPrescription=quote.lines.some(line=>line.requiresPrescription);
    // Safety gate: prescription-required lines may only be quoted once an on-screen
    // pharmacist attestation (checkbox) or a stored verification exists. A branch
    // manager never satisfies the role check inside verifyTreatmentPrescription.
    if(requiresPrescription&&!row.prescription_verified_at){
      // A prescription-required line needs real prescription media on the request
      // (the intake image or a chat attachment), not only a checkbox.
      const hasMedia=Boolean(row.attachment_storage_key)||Boolean(db.prepare(
        'SELECT 1 FROM treatment_request_messages WHERE request_id=? AND attachment_storage_key IS NOT NULL LIMIT 1').get(requestId));
      if(!hasMedia)throw new TreatmentRequestError('PRESCRIPTION_VERIFICATION_REQUIRED',
        'لا يمكن تسعير صنف يتطلب وصفة قبل إرفاق صورة الوصفة الطبية.');
      if(prescriptionVerified!==true){
        throw new TreatmentRequestError('PRESCRIPTION_VERIFICATION_REQUIRED',
          'يتضمن العرض أصنافاً تتطلب وصفة طبية؛ سجّل تأشير مطابقة الوصفة قبل إرسال التسعيرة.');
      }
      // Inline attestation (same transaction): the exported helper opens its own
      // transaction and would nest inside this one.
      assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.review',branchId});
      const pharmacistRole=db.prepare(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.is_active=1
        WHERE ur.user_id=? AND r.code='pharmacist' AND (ur.branch_id=? OR ur.branch_id IS NULL) LIMIT 1`).get(actorUserId,branchId);
      if(!pharmacistRole)throw new TreatmentRequestError('PHARMACIST_ROLE_REQUIRED','تأشير مطابقة الوصفة متاح للصيدلي المخوّل فقط.');
      db.prepare('UPDATE treatment_requests SET prescription_verified_by=?,prescription_verified_at=?,updated_at=? WHERE id=?')
        .run(actorUserId,at,at,requestId);
      audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.prescription_verified',
        after:{prescriptionVerifiedAt:at,requestType:row.request_type},now:at});
    }
    const version=replaceQuote(db,{requestId,branchId,quote,now:at});
    db.prepare(`UPDATE treatment_requests SET status='quoted',quote_version=?,quoted_total_minor=?,currency_code=?,
        pharmacist_notes=?,usage_instructions=?,quoted_by=?,quoted_at=?,updated_at=?,
        reviewed_by=COALESCE(reviewed_by,?) WHERE id=?`)
      .run(version,quote.total,quote.currencyCode,notes,usage,actorUserId,at,at,actorUserId,requestId);
    event(db,{requestId,actorUserId,eventType:'quoted',note:usage,now:at});
    const summary=quote.lines.map(line=>line.name+(line.isAlternative?' (بديل)':'')).join('، ');
    systemMessage(db,{requestId,branchId,
      body:'أرسل الصيدلي تسعيرة العرض ('+quote.lines.length+' صنف): '+summary+
        '. يرجى مراجعتها ثم اعتمادها وتحويلها إلى طلب فعلي أو مناقشة البدائل عبر المحادثة.',now:at});
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.quoted',
      before:{status:row.status,quoteVersion:row.quote_version},
      after:{status:'quoted',quoteVersion:version,totalMinor:quote.total.toString(),
        lineCount:quote.lines.length,requiresPrescription},now:at});
    return {status:'quoted',quoteVersion:version,totalMinor:quote.total.toString(),currencyCode:quote.currencyCode,
      items:quote.lines.map(line=>({...line,unitPriceMinor:String(line.unitPriceMinor),lineTotalMinor:String(line.lineTotalMinor)}))};
  });
}

export function requestTreatmentClarification(db,{
  actorUserId,branchId,requestId,message=null,suggestedReply=null,now=new Date().toISOString()
}){
  const at=iso(now),body=optionalText(message,'message',2000)??optionalText(suggestedReply,'message',2000);
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.review',branchId});
  return tx(db,()=>{
    const row=branchRequest(db,{branchId,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(CLOSED_STATUSES.includes(row.status))throw new TreatmentRequestError('REQUEST_CLOSED','الطلب مغلق ولا يمكن طلب توضيح.');
    if(row.status==='converted_to_order')throw new TreatmentRequestError('REQUEST_CLOSED','الطلب محوّل بالفعل إلى طلب شراء.');
    db.prepare("UPDATE treatment_requests SET status='needs_info',reviewed_by=?,updated_at=? WHERE id=?").run(actorUserId,at,requestId);
    event(db,{requestId,actorUserId,eventType:'info_requested',note:body,now:at});
    if(body){
      db.prepare(`INSERT INTO treatment_request_messages
        (id,request_id,sender_user_id,sender_role,body,patient_read_at,staff_read_at,created_at)
        VALUES(?,?,?,'pharmacist',?,NULL,?,?)`).run(randomUUID(),requestId,actorUserId,body,at,at);
    }
    systemMessage(db,{requestId,branchId,body:'طلب الصيدلي معلومات إضافية لإكمال مراجعة طلبك. أضف التفاصيل أو صورة أوضح في المحادثة.',now:at});
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.info_requested',
      before:{status:row.status},after:{status:'needs_info'},now:at});
    return {status:'needs_info'};
  });
}

export const TREATMENT_REMINDER_PREFIX='تذكير بموافقة المريض:';
const REMINDER_THROTTLE_MS=60*60*1000;

/**
 * Send the patient a reminder while a quote is waiting for their approval
 * (step 4 of the review workflow). The request status does not change; a
 * system message lands in the existing conversation and the action is
 * audited. A second reminder inside one hour is refused so a reviewer cannot
 * spam the patient from the review screen.
 */
export function remindTreatmentPatient(db,{actorUserId,branchId,requestId,now=new Date().toISOString()}){
  const at=iso(now);
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.review',branchId});
  return tx(db,()=>{
    const row=branchRequest(db,{branchId,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(row.status!=='quoted'){
      throw new TreatmentRequestError('INVALID_STATE','يمكن إرسال التذكير فقط عندما تكون التسعيرة بانتظار موافقة المريض.');
    }
    const last=db.prepare(`SELECT MAX(created_at) AS at FROM treatment_request_messages
      WHERE request_id=? AND sender_role='system' AND body LIKE ?`).get(requestId,TREATMENT_REMINDER_PREFIX+'%');
    if(last?.at&&Date.parse(at)-Date.parse(last.at)<REMINDER_THROTTLE_MS){
      throw new TreatmentRequestError('REMINDER_THROTTLED','تم إرسال تذكير للمريض خلال الساعة الأخيرة؛ انتظر قبل إرسال تذكير آخر.');
    }
    systemMessage(db,{requestId,branchId,body:TREATMENT_REMINDER_PREFIX+' بانتظار اعتمادك للتسعيرة التي أرسلها الصيدلي. راجع التفاصيل واعتمد الطلب أو راسل الصيدلية عبر هذه المحادثة إن احتجت تعديلًا.',now:at});
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.patient_reminded',
      before:{status:row.status},after:{status:'quoted',remindedAt:at},now:at});
    return {status:'quoted',remindedAt:at};
  });
}

export function verifyTreatmentPrescription(db,{actorUserId,branchId,requestId,note=null,now=new Date().toISOString()}){
  const at=iso(now);
  assertPharmacist(db,actorUserId,branchId);
  return tx(db,()=>{
    const row=branchRequest(db,{branchId,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(CLOSED_STATUSES.includes(row.status))throw new TreatmentRequestError('REQUEST_CLOSED','الطلب مغلق.');
    if(row.prescription_verified_at)return {prescriptionVerifiedAt:row.prescription_verified_at,changed:false};
    const requiresImage=row.request_type==='prescription_image';
    if(requiresImage&&!row.attachment_storage_key){
      throw new TreatmentRequestError('PRESCRIPTION_IMAGE_REQUIRED','لا توجد صورة وصفة مرفقة لتأشير مطابقتها.');
    }
    db.prepare('UPDATE treatment_requests SET prescription_verified_by=?,prescription_verified_at=?,updated_at=? WHERE id=?')
      .run(actorUserId,at,at,requestId);
    event(db,{requestId,actorUserId,eventType:'prescription_verified',note:optionalText(note,'note',500),now:at});
    systemMessage(db,{requestId,branchId,body:'أشّر الصيدلي بمطابقة الوصفة الطبية مع الأصناف المطلوبة. لا يغني ذلك عن مراجعة الطبيب.',now:at});
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.prescription_verified',
      after:{prescriptionVerifiedAt:at,requestType:row.request_type},now:at});
    return {prescriptionVerifiedAt:at,changed:true};
  });
}

export function rejectTreatmentRequest(db,{actorUserId,branchId,requestId,reason,now=new Date().toISOString()}){
  const at=iso(now),why=text(reason,'reason',1000,8);
  assertPermission(db,{userId:actorUserId,permissionCode:'treatment_requests.review',branchId});
  return tx(db,()=>{
    const row=branchRequest(db,{branchId,requestId});
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(CLOSED_STATUSES.includes(row.status))throw new TreatmentRequestError('REQUEST_CLOSED','الطلب مغلق بالفعل.');
    if(row.status==='converted_to_order')throw new TreatmentRequestError('REQUEST_CLOSED','الطلب محوّل بالفعل إلى طلب شراء.');
    db.prepare("UPDATE treatment_requests SET status='rejected',rejection_reason=?,reviewed_by=?,updated_at=? WHERE id=?")
      .run(why,actorUserId,at,requestId);
    event(db,{requestId,actorUserId,eventType:'rejected',note:why,now:at});
    systemMessage(db,{requestId,branchId,body:'اعتذر الصيدلي عن تنفيذ هذا الطلب. السبب: '+why,now:at});
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.rejected',
      before:{status:row.status},after:{status:'rejected'},reason:why,now:at});
    // Legacy action name kept for dashboards that filter on the shorter verb.
    audit(db,{actorUserId,branchId,id:requestId,action:'treatment_request.reject',
      before:{status:row.status},after:{status:'rejected'},reason:why,now:at});
    return {status:'rejected'};
  });
}

/* ------------------------------------------------------------------------- */
/* Approval and conversion into a real order                                 */
/* ------------------------------------------------------------------------- */

export function approveTreatmentRequest(db,{
  userId,requestId,deliveryMethod,deliveryAddress=null,deliveryNotes=null,idempotencyKey:key,now=new Date().toISOString()
}){
  const at=iso(now);
  const customer=customerContext(db,userId);
  if(!customer)throw new TreatmentRequestError('CUSTOMER_PROFILE_NOT_FOUND');
  const method=deliveryMethod;
  if(!['pickup','delivery'].includes(method))throw new TypeError('اختر طريقة الاستلام أو التوصيل.');
  const address=optionalText(deliveryAddress,'deliveryAddress',1000);
  const notes=optionalText(deliveryNotes,'deliveryNotes',500);
  if(method==='delivery'&&(!address||address.length<5))throw new TypeError('أدخل عنوان توصيل واضحاً لإتمام الطلب.');
  const idem=idempotencyKey(key);
  const requestHash=hash({requestId,method,address,notes});
  const orderNumberFor=orderId=>orderId?(db.prepare('SELECT order_number AS orderNumber FROM orders WHERE id=?').get(orderId)?.orderNumber??null):null;
  const row=ownRequest(db,{customerId:customer.id,requestId});
  if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
  const existingKey=db.prepare('SELECT request_hash,resource_id FROM treatment_request_command_keys WHERE actor_user_id=? AND operation=? AND idempotency_key=?')
    .get(userId,'treatment.approve',idem);
  if(existingKey){
    if(existingKey.request_hash!==requestHash)throw new TreatmentRequestError('IDEMPOTENCY_CONFLICT','مفتاح الاعتماد مستخدم لطلب مختلف.');
    return {orderId:row.order_id,orderNumber:orderNumberFor(row.order_id),status:row.status,replayed:true};
  }
  if(row.status==='converted_to_order')return {orderId:row.order_id,orderNumber:orderNumberFor(row.order_id),status:'converted_to_order',replayed:true};
  if(CLOSED_STATUSES.includes(row.status))throw new TreatmentRequestError('REQUEST_CLOSED','لا يمكن اعتماد طلب مغلق.');
  if(!['quoted','approved'].includes(row.status))throw new TreatmentRequestError('QUOTE_NOT_READY','لا توجد تسعيرة جاهزة للاعتماد بعد.');
  const contact=db.prepare('SELECT display_name AS name,phone_display AS phone FROM customers WHERE id=?').get(row.customer_id);
  const items=quoteItems(db,{requestId,quoteVersion:row.quote_version});
  if(!items.length)throw new TreatmentRequestError('QUOTE_NOT_READY','لا توجد أصناف في التسعيرة الحالية.');
  if(items.some(item=>item.requiresPrescription)&&!row.prescription_verified_at){
    throw new TreatmentRequestError('PRESCRIPTION_VERIFICATION_REQUIRED',
      'تشمل التسعيرة صنفاً يتطلب وصفة طبية ولم يؤشر الصيدلي على مطابقة الوصفة بعد.');
  }
  let inTransaction=false;
  db.exec('BEGIN IMMEDIATE');inTransaction=true;
  try{
    const prior=db.prepare('SELECT request_hash,resource_id FROM treatment_request_command_keys WHERE actor_user_id=? AND operation=? AND idempotency_key=?')
      .get(userId,'treatment.approve',idem);
    if(prior){
      if(prior.request_hash!==requestHash)throw new TreatmentRequestError('IDEMPOTENCY_CONFLICT','مفتاح الاعتماد مستخدم لطلب مختلف.');
      const current=ownRequest(db,{customerId:customer.id,requestId});
      db.exec('COMMIT');inTransaction=false;
      if(!current)throw new TreatmentRequestError('REQUEST_NOT_FOUND');
      return {orderId:current.order_id,orderNumber:orderNumberFor(current.order_id),status:current.status,replayed:true};
    }
    db.prepare("UPDATE treatment_requests SET status='approved',approved_at=?,updated_at=? WHERE id=? AND status=?").run(at,at,requestId,row.status);
    db.prepare('INSERT INTO treatment_request_command_keys(id,actor_user_id,operation,idempotency_key,request_hash,resource_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(),userId,'treatment.approve',idem,requestHash,requestId,at);
    db.exec('COMMIT');inTransaction=false;
  }catch(error){if(inTransaction){try{db.exec('ROLLBACK');}catch{}}throw error;}

  const lines=items.map(item=>({productId:item.productId,productUnitId:item.productUnitId,
    quantityNumerator:item.quantityNumerator,quantityDenominator:item.quantityDenominator}));
  let order;
  try{
    // A published storefront keeps the customer self-service path (customer link,
    // pickup/delivery switches, published store settings). A pharmacy that is still
    // counter-only converts the approved quote through the same audited order
    // service instead of dead-ending the patient.
    const storefront=getEnabledStorefrontSettings(db,row.branch_id);
    if(storefront){
      order=createStorefrontOrder(db,{actorUserId:userId,branchId:row.branch_id,deliveryMethod:method,
        deliveryAddress:address,deliveryNotes:notes,lines,
        idempotencyKey:'treatment-order-'+requestId+'-'+idem,now:at});
    }else{
      // Counter-only pharmacy: the reviewing pharmacist converts the approved quote
      // into a phone order for the linked customer (patients never get order-create
      // rights of their own).
      const actingPharmacist=row.reviewed_by??row.quoted_by;
      if(!actingPharmacist)throw new TreatmentRequestError('QUOTE_NOT_READY','اعتمد الصيدلي التسعيرة أولاً ثم أعد المحاولة.');
      order=createOrder(db,{actorUserId:actingPharmacist,branchId:row.branch_id,channel:'phone',
        customerId:row.customer_id,deliveryMethod:method,currencyCode:items[0]?.currencyCode??'YER',
        contactName:contact?.name??'عميل الصيدلية',contactPhone:contact?.phone,deliveryAddress:address,
        deliveryNotes:notes,lines,idempotencyKey:'treatment-order-'+requestId+'-'+idem,now:at});
    }
  }catch(error){
    // Roll the provisional approval back inside its own transaction, then report a
    // domain error so the patient can resolve stock/price issues and retry.
    tx(db,()=>{
      db.prepare('UPDATE treatment_requests SET status=?,approved_at=NULL,updated_at=? WHERE id=?').run(row.status,at,requestId);
      db.prepare('DELETE FROM treatment_request_command_keys WHERE actor_user_id=? AND operation=? AND idempotency_key=?')
        .run(userId,'treatment.approve',idem);
    });
    if(error instanceof OrderConflictError){
      throw new TreatmentRequestError('ORDER_CONVERSION_FAILED',error.message);
    }
    throw error;
  }
  return tx(db,()=>{
    db.prepare("UPDATE treatment_requests SET status='converted_to_order',order_id=?,converted_at=?,updated_at=? WHERE id=?")
      .run(order.id,at,at,requestId);
    event(db,{requestId,actorUserId:userId,eventType:'converted_to_order',note:order.orderNumber,now:at});
    systemMessage(db,{requestId,branchId:row.branch_id,
      body:'تم اعتماد التسعيرة وتحويل طلب العلاج إلى طلب شراء رقم '+order.orderNumber+
        '. تبقى المحادثة محفوظة كمرجع طبي داخل الطلب.',now:at});
    audit(db,{actorUserId:userId,branchId:row.branch_id,id:requestId,action:'treatment_request.converted_to_order',
      before:{status:'approved'},after:{status:'converted_to_order',orderId:order.id,orderNumber:order.orderNumber},now:at});
    return {orderId:order.id,orderNumber:order.orderNumber,status:'converted_to_order',replayed:false};
  });
}

/* ------------------------------------------------------------------------- */
/* Embedded conversation                                                     */
/* ------------------------------------------------------------------------- */

export function messageAccess(db,{userId,requestId,customerId=null,branchId=null}){
  if(customerId){
    const row=ownRequest(db,{customerId,requestId});
    if(!row)return null;
    return {viewer:'patient',row};
  }
  if(!branchId)return null;
  const row=branchRequest(db,{branchId,requestId});
  if(!row)return null;
  try{assertPermission(db,{userId,permissionCode:'treatment_requests.read',branchId});}
  catch{return null;}
  return {viewer:'staff',row};
}

export function markMessagesRead(db,{requestId,reader,now}){
  if(!['patient','staff'].includes(reader))throw new TypeError('reader must be patient or staff.');
  if(reader==='patient'){
    db.prepare("UPDATE treatment_request_messages SET patient_read_at=? WHERE request_id=? AND sender_role<>'patient' AND patient_read_at IS NULL")
      .run(now,requestId);
  }else{
    db.prepare("UPDATE treatment_request_messages SET staff_read_at=? WHERE request_id=? AND sender_role='patient' AND staff_read_at IS NULL")
      .run(now,requestId);
  }
}

export function listTreatmentMessages(db,{requestId,viewer,afterId=null,limit=200,markRead=true,now=new Date().toISOString()}){
  const at=iso(now);
  if(!['patient','staff'].includes(viewer))throw new TypeError('viewer must be patient or staff.');
  if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw new RangeError('limit must be between 1 and 200.');
  let afterRow=null;
  if(afterId!==null&&afterId!==undefined&&afterId!==''){
    afterRow=db.prepare('SELECT rowid,created_at FROM treatment_request_messages WHERE id=? AND request_id=?').get(String(afterId),requestId);
    if(!afterRow)throw new TreatmentRequestError('INVALID_CURSOR','مؤشر التحديث غير صالح لهذا الطلب.');
  }
  const rows=afterRow
    ?db.prepare(`SELECT m.*,u.display_name AS sender_name FROM treatment_request_messages m
        JOIN users u ON u.id=m.sender_user_id WHERE m.request_id=? AND (m.created_at>? OR (m.created_at=? AND m.rowid>?))
        ORDER BY m.created_at,m.rowid LIMIT ?`).all(requestId,afterRow.created_at,afterRow.created_at,afterRow.rowid,limit)
    :db.prepare(`SELECT m.*,u.display_name AS sender_name FROM treatment_request_messages m
        JOIN users u ON u.id=m.sender_user_id WHERE m.request_id=?
        ORDER BY m.created_at,m.rowid LIMIT ?`).all(requestId,limit);
  if(markRead&&viewer==='patient'){
    db.prepare("UPDATE treatment_request_messages SET patient_read_at=? WHERE request_id=? AND sender_role<>'patient' AND patient_read_at IS NULL").run(at,requestId);
  }else if(markRead&&viewer==='staff'){
    db.prepare("UPDATE treatment_request_messages SET staff_read_at=? WHERE request_id=? AND sender_role='patient' AND staff_read_at IS NULL").run(at,requestId);
  }
  return rows.map(messageShape);
}

export function sendTreatmentMessage(db,{
  requestId,actorUserId,viewer,body=null,attachment=null,systemMessage=null,now=new Date().toISOString()
}){
  const at=iso(now);
  if(!['patient','staff'].includes(viewer))throw new TypeError('viewer must be patient or staff.');
  const cleanBody=optionalText(body,'body',2000);
  if(!cleanBody&&!attachment)throw new TypeError('اكتب رسالة أو أرفق صورة قبل الإرسال.');
  if(cleanBody===null&&!attachment)throw new TypeError('الرسالة فارغة.');
  if(attachment){
    if(typeof attachment.storageKey!=='string'||!TREATMENT_ATTACHMENT_MIME_TYPES.includes(attachment.mimeType)||
       !Number.isSafeInteger(attachment.sizeBytes)||attachment.sizeBytes<1||attachment.sizeBytes>5*1024*1024){
      throw new TypeError('بيانات المرفق غير صالحة.');
    }
  }
  return tx(db,()=>{
    const row=requestRows(db,'SELECT * FROM treatment_requests WHERE id=?').get(requestId);
    if(!row)throw new TreatmentRequestError('REQUEST_NOT_FOUND','طلب العلاج غير موجود.');
    if(CLOSED_STATUSES.includes(row.status)){
      throw new TreatmentRequestError('CONVERSATION_CLOSED','المحادثة مغلقة للقراءة فقط بعد انتهاء الطلب.');
    }
    if(row.status==='converted_to_order'&&viewer==='patient'){
      // The medical record stays readable, but the patient cannot reopen a completed
      // treatment request; the pharmacist may still append clinical notes.
      throw new TreatmentRequestError('CONVERSATION_CLOSED','تم تحويل الطلب إلى طلب شراء؛ المحادثة للقراءة فقط.');
    }
    const senderRole=viewer==='patient'?'patient':'pharmacist';
    const id=randomUUID();
    db.prepare(`INSERT INTO treatment_request_messages
      (id,request_id,sender_user_id,sender_role,body,attachment_storage_key,attachment_mime_type,
       attachment_size_bytes,patient_read_at,staff_read_at,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,requestId,actorUserId,senderRole,cleanBody??'',attachment?.storageKey??null,
        attachment?.mimeType??null,attachment?.sizeBytes??null,
        viewer==='patient'?at:null,viewer==='staff'?at:null,at);
    if(typeof systemMessage==='string'&&systemMessage.trim()){
      // One client posts the pharmacist reply together with the state update it
      // implies; both land in the same transaction so the transcript is coherent.
      db.prepare(`INSERT INTO treatment_request_messages
        (id,request_id,sender_user_id,sender_role,body,patient_read_at,staff_read_at,created_at)
        VALUES(?,?,?,'system',?,?,?,?)`)
        .run(randomUUID(),requestId,row.created_by,text(systemMessage,'systemMessage',300),null,
          viewer==='staff'?at:null,at);
    }
    if(viewer==='staff'&&row.status==='submitted'){
      // Answering a request starts the review silently: the reply itself is the
      // patient-visible update, so no extra system line is added here.
      db.prepare("UPDATE treatment_requests SET status='under_review',reviewed_by=?,updated_at=? WHERE id=?").run(actorUserId,at,requestId);
      event(db,{requestId,actorUserId,eventType:'review_started',now:at});
    }else if(viewer==='patient'&&row.status==='needs_info'){
      db.prepare("UPDATE treatment_requests SET status='under_review',updated_at=? WHERE id=?").run(at,requestId);
    }else{
      db.prepare('UPDATE treatment_requests SET updated_at=? WHERE id=?').run(at,requestId);
    }
    const sentAction=viewer==='patient'?'treatment_request.message.patient_sent':'treatment_request.message.pharmacist_sent';
    audit(db,{actorUserId,branchId:row.branch_id,id:requestId,action:sentAction,
      after:{senderRole,hasAttachment:Boolean(attachment)},now:at});
    // The standalone console audits chat with the shorter `message_sent` name; both
    // entries are written so either dashboard/label set stays accurate.
    audit(db,{actorUserId,branchId:row.branch_id,id:requestId,action:'treatment_request.message_sent',
      after:{senderRole,hasAttachment:Boolean(attachment)},now:at});
    const message=db.prepare(`SELECT m.*,u.display_name AS sender_name FROM treatment_request_messages m
      JOIN users u ON u.id=m.sender_user_id WHERE m.id=?`).get(id);
    return {message:messageShape(message),status:db.prepare('SELECT status FROM treatment_requests WHERE id=?').get(requestId).status};
  });
}

export function getTreatmentMessageAttachment(db,{requestId,messageId,viewer}){
  if(!['patient','staff'].includes(viewer))throw new TypeError('viewer must be patient or staff.');
  const row=db.prepare(`SELECT attachment_storage_key,mime_type FROM (
      SELECT attachment_storage_key,attachment_mime_type AS mime_type
      FROM treatment_request_messages WHERE id=? AND request_id=?)`).get(String(messageId),requestId);
  return row?.attachment_storage_key?{storageKey:row.attachment_storage_key,mimeType:row.mime_type}:null;
}
