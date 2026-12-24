import { describeStockShortage } from '../inventory/shortage.js';
import { AuthorizationError, hasPermission } from '../services/authorization.js';
import { orderQueue } from './workspace.js';
import { expireRoutedRequests } from '../partner/service.js';
import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError } from '../runtime/request-policy.js';
import { getLinkedCustomerForUser, listCustomerSelfOrders, getCustomerSelfOrder, listCustomerSelfAddresses } from '../customers/accounts.js';
import {
  assertOrderDecisionPermission,
  OrderConflictError,OrderIdempotencyConflictError,createCustomer,createCustomerAddress,createOrder,
  listOrders,getOrder,reviewOrder,acceptOrder,rejectOrder,cancelOrder,revalidateOrder,
  expireOrderReservationsLazily,
  prepareFulfillment,readyFulfillment,assignCourier,dispatchFulfillment,completePickup,recordCourierOutcome,listCourierAssignments,listCustomerAddresses
} from './service.js';

function response(status,body) {
  return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body};
}
function idempotency(headers) {
  const value=headers['idempotency-key'];
  if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
  return value;
}
const orderUnits=(db,orderId,shortage)=>orderId&&shortage?db.prepare(`SELECT DISTINCT u.name,CAST(l.conversion_numerator AS TEXT) AS numerator,CAST(l.conversion_denominator AS TEXT) AS denominator
  FROM order_lines l JOIN product_units pu ON pu.id=l.product_unit_id JOIN units u ON u.id=pu.unit_id
  WHERE l.order_id=? AND l.product_id=?`).all(orderId,shortage.productId):[];
