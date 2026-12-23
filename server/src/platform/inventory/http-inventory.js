import { receivingWorkspace } from './receiving.js';
import { readStoreSettings } from '../services/settings.js';
import { inventoryOverview, movementHistory } from './overview.js';
import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError } from '../runtime/request-policy.js';
import {
  createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt,
  transferStock, reserveStockFefo, releaseStockReservation,
  listInventoryBalances, listInventoryBatches, reconcileInventoryBalances, adjustStock,
  releaseQuarantinedStock, reverseStockMovement, setBatchBlocked
} from './service.js';

function readBigStatement(statement) { statement.setReadBigInts(true); return statement; }
function response(status,body) {
  return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body};
}
function idempotency(headers) {
  const key=headers['idempotency-key'];
  if(typeof key!=='string'||key.length<8||key.length>128) throw new TypeError('Idempotency-Key between 8 and 128 characters is required.');
  return key;
}
function mapError(error,onError) {
  onError(error);
  if(error?.code==='RECEIPT_CHANGED') return response(409,{error:error.code});
  if(error?.code==='IDEMPOTENCY_CONFLICT') return response(409,{error:'IDEMPOTENCY_CONFLICT'});
  if(error?.code==='RESERVATION_SOURCE_NOT_FOUND') return response(404,{error:'RESERVATION_SOURCE_NOT_FOUND'});
  if(error instanceof PlatformPolicyError) return response(error.status,{error:error.code,message:error.message});
  if(/Insufficient|unavailable|already exists|already been reversed|Release active reservations|cannot be reactivated|Only active batches|Only blocked batches|receiving location|purchasable product unit|no longer active|no lines to reverse|Expired|expiry|quarantine location|inspection release|cannot bypass|blocked or quarantined|cannot enter saleable|negative|cannot be posted/i.test(String(error?.message||''))) {
    return response(409,{error:'INVENTORY_CONFLICT',message:'يتعارض الطلب مع حالة المخزون الحالية.'});
  }
  if(error instanceof TypeError||error instanceof RangeError || /required by product tracking policy|batch number is required|expiry date is required|Manufactured date|cannot be received|must contain at least one line|must be in the future|must differ/i.test(String(error?.message||''))) return response(400,{error:'INVALID_INVENTORY_REQUEST',message:'بيانات المخزون غير صالحة.'});
  if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message||''))) {
    return response(409,{error:'INVENTORY_CONFLICT',message:'يتعارض الطلب مع بيانات مخزنية موجودة.'});
  }
  return response(500,{error:'INTERNAL_ERROR'});
}

