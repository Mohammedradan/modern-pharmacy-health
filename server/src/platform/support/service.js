import { createHash,randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { getLinkedCustomerForUser } from '../customers/accounts.js';
import { assertPermission, hasPermission } from '../services/authorization.js';

export class SupportConflictError extends Error {}
function text(value,name,max,min=1) {
  if(typeof value!=='string'||value.trim().length<min||value.trim().length>max)
    throw new TypeError(name+' must contain '+min+' to '+max+' characters.');
  return value.trim();
}
function hash(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function key(value) {
  if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('A valid Idempotency-Key is required.');
  return value;
}
function tx(db,work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result=work();db.exec('COMMIT');return result; }
  catch(error) { db.exec('ROLLBACK');throw error; }
}
function recordAudit(db,{actorUserId,branchId,ticketId,action,before=null,after=null,now}) {
  appendAuditEvent(db,{actorUserId,branchId,action,entityType:'support_ticket',entityId:ticketId,
    before,after,requestId:randomUUID(),occurredAt:now});
}
function customerFor(db,userId) {
  const customer=getLinkedCustomerForUser(db,{userId});
  if(!customer) return null;
  const link=db.prepare('SELECT linked_branch_id AS branchId FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL').get(userId);
  return {...customer,branchId:link?.branchId??null};
}
function shapeTicket(row) {
  return {id:row.id,branchId:row.branch_id,orderId:row.order_id,category:row.category,
    subject:row.subject,status:row.status,assignedUserId:row.assigned_user_id,
    createdAt:row.created_at,updatedAt:row.updated_at,resolvedAt:row.resolved_at};
}
function messages(db,ticketId,includeStaff) {
  return db.prepare(`SELECT m.id,m.author_user_id AS authorUserId,u.display_name AS authorName,
      m.audience,m.body,m.created_at AS createdAt
    FROM support_messages m JOIN users u ON u.id=m.author_user_id
    WHERE m.ticket_id=? AND (?=1 OR m.audience='customer')
    ORDER BY m.created_at,m.rowid`).all(ticketId,includeStaff?1:0);
}
export function createCustomerSupportTicket(db,{userId,category,subject,message,orderId=null,idempotencyKey,now}) {
  const customer=customerFor(db,userId);
  if(!customer) throw new SupportConflictError('CUSTOMER_PROFILE_NOT_FOUND');
  if(!['delivery','complaint','account','clinical','other'].includes(category)) throw new TypeError('Invalid support category.');
  const cleanSubject=text(subject,'subject',120,3),cleanMessage=text(message,'message',2000,5);
  const idem=key(idempotencyKey),request={category,subject:cleanSubject,message:cleanMessage,orderId};
  const requestHash=hash(request);
  return tx(db,()=>{
    const prior=db.prepare('SELECT request_hash,resource_id FROM support_command_keys WHERE actor_user_id=? AND operation=? AND idempotency_key=?')
      .get(userId,'ticket.create',idem);
    if(prior) {
      if(prior.request_hash!==requestHash) throw new SupportConflictError('IDEMPOTENCY_CONFLICT');
      const row=db.prepare('SELECT * FROM support_tickets WHERE id=? AND customer_id=?').get(prior.resource_id,customer.id);
      if(row) return {ticket:shapeTicket(row),replayed:true};
      throw new SupportConflictError('TICKET_UNAVAILABLE');
    }
    let branchId=customer.branchId;
    if(orderId!==null) {
      if(typeof orderId!=='string'||!orderId.trim()) throw new TypeError('orderId must be a valid identifier.');
      const order=db.prepare('SELECT id,branch_id FROM orders WHERE id=? AND customer_id=?').get(orderId,customer.id);
      if(!order) throw new SupportConflictError('ORDER_NOT_FOUND');
      branchId=order.branch_id;
    }
    if(!branchId) throw new SupportConflictError('CUSTOMER_BRANCH_UNAVAILABLE');
    const id=randomUUID();
    db.prepare(`INSERT INTO support_tickets(id,branch_id,customer_id,order_id,category,subject,status,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'open',?,?,?)`).run(id,branchId,customer.id,orderId,category,cleanSubject,userId,now,now);
    db.prepare('INSERT INTO support_messages(id,ticket_id,author_user_id,audience,body,created_at) VALUES(?,?,?,\'customer\',?,?)')
      .run(randomUUID(),id,userId,cleanMessage,now);
    db.prepare('INSERT INTO support_command_keys(id,actor_user_id,operation,idempotency_key,request_hash,resource_id,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(),userId,'ticket.create',idem,requestHash,id,now);
    recordAudit(db,{actorUserId:userId,branchId,ticketId:id,action:'support.ticket.created',
      after:{category,orderId,status:'open'},now});
    return {ticket:shapeTicket(db.prepare('SELECT * FROM support_tickets WHERE id=?').get(id)),replayed:false};
  });
}
export function listCustomerSupportTickets(db,{userId,limit=50}) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>100) throw new RangeError('limit must be between 1 and 100.');
  const customer=customerFor(db,userId);
  if(!customer) return null;
  const rows=db.prepare('SELECT * FROM support_tickets WHERE customer_id=? ORDER BY updated_at DESC,id DESC LIMIT ?')
    .all(customer.id,limit);
  return rows.map(row=>({...shapeTicket(row),messages:messages(db,row.id,false)}));
}
export function listBranchSupportTickets(db,{actorUserId,branchId,status=null,limit=100}) {
  assertPermission(db,{userId:actorUserId,permissionCode:'support.manage',branchId});
  if(!Number.isSafeInteger(limit)||limit<1||limit>100) throw new RangeError('limit must be between 1 and 100.');
  if(status!==null&&!['open','in_progress','waiting_customer','resolved','closed'].includes(status)) throw new TypeError('Invalid support status.');
  const canReviewClinical=(()=>{try{assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.read',branchId});return true;}catch{return false;}})();
  const rows=db.prepare(`SELECT t.*,c.display_name AS customerName,c.phone_display AS customerPhone
    FROM support_tickets t JOIN customers c ON c.id=t.customer_id
    WHERE t.branch_id=? AND (? IS NULL OR t.status=?)
      AND (?=1 OR t.category<>'clinical')
    ORDER BY CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END,t.updated_at,t.id LIMIT ?`)
    .all(branchId,status,status,canReviewClinical?1:0,limit);
  return rows.map(row=>({...shapeTicket(row),customerName:row.customerName,customerPhone:row.customerPhone,
    messages:messages(db,row.id,canReviewClinical)}));
}
export function listClinicalSupportTickets(db,{actorUserId,branchId,limit=100}) {
  assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.read',branchId});
  if(!Number.isSafeInteger(limit)||limit<1||limit>100) throw new RangeError('limit must be between 1 and 100.');
  const rows=db.prepare(`SELECT t.*,c.display_name AS customerName,c.phone_display AS customerPhone
    FROM support_tickets t JOIN customers c ON c.id=t.customer_id
    WHERE t.branch_id=? AND t.category='clinical'
    ORDER BY CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END,t.updated_at,t.id LIMIT ?`).all(branchId,limit);
  return rows.map(row=>({...shapeTicket(row),customerName:row.customerName,customerPhone:row.customerPhone,
    messages:messages(db,row.id,true)}));
}
export function addCustomerSupportMessage(db,{userId,ticketId,body,expectedRevision,now}) {
  const customer=customerFor(db,userId);
  const message=text(body,'message',2000,1);
  return tx(db,()=>{
    const ticket=db.prepare('SELECT * FROM support_tickets WHERE id=? AND customer_id=?').get(ticketId,customer?.id??'');
    if(!ticket) throw new SupportConflictError('TICKET_NOT_FOUND');
    checkRevision(db,ticket,expectedRevision,false);
    if(ticket.status==='closed'||ticket.status==='resolved') throw new SupportConflictError('TICKET_CLOSED');
    db.prepare('INSERT INTO support_messages(id,ticket_id,author_user_id,audience,body,created_at) VALUES(?,?,?,\'customer\',?,?)')
      .run(randomUUID(),ticketId,userId,message,now);
    db.prepare("UPDATE support_tickets SET status='open',updated_at=? WHERE id=?").run(now,ticketId);
    recordAudit(db,{actorUserId:userId,branchId:ticket.branch_id,ticketId,action:'support.message.customer_added',after:{audience:'customer'},now});
    return {ok:true};
  });
}
export function addStaffSupportMessage(db,{actorUserId,branchId,ticketId,body,expectedRevision,now}) {
  const message=text(body,'message',2000,1);
  return tx(db,()=>{
    const ticket=db.prepare('SELECT * FROM support_tickets WHERE id=? AND branch_id=?').get(ticketId,branchId);
    if(!ticket) throw new SupportConflictError('TICKET_NOT_FOUND');
    if(expectedRevision!==undefined)checkRevision(db,ticket,expectedRevision,hasPermission(db,{userId:actorUserId,branchId,permissionCode:'prescriptions.read'}));
    if(ticket.category==='clinical') assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.review',branchId});
    if(ticket.status==='closed') throw new SupportConflictError('TICKET_CLOSED');
    db.prepare('INSERT INTO support_messages(id,ticket_id,author_user_id,audience,body,created_at) VALUES(?,?,?,\'customer\',?,?)')
      .run(randomUUID(),ticketId,actorUserId,message,now);
    db.prepare("UPDATE support_tickets SET status='waiting_customer',updated_at=? WHERE id=?").run(now,ticketId);
    recordAudit(db,{actorUserId,branchId,ticketId,action:'support.message.staff_replied',after:{audience:'customer'},now});
    return {ok:true};
  });
}
export function updateSupportTicketStatus(db,{actorUserId,branchId,ticketId,status,assignedUserId=null,expectedRevision,now}) {
  if(!['open','in_progress','waiting_customer','resolved','closed'].includes(status)) throw new TypeError('Invalid support status.');
  return tx(db,()=>{
    const ticket=db.prepare('SELECT * FROM support_tickets WHERE id=? AND branch_id=?').get(ticketId,branchId);
    if(!ticket) throw new SupportConflictError('TICKET_NOT_FOUND');
    if(expectedRevision!==undefined)checkRevision(db,ticket,expectedRevision,hasPermission(db,{userId:actorUserId,branchId,permissionCode:'prescriptions.read'}));
    if(ticket.category==='clinical') assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.review',branchId});
    if(assignedUserId!==null) {
      const staff=db.prepare(`SELECT 1 FROM branch_users bu JOIN users u ON u.id=bu.user_id AND u.is_active=1
        WHERE bu.branch_id=? AND bu.user_id=? AND bu.is_active=1`).get(branchId,assignedUserId);
      if(!staff) throw new TypeError('Assignee must be an active member of this branch.');
    }
    const resolvedAt=['resolved','closed'].includes(status)?now:null;
    db.prepare('UPDATE support_tickets SET status=?,assigned_user_id=?,resolved_at=?,updated_at=? WHERE id=?')
      .run(status,assignedUserId??ticket.assigned_user_id,resolvedAt,now,ticketId);
    recordAudit(db,{actorUserId,branchId,ticketId,action:'support.ticket.status_changed',
      before:{status:ticket.status,assignedUserId:ticket.assigned_user_id},
      after:{status,assignedUserId:assignedUserId??ticket.assigned_user_id},now});
    return {ok:true,status};
  });
}
export function getBranchSupportTicket(db,{branchId,ticketId,actorUserId}) {
  const row=db.prepare('SELECT * FROM support_tickets WHERE id=? AND branch_id=?').get(ticketId,branchId);
  if(!row) return null;
  const canReviewClinical=(()=>{try{assertPermission(db,{userId:actorUserId,permissionCode:'prescriptions.read',branchId});return true;}catch{return false;}})();
  if(row.category==='clinical'&&!canReviewClinical) return null;
  return {...shapeTicket(row),messages:messages(db,row.id,canReviewClinical),
    customer:db.prepare('SELECT display_name AS name,phone_display AS phone FROM customers WHERE id=?').get(row.customer_id)};
}

// Include the last visible append: two replies may share the same timestamp.
function revision(db,ticket,includeStaff) {
  const last=db.prepare(`SELECT id FROM support_messages WHERE ticket_id=? AND (?=1 OR audience='customer')
    ORDER BY rowid DESC LIMIT 1`).get(ticket.id,Number(includeStaff));
  return hash([ticket.id,ticket.status,ticket.updated_at,last?.id]);
}
function checkRevision(db,ticket,expected,includeStaff) {
  if(expected!==undefined && expected!==revision(db,ticket,includeStaff))
    throw new SupportConflictError('TICKET_CHANGED');
}

// A compact, non-consuming inbox. Only the selected, authorized conversation includes bodies.
export function supportInbox(db,{userId,branchId=null,clinicalOnly=false,selected=null,page=1,pageSize=25}) {
  if(!Number.isSafeInteger(page)||page<1) throw new RangeError('page must be a positive integer.');
  if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>50) throw new RangeError('pageSize must be between 1 and 50.');
  const staff=branchId!==null;
  const permissionCode=!staff?'customer.self.read':clinicalOnly?'prescriptions.read':'support.manage';
  assertPermission(db,{userId,branchId,permissionCode});
  const customer=staff?null:customerFor(db,userId);
  if(!staff&&!customer)throw new SupportConflictError('CUSTOMER_PROFILE_NOT_FOUND');
  const clinical=staff&&hasPermission(db,{userId,branchId,permissionCode:'prescriptions.read'});
  const scope=staff?`t.branch_id=? AND (?=1 OR t.category<>'clinical') AND (?=0 OR t.category='clinical')`
    :'t.customer_id=?';
  const args=staff?[branchId,Number(clinical),Number(clinicalOnly)]:[customer.id];
  // The staff inbox also carries the customer's display phone so an agent can
  // call back without opening the customer record. The customer view never
  // receives it, keeping the payload identical for that audience.
  const sql=`SELECT t.*,c.display_name AS customerName,c.phone_display AS customerPhone,o.order_number AS orderNumber
    FROM support_tickets t JOIN customers c ON c.id=t.customer_id
    LEFT JOIN orders o ON o.id=t.order_id AND o.customer_id=t.customer_id AND o.branch_id=t.branch_id
    WHERE ${scope}`;
  function summary(row) {
    return {id:row.id,branchId:row.branch_id,category:row.category,subject:row.subject,
      status:row.status,updatedAt:row.updated_at,orderNumber:row.orderNumber,
      ...(staff?{customerName:row.customerName,customerPhone:row.customerPhone??null}:{}),
      revision:revision(db,row,clinical)};
  }
  const total=db.prepare(`SELECT count(*) AS n FROM support_tickets t WHERE ${scope}`).get(...args).n;
  const tickets=db.prepare(sql+' ORDER BY t.updated_at DESC,t.id DESC LIMIT ? OFFSET ?')
    .all(...args,pageSize,(page-1)*pageSize).map(summary);
  let detail=null;
  if(selected!==null){
    const row=db.prepare(sql+' AND t.id=?').get(...args,selected);
    if(row)detail={...summary(row),messages:messages(db,row.id,clinical)};
  }
  let treatmentUnread=null;
  if(!staff||hasPermission(db,{userId,branchId,permissionCode:'treatment_requests.read'})){
    const where=staff?"r.branch_id=? AND m.sender_role='patient' AND m.staff_read_at IS NULL"
      :"r.customer_id=? AND m.sender_role<>'patient' AND m.patient_read_at IS NULL";
    treatmentUnread=db.prepare(`SELECT count(*) AS n FROM treatment_requests r
      JOIN treatment_request_messages m ON m.request_id=r.id WHERE ${where}`).get(staff?branchId:customer.id).n;
  }
  return {viewerId:userId,branchId,tickets,detail,treatmentUnread,
    pagination:{page,pageSize,total:Number(total),pages:Math.max(1,Math.ceil(Number(total)/pageSize))}};
}