const requestUnits=(db,lines,shortage)=>{
  if(!Array.isArray(lines)||!shortage) return [];
  const ids=[...new Set(lines.filter(l=>l?.productId===shortage.productId&&typeof l?.productUnitId==='string').map(l=>l.productUnitId))];
  if(!ids.length) return [];
  return db.prepare(`SELECT DISTINCT u.name,CAST(pu.to_base_numerator AS TEXT) AS numerator,CAST(pu.to_base_denominator AS TEXT) AS denominator
    FROM product_units pu JOIN units u ON u.id=pu.unit_id
    WHERE pu.product_id=? AND pu.id IN (${ids.map(()=>'?').join(',')})`).all(shortage.productId,...ids);
};
function mapError(error,onError,shortageDetails=()=>({})) {
  onError(error);
  if(error instanceof PlatformPolicyError) return response(error.status,{error:error.code,message:error.message});
  if(error instanceof AuthorizationError) return response(403,{error:'FORBIDDEN',message:'لا تملك صلاحية تنفيذ هذا الإجراء.'});
  if(error instanceof OrderIdempotencyConflictError) return response(409,{error:'IDEMPOTENCY_CONFLICT'});
  if(error instanceof OrderConflictError) return response(409,{error:error.code||'ORDER_CONFLICT',message:error.message});
  // Stock shortages are raised as RangeError; they must be matched before generic input errors.
  if(/Insufficient eligible stock/.test(String(error?.message||'')))
    return response(409,{error:'INSUFFICIENT_STOCK',...shortageDetails(error?.shortage)});
  if(error instanceof TypeError||error instanceof RangeError) return response(400,{error:'INVALID_ORDER_REQUEST',message:error.message});
  if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message||''))) return response(409,{error:'ORDER_CONFLICT'});
  return response(500,{error:'INTERNAL_ERROR'});
}
export function createOrdersHttpHandlers(db,{
  allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{},reservationTtlMs=null,
  defaultCountryCode='+967'
}={}) {
  if(!db||!Array.isArray(allowedOrigins)||allowedOrigins.length===0) throw new TypeError('Database and explicit allowedOrigins are required.');
  const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
  const authorize=(method,headers,permissionCode,resourceCheck=null)=>{
    return authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,permissionCode,
      resourceCheck,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()});
  };
  return async function handleOrders({method,path,headers={},body={},query={}}) {
    const viewer = identity => query.workspace==='1' ? {viewerId:identity.userId} : {};
    function checkBranch(branch) {
      if(body.expectedBranchId!==undefined && body.expectedBranchId!==branch.id) {
        throw new PlatformPolicyError(409,'BRANCH_CHANGED','تغيّر الفرع النشط. أعد تحميل الصفحة.');
      }
    }
    const customerAddress=/^\/api\/v1\/customers\/([^/]+)\/addresses$/.exec(path);
    const customerSelfOrder=/^\/api\/v1\/customer\/orders\/([^/]+)$/.exec(path);
    const orderItem=/^\/api\/v1\/orders\/([^/]+)$/.exec(path);
    const orderAction=/^\/api\/v1\/orders\/([^/]+)\/(review|accept|reject|cancel|revalidate)$/.exec(path);
    const fulfillmentAction=/^\/api\/v1\/fulfillments\/([^/]+)\/(prepare|ready|assign-courier|dispatch|collect|deliver|fail)$/.exec(path);
    try {
      if (path === '/api/v1/couriers' && method === 'GET') {
        const { branch } = authorize(method, headers, 'fulfillment.dispatch');
        const couriers = db.prepare(`SELECT DISTINCT u.id, u.display_name AS displayName, u.phone
          FROM branch_users bu
          JOIN users u ON u.id=bu.user_id AND u.is_active=1
          JOIN user_roles ur ON ur.user_id=u.id AND (ur.branch_id=bu.branch_id OR ur.branch_id IS NULL)
          JOIN roles r ON r.id=ur.role_id AND r.is_active=1 AND r.code='courier'
          JOIN role_permissions rp ON rp.role_id=r.id
          JOIN permissions p ON p.id=rp.permission_id AND p.code='fulfillment.deliver.assigned'
          WHERE bu.branch_id=? AND bu.is_active=1
          ORDER BY u.display_name,u.id LIMIT 100`).all(branch.id);
        return response(200, query.workspace==='1' ? {branchId:branch.id,couriers} : {couriers});
      }
      if (path === '/api/v1/customer/me' && method === 'GET') {
        const { identity } = authorize(method, headers, 'customer.self.read');
        const customer = getLinkedCustomerForUser(db, { userId: identity.userId });
        return customer ? response(200, { customer, ...viewer(identity), ...(query.workspace==='1' ?
          {canOrder:hasPermission(db,{userId:identity.userId,permissionCode:'customer.self.order'})} : {}) }) : response(404, { error: 'CUSTOMER_PROFILE_NOT_FOUND' });
      }
      if (path === '/api/v1/customer/orders' && method === 'GET') {
        const { identity } = authorize(method, headers, 'customer.self.read');
        const limit = query.limit === undefined ? 50 : Number(query.limit);
        const orders = listCustomerSelfOrders(db, {
          userId: identity.userId, limit,
          status: typeof query.status === 'string' ? query.status : null
        });
        return orders === null ? response(404, { error: 'CUSTOMER_PROFILE_NOT_FOUND' }) :
          response(200, { orders, ...viewer(identity) });
      }
      if (customerSelfOrder && method === 'GET') {
        const orderId = decodeURIComponent(customerSelfOrder[1]);
        const { identity } = authorize(method, headers, 'customer.self.read',
          ({ db: database, userId }) => {
            const customer = getLinkedCustomerForUser(database, { userId });
            return Boolean(customer && database.prepare(
              'SELECT 1 FROM orders WHERE id=? AND customer_id=?'
            ).get(orderId, customer.id));
          });
        const order = getCustomerSelfOrder(db, { userId: identity.userId, orderId });
        return order ? response(200, { order, ...viewer(identity) }) : response(404, { error: 'ORDER_NOT_FOUND' });
      }
      if (path === '/api/v1/customer/addresses' && method === 'GET') {
        const { identity } = authorize(method, headers, 'customer.self.read');
        const addresses = listCustomerSelfAddresses(db, { userId: identity.userId });
        return addresses === null ? response(404, { error: 'CUSTOMER_PROFILE_NOT_FOUND' }) :
          response(200, { addresses, ...viewer(identity) });
      }
      if(path==='/api/v1/customers'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'orders.create');
        return response(201,{customer:createCustomer(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          defaultCountryCode,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(customerAddress&&method==='GET') {
        const customerId=decodeURIComponent(customerAddress[1]);
        const {branch}=authorize(method,headers,'orders.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(customerId,branchId)));
        return response(200,{addresses:listCustomerAddresses(db,{branchId:branch.id,customerId})??[]});
      }
      if(customerAddress&&method==='POST') {
        const customerId=decodeURIComponent(customerAddress[1]);
        const {identity,branch}=authorize(method,headers,'orders.create',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(customerId,branchId)));
        return response(201,{address:createCustomerAddress(db,{...body,customerId,actorUserId:identity.userId,branchId:branch.id,
          defaultCountryCode,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/orders'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'orders.create');
        return response(201,{order:createOrder(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          defaultCountryCode,reservationTtlMs,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/orders'&&method==='GET') {
        const {identity,branch}=authorize(method,headers,'orders.read');
        if(query.workspace==='1') {
          expireRoutedRequests(db,{now:clock().toISOString()});
          // Stale reservation TTLs are swept on the same lazy read pattern so a
          // dead hold never strands the order (system-level, no extra permission
          // required from the reader).
          expireOrderReservationsLazily(db,{branchId:branch.id,actorUserId:identity.userId,now:clock().toISOString()});
          return response(200,orderQueue(db,{branchId:branch.id,userId:identity.userId,courier:false,query}));
        }
        const limit=query.limit===undefined?50:Number(query.limit);
        return response(200,{orders:listOrders(db,{branchId:branch.id,limit,status:typeof query.status==='string'?query.status:null})});
      }
      if(orderItem&&method==='GET') {
        const orderId=decodeURIComponent(orderItem[1]);
        const {identity,branch}=authorize(method,headers,'orders.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId)));
        if(query.workspace==='1') expireOrderReservationsLazily(db,{branchId:branch.id,actorUserId:identity.userId,now:clock().toISOString()});
        const order=getOrder(db,{branchId:branch.id,orderId,workspace:query.workspace==='1',viewerUserId:identity.userId,now:clock().toISOString()});
        return order?response(200,{order}):response(404,{error:'ORDER_NOT_FOUND'});
      }
      if(orderAction&&method==='POST') {
        const orderId=decodeURIComponent(orderAction[1]);
        const action=orderAction[2];
        const isDecision=action==='accept'||action==='reject';
        let identity, branch;
        if(isDecision) {
          ({identity,branch}=authorize(method,headers,'orders.read'));
          if(!hasPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode:'orders.review'})
            && !hasPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode:'orders.approve'})) {
            throw new PlatformPolicyError(403,'FORBIDDEN','لا تملك صلاحية تنفيذ هذا الإجراء.');
          }
          checkBranch(branch);
          const target=db.prepare('SELECT id,approval_required,partner_profile_id FROM orders WHERE id=? AND branch_id=?').get(orderId,branch.id);
          if(!target) throw new PlatformPolicyError(404,'RESOURCE_NOT_FOUND','السجل غير موجود أو غير متاح لك.');
          assertOrderDecisionPermission(db,{userId:identity.userId,branchId:branch.id,order:target});
        } else {
          ({identity,branch}=authorize(method,headers,'orders.review',
            ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId))));
          checkBranch(branch);
        }
        const common={actorUserId:identity.userId,branchId:branch.id,orderId,idempotencyKey:idempotency(headers),now:clock().toISOString()};
        if(action==='review') return response(200,{result:reviewOrder(db,common)});
        if(action==='accept') {
          const accepted=acceptOrder(db,{...common,note:body.note,reservationTtlMs});
          if(query.workspace==='1') {
            const order=getOrder(db,{branchId:branch.id,orderId,workspace:true,viewerUserId:identity.userId,now:clock().toISOString()});
            if(order?.responsibility) return response(200,{result:{...accepted,responsibility:order.responsibility}});
          }
          return response(200,{result:accepted});
        }
        if(action==='reject') return response(200,{result:rejectOrder(db,{...common,reason:body.reason})});
        if(action==='cancel') return response(200,{result:cancelOrder(db,{...common,reason:body.reason})});
        return response(200,{result:revalidateOrder(db,{...common,reason:body.reason})});
      }
      if(fulfillmentAction&&method==='POST') {
        const fulfillmentId=decodeURIComponent(fulfillmentAction[1]);
        const action=fulfillmentAction[2];
        const permission=action==='deliver'||action==='fail'?'fulfillment.deliver.assigned':'fulfillment.dispatch';
        const {identity,branch}=authorize(method,headers,permission,
          ({db:database,branchId,userId})=>{
            if(action==='deliver'||action==='fail'){
              if(database.prepare('SELECT 1 FROM courier_assignments WHERE fulfillment_id=? AND branch_id=? AND courier_user_id=? AND revoked_at IS NULL')
                .get(fulfillmentId,branchId,userId)) return true;
              const key=headers['idempotency-key'];
              if(typeof key!=='string'||key.length<8||key.length>128) return false;
              const outcome=action==='deliver'?'delivered':'delivery_failed';
              return Boolean(database.prepare(`SELECT 1 FROM order_command_keys k
                JOIN courier_assignments a ON a.fulfillment_id=? AND a.branch_id=k.branch_id AND a.courier_user_id=k.actor_user_id
                WHERE k.branch_id=? AND k.actor_user_id=? AND k.operation=? AND k.idempotency_key=?
                  AND k.expires_at>? AND k.response_json IS NOT NULL
                  AND json_extract(k.response_json,'$.id')=? AND a.revoke_reason=?`)
                .get(fulfillmentId,branchId,userId,'fulfillment.'+outcome,key,clock().toISOString(),fulfillmentId,outcome));
            }
            return Boolean(database.prepare('SELECT 1 FROM fulfillments WHERE id=? AND branch_id=?').get(fulfillmentId,branchId));
          });
        checkBranch(branch);
        const common={actorUserId:identity.userId,branchId:branch.id,fulfillmentId,idempotencyKey:idempotency(headers),now:clock().toISOString()};
        if(action==='prepare') return response(200,{result:prepareFulfillment(db,common)});
        if(action==='ready') return response(200,{result:readyFulfillment(db,common)});
        if(action==='assign-courier') return response(200,{result:assignCourier(db,{...common,courierUserId:body.courierUserId})});
        if(action==='dispatch') return response(200,{result:dispatchFulfillment(db,common)});
        if(action==='collect') return response(200,{result:completePickup(db,common)});
        if(action==='deliver') return response(200,{result:recordCourierOutcome(db,{...common,outcome:'delivered'})});
        return response(200,{result:recordCourierOutcome(db,{...common,outcome:'delivery_failed',reason:body.reason})});
      }
      if(path==='/api/v1/courier/assignments'&&method==='GET') {
        const {identity,branch}=authorize(method,headers,'fulfillment.deliver.assigned');
        if(query.workspace==='1') return response(200,orderQueue(db,{branchId:branch.id,userId:identity.userId,courier:true,query}));
        return response(200,{assignments:listCourierAssignments(db,{branchId:branch.id,userId:identity.userId,
          limit:query.limit===undefined?50:Number(query.limit)})});
      }
      return response(404,{error:'NOT_FOUND'});
    } catch(error) {
      return mapError(error,onError,shortage=>describeStockShortage(db,shortage,
        orderAction
          ? orderUnits(db,decodeURIComponent(orderAction[1]),shortage)
          : requestUnits(db,body?.lines,shortage)));
    }
  };
}