export function createInventoryHttpHandlers(db,{
  allowedOrigins,secureCookies=true,clock=()=>new Date(),requestId=()=>randomUUID(),onError=()=>{},
  reservationSourcePolicy=null
}) {
  if(!db||!Array.isArray(allowedOrigins)||allowedOrigins.length===0) throw new TypeError('Database and explicit allowedOrigins are required.');
  const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
  return async function handleInventory({method,path,headers={},body={},query={}}) {
    function checkBranch(branch) {
      if(body.expectedBranchId!==undefined && body.expectedBranchId!==branch.id) {
        throw new PlatformPolicyError(409,'BRANCH_CHANGED','تغيّر الفرع النشط. أعد تحميل المخزون.');
      }
    }
    try {
      if(method==='GET' && (path==='/api/v1/inventory/overview'||path==='/api/v1/inventory/movements')) {
        const now=clock().toISOString();
        const {branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.read',now});
        return response(200,path.endsWith('/overview') ? inventoryOverview(db,branch.id,now) : movementHistory(db,branch.id,query));
      }
      if(path==='/api/v1/inventory/receiving-context'&&method==='GET') {
        const {branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.receipt.post',now:clock().toISOString()});
        const locations=db.prepare(`SELECT id,code,name,location_type AS locationType
          FROM stock_locations WHERE branch_id=? AND is_active=1 AND location_type='saleable' ORDER BY code,id`).all(branch.id);
        const currency=db.prepare('SELECT code,minor_unit_scale AS minorUnitScale FROM currencies WHERE is_base=1 AND is_active=1').get();
        if(!currency) throw new Error('An active base accounting currency is required.');
        if(query.workspace==='1') {
          const {identity}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
            permissionCode:'catalog.product.read',requestedBranchId:branch.id,now:clock().toISOString()});
          return response(200,{branchId:branch.id,locations,currency,expiryAlertDays:readStoreSettings(db).expiryAlertDays,...receivingWorkspace(db,branch.id,identity.userId)});
        }
        return response(200,{branchId:branch.id,locations,currency});
      }
      if(path==='/api/v1/inventory/locations'&&method==='GET') {
        const {branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.read',now:clock().toISOString()});
        const locations=db.prepare(`SELECT id,code,name,location_type AS locationType,is_active AS isActive
          FROM stock_locations WHERE branch_id=? ORDER BY code,id`).all(branch.id);
        return response(200,{locations});
      }
      if(path==='/api/v1/inventory/locations'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        return response(201,{location:createStockLocation(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/receipts'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.receipt.post',now:clock().toISOString()});
        checkBranch(branch);
        return response(201,{receipt:createGoodsReceipt(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      const receiptLine=/^\/api\/v1\/inventory\/receipts\/([^/]+)\/lines$/.exec(path);
      if(receiptLine&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.receipt.post',now:clock().toISOString()});
        checkBranch(branch);
        return response(201,{line:addGoodsReceiptLine(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          receiptId:decodeURIComponent(receiptLine[1]),idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      const receiptPost=/^\/api\/v1\/inventory\/receipts\/([^/]+)\/post$/.exec(path);
      if(receiptPost&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.receipt.post',now:clock().toISOString()});
        checkBranch(branch);
        return response(200,{result:postGoodsReceipt(db,{actorUserId:identity.userId,branchId:branch.id,
          receiptId:decodeURIComponent(receiptPost[1]),expectedLineIds:body.expectedLineIds,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }


      const batchStatus=/^\/api\/v1\/inventory\/batches\/([^/]+)\/status$/.exec(path);
      if(batchStatus&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        checkBranch(branch);
        return response(200,{batch:setBatchBlocked(db,{actorUserId:identity.userId,branchId:branch.id,
          batchId:decodeURIComponent(batchStatus[1]),blocked:body.blocked,reason:body.reason,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/batches'&&method==='GET') {
        const {branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.read',now:clock().toISOString()});
        return response(200,{batches:listInventoryBatches(db,{branchId:branch.id,
          productId:typeof query.productId==='string'?query.productId:null,now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/balances'&&method==='GET') {
        const {branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.read',now:clock().toISOString()});
        return response(200,{branchId:branch.id,balances:listInventoryBalances(db,{
          branchId:branch.id,productId:typeof query.productId==='string'?query.productId:null,now:clock().toISOString()
        })});
      }
      if(path==='/api/v1/inventory/reservations'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'orders.reservation.manage',now:clock().toISOString()});
        if(typeof reservationSourcePolicy!=='function') return response(503,{error:'RESERVATION_SOURCE_POLICY_NOT_CONFIGURED'});
        return response(201,{reservation:reserveStockFefo(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          assertSourceAccess:reservationSourcePolicy,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      const release=/^\/api\/v1\/inventory\/reservations\/([^/]+)\/release$/.exec(path);
      if(release&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'orders.reservation.manage',now:clock().toISOString()});
        if(typeof reservationSourcePolicy!=='function') return response(503,{error:'RESERVATION_SOURCE_POLICY_NOT_CONFIGURED'});
        return response(200,{result:releaseStockReservation(db,{actorUserId:identity.userId,branchId:branch.id,
          reservationId:decodeURIComponent(release[1]),assertSourceAccess:reservationSourcePolicy,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/transfers'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        checkBranch(branch);
        return response(201,{movement:transferStock(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/adjustments'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        checkBranch(branch);
        return response(201,{movement:adjustStock(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }

      if(path==='/api/v1/inventory/quarantine/release'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        return response(201,{movement:releaseQuarantinedStock(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      const reverseMatch=/^\/api\/v1\/inventory\/movements\/([^/]+)\/reverse$/.exec(path);
      if(reverseMatch&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        return response(201,{movement:reverseStockMovement(db,{actorUserId:identity.userId,branchId:branch.id,
          movementId:decodeURIComponent(reverseMatch[1]),reason:body.reason,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(path==='/api/v1/inventory/reconcile'&&method==='POST') {
        const {identity,branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.adjust',now:clock().toISOString()});
        return response(200,{result:reconcileInventoryBalances(db,{actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      const movementMatch=/^\/api\/v1\/inventory\/movements\/([^/]+)$/.exec(path);
      if(movementMatch&&method==='GET') {
        const {branch}=authorizePlatformRequest(db,{method,headers,allowedOrigins,cookieName,
          permissionCode:'inventory.read',now:clock().toISOString()});
        const movement=db.prepare('SELECT * FROM stock_movements WHERE id=? AND branch_id=?')
          .get(decodeURIComponent(movementMatch[1]),branch.id);
        if(!movement) return response(404,{error:'MOVEMENT_NOT_FOUND'});
        const lines=readBigStatement(db.prepare('SELECT * FROM stock_movement_lines WHERE movement_id=? AND branch_id=? ORDER BY id'))
          .all(movement.id,branch.id).map(line=>({...line,quantity_base:String(line.quantity_base),
            unit_cost_scaled:String(line.unit_cost_scaled),line_value_scaled:String(line.line_value_scaled)}));
        return response(200,{movement,lines});
      }
      return response(404,{error:'NOT_FOUND'});
    } catch(error) {
      return mapError(error,onError);
    }
  };
}
