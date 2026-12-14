import { authorizePlatformRequest,PlatformPolicyError } from '../runtime/request-policy.js';
import { FinanceConflictError,FinanceIdempotencyError,issueInvoiceForSale,getInvoice,createPaymentMethod,createCashbox,
  openCashShift,closeCashShift,getCashShift,createCustomerAccount,createCreditOverride,getCustomerAccount,getPayment,postInvoicePayment } from './service.js';
import { hasPermission,assertPermission,AuthorizationError } from '../services/authorization.js';
import { createExchangeRate,approveExchangeRate,listExchangeRates } from '../accounting/fx.js';
import { receiptValue,createSupplier,listSuppliers,updateSupplier,setSupplierActive,postSupplierInvoice,getSupplierInvoice,listSupplierInvoices,postSupplierPayment,listSupplierPayments,postSupplierReturn,listSupplierReturns,listSupplierReturnableLines,PurchasingConflictError,PurchasingIdempotencyError } from './purchasing-service.js';

function response(status,body) { return {status,headers:{'cache-control':'no-store','content-type':'application/json; charset=utf-8'},body}; }
function idempotency(headers) {
 const value=headers['idempotency-key'];
 if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
 return value;
}
function mapError(error,onError) {
 onError(error);
 if(error instanceof PlatformPolicyError) return response(error.status,{error:error.code,message:error.message});
 if(error instanceof AuthorizationError) return response(403,{error:error.code,message:error.message});
 if(error instanceof FinanceIdempotencyError||error instanceof PurchasingIdempotencyError) return response(409,{error:'IDEMPOTENCY_CONFLICT'});
 if(error instanceof PurchasingConflictError) return response(409,{error:'PURCHASING_CONFLICT',message:error.message});
 if(error instanceof FinanceConflictError) return response(409,{error:'FINANCE_CONFLICT',message:error.message});
 if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message||''))) return response(409,{error:'PURCHASING_CONFLICT',message:'Purchase data conflicts with an existing record.'});
 if(error instanceof TypeError||error instanceof RangeError) return response(400,{error:'INVALID_FINANCE_REQUEST',message:error.message});
 if(/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message||''))) return response(409,{error:'FINANCE_CONFLICT'});
 return response(500,{error:'INTERNAL_ERROR'});
}
export function createFinanceHttpHandlers(db,{allowedOrigins,secureCookies=true,clock=()=>new Date(),onError=()=>{}}={}) {
 if(!db||!Array.isArray(allowedOrigins)||!allowedOrigins.length) throw new TypeError('Database and explicit allowedOrigins are required.');
 const cookieName=secureCookies?'__Host-pharmacy_session':'pharmacy_session';
 const authorize=(method,headers,permissionCode,resourceCheck=null)=>authorizePlatformRequest(db,{
  method,headers,allowedOrigins,cookieName,permissionCode,resourceCheck,requireResourceCheck:resourceCheck!==null,now:clock().toISOString()
 });
 return async function handleFinance({method,path,headers={},body={},query={}}) {
  function checkBranch(branch) {
   if(body.expectedBranchId!==undefined && body.expectedBranchId!==branch.id) {
    throw new PlatformPolicyError(409,'BRANCH_CHANGED','تغيّر الفرع النشط. أعد تحميل الصفحة.');
   }
  }
  function supplierWriter(permission='purchasing.supplier.manage') {
   const context=authorize(method,headers,permission);
   checkBranch(context.branch);
   return context;
  }
  const saleInvoice=/^\/api\/v1\/sales\/([^/]+)\/invoice$/.exec(path);
  const invoiceItem=/^\/api\/v1\/invoices\/([^/]+)$/.exec(path);
  const invoicePayments=/^\/api\/v1\/invoices\/([^/]+)\/payments$/.exec(path);
  const fxApprove=/^\/api\/v1\/finance\/fx-rates\/([^/]+)\/approve$/.exec(path);
  const paymentItem=/^\/api\/v1\/payments\/([^/]+)$/.exec(path);
  const shiftItem=/^\/api\/v1\/cash-shifts\/([^/]+)$/.exec(path);
  const shiftClose=/^\/api\/v1\/cash-shifts\/([^/]+)\/close$/.exec(path);
  const accountItem=/^\/api\/v1\/customer-accounts\/([^/]+)$/.exec(path);
  try {
   if(saleInvoice&&method==='POST') {
    const saleId=decodeURIComponent(saleInvoice[1]);
    const {identity,branch}=authorize(method,headers,'finance.invoice.issue',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId)));
    checkBranch(branch);
    return response(201,{invoice:issueInvoiceForSale(db,{actorUserId:identity.userId,branchId:branch.id,saleId,
      payments:body.payments??[],creditOverrideId:body.creditOverrideId??null,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(invoicePayments&&method==='POST') {
    const invoiceId=decodeURIComponent(invoicePayments[1]);
    const {identity,branch}=authorize(method,headers,'finance.payment.post',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM invoices WHERE id=? AND branch_id=?').get(invoiceId,branchId)));
    return response(201,{payment:postInvoicePayment(db,{...body,actorUserId:identity.userId,branchId:branch.id,invoiceId,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(path==='/api/v1/suppliers'&&method==='GET') {
    const {identity,branch}=authorize(method,headers,'purchasing.supplier.read');
    if(query.directory==='1') {
     const can=permissionCode=>hasPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode});
     return response(200,{branchId:branch.id,canManage:can('purchasing.supplier.manage'),
      canReadInvoices:can('purchasing.invoice.read'),suppliers:listSuppliers(db,{branchId:branch.id,includeInactive:true})});
    }
    return response(200,{suppliers:listSuppliers(db,{branchId:branch.id,includeInactive:query.includeInactive==='true'||query.includeInactive==='1'})});
   }
   if(path==='/api/v1/suppliers'&&method==='POST') {
    const {identity,branch}=supplierWriter();
    return response(201,{supplier:createSupplier(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(path==='/api/v1/purchase-receipts'&&method==='GET') {
    const {identity,branch}=authorize(method,headers,'inventory.read');
    const receipts=db.prepare(`SELECT gr.id,gr.receipt_number AS receiptNumber,gr.received_at AS receivedAt,
      COUNT(l.id) AS lineCount FROM goods_receipts gr JOIN goods_receipt_lines l ON l.receipt_id=gr.id AND l.branch_id=gr.branch_id
      WHERE gr.branch_id=? AND gr.status='posted' AND gr.source_type='supplier'
      AND NOT EXISTS(SELECT 1 FROM supplier_invoices si WHERE si.branch_id=gr.branch_id AND si.goods_receipt_id=gr.id)
      GROUP BY gr.id ORDER BY gr.received_at DESC,gr.receipt_number`).all(branch.id);
    if(query.workspace==='1') {
     assertPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode:'purchasing.invoice.post'});
     const currency=db.prepare('SELECT code,minor_unit_scale AS scale FROM currencies WHERE is_base=1 AND is_active=1').get();
     return response(200,{branchId:branch.id,currency,receipts:receipts.map(r=>({...r,
      totalMinor:String(receiptValue(db,branch.id,r.id,currency.scale))}))});
    }
    return response(200,{receipts});
   }
   if(path==='/api/v1/supplier-returns'&&method==='GET') {
    const {branch}=authorize(method,headers,'purchasing.return.read');
    return response(200,{...(query.workspace==='1'?{branchId:branch.id}:{}),returns:listSupplierReturns(db,{branchId:branch.id,workspace:query.workspace==='1'})});
   }
   if(path==='/api/v1/supplier-returns'&&method==='POST') {
    const {identity,branch}=supplierWriter('purchasing.return.post');
    return response(201,{supplierReturn:postSupplierReturn(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(path==='/api/v1/supplier-payments'&&method==='GET') {
    const {branch}=authorize(method,headers,'purchasing.payment.read');
    return response(200,{...(query.workspace==='1'?{branchId:branch.id}:{}),payments:listSupplierPayments(db,{branchId:branch.id,workspace:query.workspace==='1'})});
   }
   if(path==='/api/v1/supplier-payments'&&method==='POST') {
    const {identity,branch}=supplierWriter('purchasing.payment.post');
    return response(201,{payment:postSupplierPayment(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(path==='/api/v1/purchase-invoices'&&method==='GET') {
    const {branch}=authorize(method,headers,'purchasing.invoice.read');
    if(query.supplierId!==undefined) {
     if(typeof query.supplierId!=='string'||!query.supplierId) throw new TypeError('Invalid supplier.');
     return response(200,{branchId:branch.id,invoices:listSupplierInvoices(db,{branchId:branch.id,supplierId:query.supplierId})});
    }
    return response(200,{...(query.workspace==='1'?{branchId:branch.id}:{}),invoices:listSupplierInvoices(db,{branchId:branch.id})});
   }
   if(path==='/api/v1/purchase-invoices'&&method==='POST') {
    const {identity,branch}=supplierWriter('purchasing.invoice.post');
    return response(201,{invoice:postSupplierInvoice(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   const returnablePrefix='/api/v1/purchase-invoices/',returnableSuffix='/returnable-lines';
   const returnablePath=path.startsWith(returnablePrefix)&&path.endsWith(returnableSuffix)?
    path.slice(returnablePrefix.length,-returnableSuffix.length):'';
   if(returnablePath&&!returnablePath.includes('/')&&method==='GET') {
    const invoiceId=decodeURIComponent(returnablePath);
    const {branch}=authorize(method,headers,'purchasing.return.read',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM supplier_invoices WHERE id=? AND branch_id=?').get(invoiceId,branchId)));
    return response(200,{...(query.workspace==='1'?{branchId:branch.id}:{}),lines:listSupplierReturnableLines(db,{branchId:branch.id,invoiceId})});
   }
   const supplierIdMatch=path.match(/^\/api\/v1\/suppliers\/([^/]+)$/);
   const supplierStatusMatch=path.match(/^\/api\/v1\/suppliers\/([^/]+)\/status$/);
   if(supplierIdMatch&&method==='PATCH') {
    const supplierId=decodeURIComponent(supplierIdMatch[1]);
    const {identity,branch}=supplierWriter();
    return response(200,{supplier:updateSupplier(db,{...body,actorUserId:identity.userId,branchId:branch.id,supplierId,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(supplierStatusMatch&&method==='PATCH') {
    const supplierId=decodeURIComponent(supplierStatusMatch[1]);
    const {identity,branch}=supplierWriter();
    return response(200,{result:setSupplierActive(db,{actorUserId:identity.userId,branchId:branch.id,supplierId,
      isActive:body.isActive===true,idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   const purchaseInvoicePrefix='/api/v1/purchase-invoices/';
   const purchaseInvoiceId=path.startsWith(purchaseInvoicePrefix)?path.slice(purchaseInvoicePrefix.length):'';
   if(purchaseInvoiceId&&!purchaseInvoiceId.includes('/')&&method==='GET') {
    const invoiceId=decodeURIComponent(purchaseInvoiceId);
    const {branch}=authorize(method,headers,'purchasing.invoice.read',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM supplier_invoices WHERE id=? AND branch_id=?').get(invoiceId,branchId)));
    const invoice=getSupplierInvoice(db,{branchId:branch.id,invoiceId});
    return invoice?response(200,{invoice}):response(404,{error:'PURCHASE_INVOICE_NOT_FOUND'});
   }
   if(path==='/api/v1/finance/fx-rates'&&method==='GET') {
    const {branch}=authorize(method,headers,'finance.fx.rate.read');
    return response(200,{rates:listExchangeRates(db,{branchId:branch.id,fromCurrency:body.fromCurrency??null,toCurrency:body.toCurrency??null})});
   }
   if(path==='/api/v1/finance/fx-rates'&&method==='POST') {
    const {identity,branch}=authorize(method,headers,'finance.fx.rate.manage');
    return response(201,{rate:createExchangeRate(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(fxApprove&&method==='POST') {
    const rateId=decodeURIComponent(fxApprove[1]);
    const {identity,branch}=authorize(method,headers,'finance.fx.rate.approve',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM exchange_rates WHERE id=? AND branch_id=?').get(rateId,branchId)));
    return response(200,{rate:approveExchangeRate(db,{actorUserId:identity.userId,branchId:branch.id,rateId,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(paymentItem&&method==='GET') {
    const paymentId=decodeURIComponent(paymentItem[1]);
    const {branch}=authorize(method,headers,'finance.payment.read',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM payments WHERE id=? AND branch_id=?').get(paymentId,branchId)));
    const payment=getPayment(db,{branchId:branch.id,paymentId});
    return payment?response(200,{payment}):response(404,{error:'PAYMENT_NOT_FOUND'});
   }
   if(invoiceItem&&method==='GET') {
    const invoiceId=decodeURIComponent(invoiceItem[1]);
    const {branch}=authorize(method,headers,'finance.invoice.read',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM invoices WHERE id=? AND branch_id=?').get(invoiceId,branchId)));
    const invoice=getInvoice(db,{branchId:branch.id,invoiceId});
    return invoice?response(200,{invoice}):response(404,{error:'INVOICE_NOT_FOUND'});
   }
   if(path==='/api/v1/payment-methods'&&method==='GET') {
    const {identity,branch}=authorize(method,headers,'purchasing.payment.post');
    const methods=db.prepare("SELECT id,code,name,method_type,requires_cash_shift AS requiresCashShift,requires_external_reference AS requiresExternalReference FROM payment_methods WHERE branch_id=? AND is_active=1 AND method_type IN ('cash','bank_transfer') ORDER BY method_type,code").all(branch.id)
      .map(x=>({...x,requiresCashShift:x.requiresCashShift===1,requiresExternalReference:x.requiresExternalReference===1}));
    if(query.workspace==='1') {
     const shifts=db.prepare(`SELECT cs.id,cb.name FROM cash_shifts cs JOIN cashboxes cb
       ON cb.id=cs.cashbox_id AND cb.branch_id=cs.branch_id
       WHERE cs.branch_id=? AND cs.cashier_user_id=? AND cs.status='open'`).all(branch.id,identity.userId);
     return response(200,{branchId:branch.id,paymentMethods:methods,shifts});
    }
    return response(200,{paymentMethods:methods});
   }
   if(path==='/api/v1/payment-methods'&&method==='POST') {
    const {identity,branch}=authorize(method,headers,'payment.method.manage');
    return response(201,{paymentMethod:createPaymentMethod(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(path==='/api/v1/cashboxes'&&method==='POST') {
    const {identity,branch}=authorize(method,headers,'cashbox.manage');
    return response(201,{cashbox:createCashbox(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(path==='/api/v1/cash-shifts'&&method==='GET') {
    const {identity,branch}=authorize(method,headers,'cash.shift.read');
    const boxes=hasPermission(db,{userId:identity.userId,branchId:branch.id,permissionCode:'cash.shift.open'})
      ? db.prepare(`SELECT b.id,b.name,b.currency_code AS currency,c.minor_unit_scale AS scale
          FROM cashboxes b JOIN currencies c ON c.code=b.currency_code AND c.is_active=1
          WHERE b.branch_id=? AND b.is_active=1 AND NOT EXISTS(SELECT 1 FROM cash_shifts s
            WHERE s.cashbox_id=b.id AND s.branch_id=b.branch_id AND s.cashier_user_id=? AND s.status='open')
          ORDER BY b.name,b.id`).all(branch.id,identity.userId) : [];
    const shifts=db.prepare(`SELECT s.id,b.name,b.currency_code AS currency,c.minor_unit_scale AS scale,
      s.opened_at AS openedAt,CAST(s.opening_float_minor AS TEXT) AS opening,
      CAST((SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END),0)
        FROM cash_movements WHERE cash_shift_id=s.id AND branch_id=s.branch_id) AS TEXT) AS expected
      FROM cash_shifts s JOIN cashboxes b ON b.id=s.cashbox_id AND b.branch_id=s.branch_id
      JOIN currencies c ON c.code=b.currency_code
      WHERE s.branch_id=? AND s.cashier_user_id=? AND s.status='open' ORDER BY s.opened_at DESC`)
      .all(branch.id,identity.userId);
    return response(200,{branchId:branch.id,boxes,shifts});
   }
   if(path==='/api/v1/cash-shifts/open'&&method==='POST') {
    const {identity,branch}=authorize(method,headers,'cash.shift.open');
    checkBranch(branch);
    return response(201,{shift:openCashShift(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(shiftClose&&method==='POST') {
    const shiftId=decodeURIComponent(shiftClose[1]);
    const {identity,branch}=authorize(method,headers,'cash.shift.close',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM cash_shifts WHERE id=? AND branch_id=?').get(shiftId,branchId)));
    checkBranch(branch);
    return response(200,{result:closeCashShift(db,{...body,actorUserId:identity.userId,branchId:branch.id,shiftId,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(shiftItem&&method==='GET') {
    const shiftId=decodeURIComponent(shiftItem[1]);
    const {identity,branch}=authorize(method,headers,'cash.shift.read',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM cash_shifts WHERE id=? AND branch_id=?').get(shiftId,branchId)));
    const owner=db.prepare('SELECT cashier_user_id FROM cash_shifts WHERE id=? AND branch_id=?').get(shiftId,branch.id);
    if(owner&&owner.cashier_user_id!==identity.userId) assertPermission(db,{userId:identity.userId,permissionCode:'cash.shift.read.any',branchId:branch.id});
    return response(200,{shift:getCashShift(db,{branchId:branch.id,shiftId})});
   }
   if(path==='/api/v1/customer-accounts'&&method==='POST') {
    const {identity,branch}=authorize(method,headers,'customer.account.manage');
    return response(201,{account:createCustomerAccount(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   if(accountItem&&method==='GET') {
    const accountId=decodeURIComponent(accountItem[1]);
    const {branch}=authorize(method,headers,'customer.account.read',
      ({db:database,branchId})=>Boolean(database.prepare('SELECT 1 FROM customer_accounts WHERE id=? AND branch_id=?').get(accountId,branchId)));
    return response(200,{account:getCustomerAccount(db,{branchId:branch.id,accountId})});
   }
   if(path==='/api/v1/credit-overrides'&&method==='POST') {
    const {identity,branch}=authorize(method,headers,'sales.credit.override');
    return response(201,{override:createCreditOverride(db,{...body,actorUserId:identity.userId,branchId:branch.id,
      idempotencyKey:idempotency(headers),now:clock().toISOString()})});
   }
   return response(404,{error:'NOT_FOUND'});
  } catch(error) { return mapError(error,onError); }
 };
}
