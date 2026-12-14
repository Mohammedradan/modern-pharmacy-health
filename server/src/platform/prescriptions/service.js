import {createHash,randomUUID} from 'node:crypto';
import {appendAuditEvent} from '../services/audit.js';
import {assertPermission} from '../services/authorization.js';
import {getLinkedCustomerForUser} from '../customers/accounts.js';

export class PrescriptionConflictError extends Error {}
function tx(db,work){db.exec('BEGIN IMMEDIATE');try{const value=work();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}}
function clean(value,name,max,min=1){
 if(typeof value!=='string'||value.trim().length<min||value.trim().length>max)throw new TypeError(name+' must contain '+min+' to '+max+' characters.');
 return value.trim();
}
function key(value){
 if(typeof value!=='string'||value.length<8||value.length>128)throw new TypeError('A valid Idempotency-Key is required.');
 return value;
}
function customer(db,userId){
 const linked=getLinkedCustomerForUser(db,{userId});
 if(!linked)return null;
 const link=db.prepare('SELECT linked_branch_id AS branchId FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL').get(userId);
 return {...linked,branchId:link?.branchId??null};
}
function shape(row){
 return {id:row.id,branchId:row.branch_id,orderId:row.order_id,status:row.status,
  mimeType:row.mime_type,sizeBytes:row.size_bytes,submittedAt:row.submitted_at,
  reviewedAt:row.reviewed_at,reviewedBy:row.reviewed_by};
}
function audit(db,{actorUserId,branchId,id,action,before=null,after=null,now,reason=null}){
 appendAuditEvent(db,{actorUserId,branchId,action,entityType:'prescription',entityId:id,before,after,
  reason,requestId:randomUUID(),occurredAt:now});
}
function event(db,{prescriptionId,actorUserId,eventType,note,now}){
 db.prepare('INSERT INTO prescription_events(id,prescription_id,actor_user_id,event_type,note,occurred_at) VALUES(?,?,?,?,?,?)')
  .run(randomUUID(),prescriptionId,actorUserId,eventType,note,now);
}
export function createPrescriptionRecord(db,{userId,orderId=null,storageKey,mimeType,sizeBytes,contentHash,idempotencyKey,now}){
 const linked=customer(db,userId);
 if(!linked)throw new PrescriptionConflictError('CUSTOMER_PROFILE_NOT_FOUND');
 if(!['image/jpeg','image/png'].includes(mimeType))throw new TypeError('Only JPEG and PNG prescription images are accepted.');
 if(!Number.isSafeInteger(sizeBytes)||sizeBytes<1||sizeBytes>5*1024*1024)throw new RangeError('Prescription image must not exceed 5 MiB.');
 if(typeof contentHash!=='string'||!/^[a-f0-9]{64}$/.test(contentHash))throw new TypeError('Image digest is invalid.');
 const idem=key(idempotencyKey),requestHash=createHash('sha256').update(JSON.stringify({orderId,mimeType,sizeBytes,contentHash})).digest('hex');
 return tx(db,()=>{
  const prior=db.prepare('SELECT request_hash,resource_id FROM prescription_command_keys WHERE actor_user_id=? AND operation=? AND idempotency_key=?')
   .get(userId,'prescription.upload',idem);
  if(prior){
   if(prior.request_hash!==requestHash)throw new PrescriptionConflictError('IDEMPOTENCY_CONFLICT');
   const row=db.prepare('SELECT * FROM prescriptions WHERE id=? AND customer_id=?').get(prior.resource_id,linked.id);
   if(!row)throw new PrescriptionConflictError('PRESCRIPTION_UNAVAILABLE');
   return {prescription:shape(row),replayed:true};
  }
  let branchId=linked.branchId;
  if(orderId!==null){
   if(typeof orderId!=='string'||!orderId.trim())throw new TypeError('orderId must be a valid identifier.');
   const order=db.prepare('SELECT id,branch_id FROM orders WHERE id=? AND customer_id=?').get(orderId,linked.id);
   if(!order)throw new PrescriptionConflictError('ORDER_NOT_FOUND');
   branchId=order.branch_id;
  }
  if(!branchId)throw new PrescriptionConflictError('CUSTOMER_BRANCH_UNAVAILABLE');
  const id=randomUUID();
  db.prepare(`INSERT INTO prescriptions(id,branch_id,customer_id,order_id,storage_key,mime_type,size_bytes,status,submitted_by,submitted_at)
   VALUES(?,?,?,?,?,?,?,'pending_review',?,?)`).run(id,branchId,linked.id,orderId,storageKey,mimeType,sizeBytes,userId,now);
  event(db,{prescriptionId:id,actorUserId:userId,eventType:'submitted',note:null,now});
  db.prepare('INSERT INTO prescription_command_keys(id,actor_user_id,operation,idempotency_key,request_hash,resource_id,created_at) VALUES(?,?,?,?,?,?,?)')
   .run(randomUUID(),userId,'prescription.upload',idem,requestHash,id,now);
  audit(db,{actorUserId:userId,branchId,id,action:'prescription.submitted',after:{mimeType,sizeBytes,orderId},now});
  return {prescription:shape(db.prepare('SELECT * FROM prescriptions WHERE id=?').get(id)),replayed:false};
 });
}
export function listCustomerPrescriptions(db,{userId,limit=50}){
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new RangeError('limit must be between 1 and 100.');
 const linked=customer(db,userId);if(!linked)return null;
 return db.prepare('SELECT * FROM prescriptions WHERE customer_id=? ORDER BY submitted_at DESC,id DESC LIMIT ?')
  .all(linked.id,limit).map(shape);
}
export function getCustomerPrescription(db,{userId,prescriptionId}){
 const linked=customer(db,userId);if(!linked)return null;
 const row=db.prepare('SELECT * FROM prescriptions WHERE id=? AND customer_id=?').get(prescriptionId,linked.id);
 return row?shape(row):null;
}
export function listBranchPrescriptions(db,{actorUserId,branchId,status=null,limit=100}){
 assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.read',branchId});
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new RangeError('limit must be between 1 and 100.');
 if(status!==null&&!['pending_review','in_review','approved','rejected'].includes(status))throw new TypeError('Invalid prescription status.');
 return db.prepare(`SELECT p.*,c.display_name AS customerName,c.phone_display AS customerPhone
  FROM prescriptions p JOIN customers c ON c.id=p.customer_id
  WHERE p.branch_id=? AND (? IS NULL OR p.status=?)
  ORDER BY CASE WHEN p.status IN ('approved','rejected') THEN 1 ELSE 0 END,p.submitted_at,p.id LIMIT ?`)
  .all(branchId,status,status,limit).map(row=>({...shape(row),customerName:row.customerName,customerPhone:row.customerPhone}));
}
export function getBranchPrescription(db,{actorUserId,branchId,prescriptionId}){
 assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.read',branchId});
 const row=db.prepare('SELECT * FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId);
 if(!row)return null;
 const history=db.prepare(`SELECT e.event_type AS eventType,e.note,e.occurred_at AS occurredAt,u.display_name AS actorName
  FROM prescription_events e JOIN users u ON u.id=e.actor_user_id WHERE e.prescription_id=? ORDER BY e.occurred_at,e.rowid`)
  .all(prescriptionId);
 const customerInfo=db.prepare('SELECT display_name AS name,phone_display AS phone FROM customers WHERE id=?').get(row.customer_id);
 let order=null;
 if(row.order_id){
  const orderRow=db.prepare('SELECT id,order_number AS orderNumber,status,delivery_method AS deliveryMethod FROM orders WHERE id=? AND branch_id=? AND customer_id=?')
   .get(row.order_id,branchId,row.customer_id);
  if(orderRow){
   const lines=db.prepare(`SELECT line_no AS lineNo,sku_snapshot AS sku,product_name_snapshot AS name,
    CAST(entered_quantity_numerator AS TEXT) AS quantityNumerator,
    CAST(entered_quantity_denominator AS TEXT) AS quantityDenominator,
    CAST(base_quantity AS TEXT) AS baseQuantity,requires_prescription AS requiresPrescription
    FROM order_lines WHERE order_id=? AND branch_id=? ORDER BY line_no`).all(orderRow.id,branchId)
    .map(line=>({...line,requiresPrescription:line.requiresPrescription===1}));
   order={...orderRow,lines};
  }
 }
 return {...shape(row),customer:customerInfo,order,history};
}
function requirePharmacist(db,userId,branchId){
 assertPermission(db,{userId,permissionCode:'prescriptions.review',branchId});
 const role=db.prepare(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.is_active=1
  WHERE ur.user_id=? AND r.code='pharmacist' AND (ur.branch_id=? OR ur.branch_id IS NULL) LIMIT 1`).get(userId,branchId);
 if(!role)throw new PrescriptionConflictError('PHARMACIST_ROLE_REQUIRED');
}
export function startPrescriptionReview(db,{actorUserId,branchId,prescriptionId,now}){
 return tx(db,()=>{
  requirePharmacist(db,actorUserId,branchId);
  const row=db.prepare('SELECT status FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId);
  if(!row)throw new PrescriptionConflictError('PRESCRIPTION_NOT_FOUND');
  if(row.status!=='pending_review')throw new PrescriptionConflictError('INVALID_REVIEW_TRANSITION');
  db.prepare("UPDATE prescriptions SET status='in_review' WHERE id=?").run(prescriptionId);
  event(db,{prescriptionId,actorUserId,eventType:'review_started',note:null,now});
  audit(db,{actorUserId,branchId,id:prescriptionId,action:'prescription.review_started',before:{status:row.status},after:{status:'in_review'},now});
  return {status:'in_review'};
 });
}
export function decidePrescriptionReview(db,{actorUserId,branchId,prescriptionId,decision,note,now}){
 if(!['approved','rejected'].includes(decision))throw new TypeError('Decision must be approved or rejected.');
 const reviewNote=decision==='rejected'?clean(note,'note',1000,8):(note==null?null:clean(note,'note',1000,1));
 return tx(db,()=>{
  requirePharmacist(db,actorUserId,branchId);
  const row=db.prepare('SELECT status FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId);
  if(!row)throw new PrescriptionConflictError('PRESCRIPTION_NOT_FOUND');
  if(row.status!=='in_review')throw new PrescriptionConflictError('INVALID_REVIEW_TRANSITION');
  db.prepare('UPDATE prescriptions SET status=?,reviewed_by=?,reviewed_at=? WHERE id=?')
   .run(decision,actorUserId,now,prescriptionId);
  event(db,{prescriptionId,actorUserId,eventType:decision,note:reviewNote,now});
  audit(db,{actorUserId,branchId,id:prescriptionId,action:'prescription.'+decision,
   before:{status:row.status},after:{status:decision},reason:reviewNote,now});
  return {status:decision};
 });
}
export function getPrescriptionStorageKey(db,{prescriptionId,branchId=null,customerId=null}){
 const row=branchId
  ?db.prepare('SELECT storage_key FROM prescriptions WHERE id=? AND branch_id=?').get(prescriptionId,branchId)
  :db.prepare('SELECT storage_key FROM prescriptions WHERE id=? AND customer_id=?').get(prescriptionId,customerId);
 return row?.storage_key??null;
}
