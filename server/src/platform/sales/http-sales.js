import { authorizePlatformRequest, PlatformPolicyError } from '../request-policy.js';
import { SaleConflictError,SaleIdempotencyError,createSale,postSale,convertOrderToSale,cancelSale,getSale } from './service.js';

function response(status,body) {
  return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body};
}
function idempotency(headers) {
  const value=headers['idempotency-key'];
  if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
  return value;
}
function mapError(error,onError) {
  onError(error);
  if(error instanceof PlatformPolicyError) return response(error.status,{error:error.code,message:error.message});
  if(error instanceof SaleIdempotencyError) return response(409,{error:'IDEMPOTENCY_CONFLICT'});
  if(error instanceof SaleConflictError) return response(409,{error:'SALE_CONFLICT',message:error.message});
  if(error instanceof TypeError||error instanceof RangeError) return response(400,{error:'INVALID_SALE_REQUEST',message:error.message});
  if(/Insufficient eligible stock|Available inventory changed|Reserved stock/.test(String(error?.message||''))) return response(409,{error:'INSUFFICIENT_STOCK'});
  if(/reservation|sale issue|stock projection/i.test(String(error?.message||''))) return response(409,{error:'SALE_CONFLICT'});
  if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message||''))) return response(409,{error:'SALE_CONFLICT'});
  return response(500,{error:'INTERNAL_ERROR'});
}
export function createSalesHttpHandlers(db,{allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{}}={}) {
  if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length) throw new TypeError('Database and explicit allowedOrigins are required.');
  const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
  const authorize=(method,headers,permissionCode,resourceCheck=null)=>authorizePlatformRequest(db,{
    method,headers,allowedOrigins,cookieName,permissionCode,resourceCheck,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()
  });
  return async function handleSales({method,path,headers={},body={}}) {
    const saleItem=/^\/api\/v1\/sales\/([^/]+)$/.exec(path);
    const saleAction=/^\/api\/v1\/sales\/([^/]+)\/(post|cancel)$/.exec(path);
    const orderConversion=/^\/api\/v1\/orders\/([^/]+)\/convert-to-sale$/.exec(path);
    try {
      if(path==='/api/v1/sales'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'sales.sale.create');
        return response(201,{sale:createSale(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(saleItem&&method==='GET') {
        const saleId=decodeURIComponent(saleItem[1]);
        const {branch}=authorize(method,headers,'sales.sale.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId)));
        const sale=getSale(db,{branchId:branch.id,saleId});
        return sale?response(200,{sale}):response(404,{error:'SALE_NOT_FOUND'});
      }
      if(saleAction&&method==='POST') {
        const saleId=decodeURIComponent(saleAction[1]),action=saleAction[2];
        const permission=action==='post'?'sales.sale.post':'sales.sale.create';
        const {identity,branch}=authorize(method,headers,permission,
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId)));
        const common={actorUserId:identity.userId,branchId:branch.id,saleId,idempotencyKey:idempotency(headers),now:clock().toISOString()};
        if(action==='post') return response(200,{result:postSale(db,common)});
        return response(200,{result:cancelSale(db,{...common,reason:body.reason})});
      }
      if(orderConversion&&method==='POST') {
        const orderId=decodeURIComponent(orderConversion[1]);
        const {identity,branch}=authorize(method,headers,'sales.sale.post',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId)));
        return response(200,{result:convertOrderToSale(db,{actorUserId:identity.userId,branchId:branch.id,
          orderId,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      return response(404,{error:'NOT_FOUND'});
    } catch(error) { return mapError(error,onError); }
  };
}
