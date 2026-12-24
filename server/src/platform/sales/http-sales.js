import { creditCustomers, canUseCredit } from './credit.js';
import { describeStockShortage } from '../inventory/shortage.js';
import { readStoreSettings } from '../services/settings.js';
import { parseProductIds,saleAvailability,saleDispensePreview } from './availability.js';
import { hasPermission } from '../services/authorization.js';
import { authorizePlatformRequest, PlatformPolicyError } from '../runtime/request-policy.js';
import { SaleConflictError,SaleIdempotencyError,createSale,postSale,convertOrderToSale,cancelSale,getSale } from './service.js';
import { expireOrderReservationsLazily } from '../orders/service.js';

function response(status,body) {
  return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body};
}
function idempotency(headers) {
  const value=headers['idempotency-key'];
  if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
  return value;
}
const saleUnits=(db,saleId,shortage)=>saleId&&shortage?db.prepare(`SELECT DISTINCT u.name,CAST(l.conversion_numerator AS TEXT) AS numerator,CAST(l.conversion_denominator AS TEXT) AS denominator
  FROM sale_lines l JOIN product_units pu ON pu.id=l.product_unit_id JOIN units u ON u.id=pu.unit_id
  WHERE l.sale_id=? AND l.product_id=?`).all(saleId,shortage.productId):[];
