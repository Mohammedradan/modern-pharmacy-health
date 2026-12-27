import { authorizePlatformRequest,PlatformPolicyError } from '../runtime/request-policy.js';
import { hasPermission } from '../services/authorization.js';
import {
 supportInbox,createCustomerSupportTicket,listCustomerSupportTickets,listBranchSupportTickets,
 addCustomerSupportMessage,addStaffSupportMessage,updateSupportTicketStatus,getBranchSupportTicket,listClinicalSupportTickets,
 SupportConflictError
} from './service.js';

function response(status,body){return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body};}
function mapError(error,onError){
 onError(error);
 if(error instanceof PlatformPolicyError)return response(error.status,{error:error.code,message:error.message});
 if(error instanceof SupportConflictError)return response(409,{error:error.message});
 if(error instanceof TypeError||error instanceof RangeError)return response(400,{error:'INVALID_SUPPORT_REQUEST',message:error.message});
 if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message||'')))return response(409,{error:'SUPPORT_CONFLICT'});
 return response(500,{error:'INTERNAL_ERROR'});
}
function idempotency(headers){
 const value=headers['idempotency-key'];
 if(typeof value!=='string'||value.length<8||value.length>128)throw new TypeError('An Idempotency-Key header is required.');
 return value;
}
export function createSupportHttpHandlers(db,{allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{}}={}){
 if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length)throw new TypeError('Database and explicit allowedOrigins are required.');
 const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
 const authorize=(method,headers,permissionCode,resourceCheck=null,touch=true)=>authorizePlatformRequest(db,{
  method,headers,allowedOrigins,cookieName,permissionCode,resourceCheck,touch,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()
 });
 return async function handleSupport({method,path,headers={},body={},query={}}){
  const customerMessage=/^\/api\/v1\/customer\/support\/tickets\/([^/]+)\/messages$/.exec(path);
  const staffMessage=/^\/api\/v1\/support\/tickets\/([^/]+)\/messages$/.exec(path);
  const clinicalMessage=/^\/api\/v1\/support\/clinical-tickets\/([^/]+)\/messages$/.exec(path);
  const clinicalTicket=/^\/api\/v1\/support\/clinical-tickets\/([^/]+)$/.exec(path);
  const staffTicket=/^\/api\/v1\/support\/tickets\/([^/]+)$/.exec(path);
  try{
   if(method==='GET' && query.workspace==='1'){
    const permission=new Map([
     ['/api/v1/customer/support/tickets','customer.self.read'],
     ['/api/v1/support/tickets','support.manage'],
     ['/api/v1/support/clinical-tickets','prescriptions.read']
    ]).get(path);
    if(permission){
     // Background refresh must not keep an unattended session alive.
     const {identity,branch}=authorize(method,headers,permission,null,query.watch!=='1');
     return response(200,supportInbox(db,{userId:identity.userId,branchId:branch?.id,
       clinicalOnly:permission==='prescriptions.read',selected:query.selected??null,
       page:query.page===undefined?1:Number(query.page),pageSize:query.pageSize===undefined?25:Number(query.pageSize)}));
    }
   }
   if(path==='/api/v1/customer/support/tickets'&&method==='GET'){
    const {identity}=authorize(method,headers,'customer.self.read');
    return response(200,{tickets:listCustomerSupportTickets(db,{userId:identity.userId,limit:query.limit===undefined?50:Number(query.limit)})??[]});
   }
   if(path==='/api/v1/customer/support/tickets'&&method==='POST'){
    const {identity}=authorize(method,headers,'customer.self.read');
    const ticket=createCustomerSupportTicket(db,{userId:identity.userId,category:body.category,subject:body.subject,
     message:body.message,orderId:body.orderId??null,idempotencyKey:idempotency(headers),now:clock().toISOString()});
    return response(ticket.replayed?200:201,ticket);
   }
   if(customerMessage&&method==='POST'){
    const ticketId=decodeURIComponent(customerMessage[1]);
    const {identity}=authorize(method,headers,'customer.self.read',
     ({db:database,userId})=>Boolean(database.prepare(`SELECT 1 FROM support_tickets t
      JOIN customer_user_links l ON l.customer_id=t.customer_id AND l.user_id=? AND l.revoked_at IS NULL
      WHERE t.id=?`).get(userId,ticketId)));
    return response(201,addCustomerSupportMessage(db,{userId:identity.userId,ticketId,body:body.message,expectedRevision:body.expectedRevision,now:clock().toISOString()}));
   }
   if(path==='/api/v1/support/clinical-tickets'&&method==='GET'){
    const {identity,branch}=authorize(method,headers,'prescriptions.read');
    return response(200,{tickets:listClinicalSupportTickets(db,{actorUserId:identity.userId,branchId:branch.id,
      limit:query.limit===undefined?100:Number(query.limit)})});
   }
   if(clinicalTicket&&method==='GET'){
    const ticketId=decodeURIComponent(clinicalTicket[1]);
    const {identity,branch}=authorize(method,headers,'prescriptions.read',
     ({db:database,branchId})=>Boolean(database.prepare("SELECT 1 FROM support_tickets WHERE id=? AND branch_id=? AND category='clinical'").get(ticketId,branchId)));
    const ticket=getBranchSupportTicket(db,{branchId:branch.id,ticketId,actorUserId:identity.userId});
    return ticket?response(200,{ticket}):response(404,{error:'TICKET_NOT_FOUND'});
   }
   if(clinicalMessage&&method==='POST'){
    const ticketId=decodeURIComponent(clinicalMessage[1]);
    const {identity,branch}=authorize(method,headers,'prescriptions.review',
     ({db:database,branchId})=>Boolean(database.prepare("SELECT 1 FROM support_tickets WHERE id=? AND branch_id=? AND category='clinical'").get(ticketId,branchId)));
    return response(201,addStaffSupportMessage(db,{actorUserId:identity.userId,branchId:branch.id,ticketId,
      body:body.message,expectedRevision:body.expectedRevision,now:clock().toISOString()}));
   }
   if(clinicalTicket&&method==='PATCH'){
    const ticketId=decodeURIComponent(clinicalTicket[1]);
    const {identity,branch}=authorize(method,headers,'prescriptions.review',
     ({db:database,branchId})=>Boolean(database.prepare("SELECT 1 FROM support_tickets WHERE id=? AND branch_id=? AND category='clinical'").get(ticketId,branchId)));
    return response(200,updateSupportTicketStatus(db,{actorUserId:identity.userId,branchId:branch.id,ticketId,
      status:body.status,expectedRevision:body.expectedRevision,assignedUserId:body.assignedUserId??null,now:clock().toISOString()}));
   }
   if(path==='/api/v1/support/tickets'&&method==='GET'){
    const {identity,branch}=authorize(method,headers,'support.manage');
    return response(200,{tickets:listBranchSupportTickets(db,{actorUserId:identity.userId,branchId:branch.id,
      status:typeof query.status==='string'?query.status:null,limit:query.limit===undefined?100:Number(query.limit)})});
   }
   if(staffTicket&&method==='GET'){
    const ticketId=decodeURIComponent(staffTicket[1]);
    const {identity,branch}=authorize(method,headers,'support.manage',
     ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM support_tickets WHERE id=? AND branch_id=?').get(ticketId,branchId)));
    const ticket=getBranchSupportTicket(db,{branchId:branch.id,ticketId,actorUserId:identity.userId});
    return ticket?response(200,{ticket}):response(404,{error:'TICKET_NOT_FOUND'});
   }
   if(staffMessage&&method==='POST'){
    const ticketId=decodeURIComponent(staffMessage[1]);
    const {identity,branch}=authorize(method,headers,'support.reply',
     ({db:database,branchId,userId})=>{
      const ticket=database.prepare('SELECT category FROM support_tickets WHERE id=? AND branch_id=?').get(ticketId,branchId);
      return Boolean(ticket&&(ticket.category!=='clinical'||hasPermission(database,{userId,permissionCode:'prescriptions.review',branchId})));
     });
    return response(201,addStaffSupportMessage(db,{actorUserId:identity.userId,branchId:branch.id,ticketId,
      body:body.message,expectedRevision:body.expectedRevision,now:clock().toISOString()}));
   }
   if(staffTicket&&method==='PATCH'){
    const ticketId=decodeURIComponent(staffTicket[1]);
    const {identity,branch}=authorize(method,headers,'support.manage',
     ({db:database,branchId,userId})=>{
      const ticket=database.prepare('SELECT category FROM support_tickets WHERE id=? AND branch_id=?').get(ticketId,branchId);
      return Boolean(ticket&&(ticket.category!=='clinical'||hasPermission(database,{userId,permissionCode:'prescriptions.review',branchId})));
     });
    return response(200,updateSupportTicketStatus(db,{actorUserId:identity.userId,branchId:branch.id,ticketId,
      status:body.status,expectedRevision:body.expectedRevision,assignedUserId:body.assignedUserId??null,now:clock().toISOString()}));
   }
   return response(404,{error:'NOT_FOUND'});
  }catch(error){return mapError(error,onError);}
 };
}