function mapError(error,onError,shortageDetails=()=>({})) {
  onError(error);
  if(error instanceof PlatformPolicyError) return response(error.status,{error:error.code,message:error.message});
  if(error instanceof SaleIdempotencyError) return response(409,{error:'IDEMPOTENCY_CONFLICT'});
  if(error instanceof SaleConflictError) return response(409,{error:'SALE_CONFLICT',message:error.message});
  // Stock shortages are raised as RangeError; they must be matched before generic input errors.
  if(/Insufficient eligible stock|Available inventory changed|Reserved stock/.test(String(error?.message||'')))
    return response(409,{error:'INSUFFICIENT_STOCK',...shortageDetails(error?.shortage)});
  if(error instanceof TypeError||error instanceof RangeError) return response(400,{error:'INVALID_SALE_REQUEST',message:error.message});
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
  return async function handleSales({method,path,headers={},body={},query={}}) {
    const saleItem=/^\/api\/v1\/sales\/([^/]+)$/.exec(path);
    const saleAction=/^\/api\/v1\/sales\/([^/]+)\/(post|cancel)$/.exec(path);
    const orderConversion=/^\/api\/v1\/orders\/([^/]+)\/convert-to-sale$/.exec(path);
    try {
      if (path === '/api/v1/sales' && method === 'GET') {
        const {identity, branch} = authorize(method, headers, 'sales.sale.read');
        const offset = Number(query.offset ?? 0);
        const status = String(query.status ?? '');
        if (!['','posted','draft','cancelled'].includes(status)) throw new TypeError('Invalid sales status.');
        const search = String(query.search ?? '').trim();
        if (!Number.isSafeInteger(offset) || offset < 0 || search.length > 80) throw new TypeError('Invalid sales query.');
        const invoices = hasPermission(db, {userId:identity.userId, branchId:branch.id, permissionCode:'finance.invoice.read'});
        const rows = db.prepare(`SELECT s.id, s.sale_number AS saleNumber, s.status, s.source_type AS sourceType, s.created_at AS createdAt,
          CAST(s.total_minor AS TEXT) AS totalMinor, s.currency_code AS currencyCode, s.currency_minor_scale AS scale,
          i.invoice_number AS invoiceNumber FROM sales s
          LEFT JOIN invoices i ON ? AND i.branch_id=s.branch_id AND i.sale_id=s.id
          WHERE s.branch_id=? AND (?='' OR s.status=?) AND (instr(upper(s.sale_number),upper(?)) OR instr(upper(i.invoice_number),upper(?)))
          ORDER BY s.created_at DESC,s.id DESC LIMIT 21 OFFSET ?`).all(Number(invoices), branch.id, status, status, search, search, offset);
        const canCreate = ['catalog.product.read', 'sales.sale.create'].every(permissionCode =>
          hasPermission(db, {userId:identity.userId, branchId:branch.id, permissionCode}));
        return response(200, {branchId:branch.id, branchName:branch.name, canCreate, sales:rows.slice(0,20), hasMore:rows.length>20});
      }
      if (path === '/api/v1/sales/availability' && method === 'GET') {
        const {branch}=authorize(method,headers,'sales.sale.create');
        const at=clock().toISOString(),{expiryAlertDays,lowStockThreshold}=readStoreSettings(db);
        return response(200,{branchId:branch.id,today:at.slice(0,10),expiryAlertDays,lowStockThreshold,
          products:saleAvailability(db,branch.id,parseProductIds(query.productIds),at)});
      }
      if (path === '/api/v1/sales/credit-customers' && method === 'GET') {
        const {identity,branch}=authorize(method,headers,'sales.sale.read');
        if(!canUseCredit(db,branch.id,identity.userId)) return response(403,{error:'FORBIDDEN'});
        const search=String(query.search??'').trim();
        // A cashier may need to reload the account just created at the till, when
        // its display name alone would be ambiguous. Search still needs 2 letters.
        const customerId=typeof query.customerId==='string'&&query.customerId?query.customerId:null;
        if(customerId!==null&&customerId.length>80) throw new TypeError('Invalid customer id.');
        if(search.length>80) throw new TypeError('Invalid customer search.');
        if(customerId===null&&search.length<2) throw new TypeError('Invalid customer search.');
        return response(200,{branchId:branch.id,customers:creditCustomers(db,branch.id,{search,customerId})});
      }
      if (path === '/api/v1/sales/checkout-options' && method === 'GET') {
        const {identity, branch} = authorize(method, headers, 'finance.invoice.issue');
        const methods = db.prepare(`SELECT ${query.workspace==='1'?'method_type AS type,':''}id,name,requires_cash_shift AS cash,requires_external_reference AS reference
          FROM payment_methods WHERE branch_id=? AND is_active=1 AND method_type IN ('cash','bank_transfer')
          ORDER BY name`).all(branch.id);
        const canReadShifts = hasPermission(db, {userId:identity.userId, branchId:branch.id, permissionCode:'cash.shift.read'});
        const shifts = canReadShifts ? db.prepare(`SELECT s.id,b.name,b.currency_code AS currencyCode
          FROM cash_shifts s JOIN cashboxes b ON b.id=s.cashbox_id AND b.branch_id=s.branch_id
          WHERE s.branch_id=? AND s.cashier_user_id=? AND s.status='open' AND b.is_active=1
          ORDER BY b.name`).all(branch.id,identity.userId) : [];
        return response(200, {branchId:branch.id, methods, shifts});
      }
      if(path==='/api/v1/sales'&&method==='POST') {
        const {identity,branch}=authorize(method,headers,'sales.sale.create');
        if (body.expectedBranchId !== undefined && body.expectedBranchId !== branch.id) {
          return response(409, {error:'BRANCH_CHANGED',message:'تغيّر الفرع النشط. أعد تحميل الصفحة.'});
        }
        return response(201,{sale:createSale(db,{...body,actorUserId:identity.userId,branchId:branch.id,
          idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      if(saleItem&&method==='GET') {
        const saleId=decodeURIComponent(saleItem[1]);
        const {identity,branch}=authorize(method,headers,'sales.sale.read',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId)));
        const sale=getSale(db,{branchId:branch.id,saleId});
        if (sale && hasPermission(db, {userId:identity.userId, branchId:branch.id, permissionCode:'finance.invoice.read'})) {
          sale.invoiceId = db.prepare('SELECT id FROM invoices WHERE branch_id=? AND sale_id=?').get(branch.id,saleId)?.id ?? null;
        }
        if(query.workspace==='1' && sale?.customer_id && canUseCredit(db,branch.id,identity.userId)) {
          sale.creditCustomer=creditCustomers(db,branch.id,{customerId:sale.customer_id,currency:sale.currency_code})[0]??null;
        }
        if(query.workspace==='1' && sale?.status==='draft' && sale.source_type==='pos' &&
          hasPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode:'sales.sale.post'})) {
          const at=clock().toISOString();
          sale.dispense={today:at.slice(0,10),expiryAlertDays:readStoreSettings(db).expiryAlertDays,
            items:saleDispensePreview(db,branch.id,sale,at)};
        }
        return sale?response(200,{sale}):response(404,{error:'SALE_NOT_FOUND'});
      }
      if(saleAction&&method==='POST') {
        const saleId=decodeURIComponent(saleAction[1]),action=saleAction[2];
        const permission=action==='post'?'sales.sale.post':'sales.sale.create';
        const {identity,branch}=authorize(method,headers,permission,
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId)));
        if(body.expectedBranchId!==undefined && body.expectedBranchId!==branch.id) return response(409,{error:'BRANCH_CHANGED'});
        const common={actorUserId:identity.userId,branchId:branch.id,saleId,idempotencyKey:idempotency(headers),now:clock().toISOString()};
        if(action==='post') return response(200,{result:postSale(db,common)});
        return response(200,{result:cancelSale(db,{...common,reason:body.reason})});
      }
      if(orderConversion&&method==='POST') {
        const orderId=decodeURIComponent(orderConversion[1]);
        const {identity,branch}=authorize(method,headers,'sales.sale.post',
          ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId)));
        // Sweep stale holds first so a conversion can never consume an expired
        // reservation (lazy, system-level: no orders.reservation.manage needed).
        expireOrderReservationsLazily(db,{branchId:branch.id,actorUserId:identity.userId,now:clock().toISOString()});
        return response(200,{result:convertOrderToSale(db,{actorUserId:identity.userId,branchId:branch.id,
          orderId,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
      }
      return response(404,{error:'NOT_FOUND'});
    } catch(error) {
      return mapError(error,onError,shortage=>describeStockShortage(db,shortage,saleUnits(db,saleAction&&decodeURIComponent(saleAction[1]),shortage)));
    }
  };
}
