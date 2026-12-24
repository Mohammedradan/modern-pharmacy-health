import { createHash, randomUUID } from 'node:crypto';
import { partnerReturnBadgeLabel } from '../partner/badges.js';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission, hasPermission } from '../services/authorization.js';
import { convertToBase } from '../catalog/quantity.js';
import { resolveProductPrice } from '../catalog/service.js';
import { getLinkedCustomerForUser } from '../customers/accounts.js';
import { getEnabledStorefrontSettings, getStorefrontAvailableBase } from '../storefront/service.js';
import { readStoreSettings } from '../services/settings.js';
import { reserveStockFefoWithinTransaction, releaseStockReservation, releaseStockReservationWithinTransaction } from '../inventory/service.js';
import { getOrderResponsibility, roleLabelFor } from './responsibility.js';
import { readActiveOrderPlan, reservationTtlMsFor } from './plan.js';

export const DEFAULT_RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX = 9_223_372_036_854_775_807n;
const CHANNELS = new Set(['storefront','counter','phone','manual','api']);

export function orderRequiresPrescription(db, orderId) {
  return Boolean(db.prepare('SELECT 1 FROM order_lines WHERE order_id=? AND requires_prescription=1 LIMIT 1').get(orderId));
}

export function canDecideOrder(db, { userId, branchId, order }) {
  if (!order) return false;
  if (order.approval_required === 1) {
    return hasPermission(db, { userId, permissionCode: 'orders.approve', branchId });
  }
  if (!hasPermission(db, { userId, permissionCode: 'orders.review', branchId })) return false;
  // Partner wholesale orders carry no patient prescription on file; the partner
  // catalog itself guarantees the Rx line, so the approval gate alone decides.
  if (!order.partner_profile_id && orderRequiresPrescription(db, order.id)) {
    return hasPermission(db, { userId, permissionCode: 'prescriptions.review', branchId });
  }
  return true;
}

export function assertOrderDecisionPermission(db, { userId, branchId, order }) {
  if (order.approval_required === 1) {
    assertPermission(db, { userId, permissionCode: 'orders.approve', branchId });
    return;
  }
  assertPermission(db, { userId, permissionCode: 'orders.review', branchId });
  if (!order.partner_profile_id && orderRequiresPrescription(db, order.id)) {
    assertPermission(db, { userId, permissionCode: 'prescriptions.review', branchId });
  }
}

/** While a partner inbox row for this order is still pending, the routing
 * decision owns the outcome: internal accept/reject must wait for the partner
 * answer (or the lazy timeout that returns the request to the internal queue). */
function assertNoPendingPartnerDecision(db, orderId) {
  const pending = db.prepare(`SELECT 1 FROM partner_inbound_requests
    WHERE source_type='customer_order' AND source_internal_id=? AND status='pending' LIMIT 1`).get(orderId);
  if (pending) {
    const error = new OrderConflictError('هذا الطلب موجَّه حاليًا إلى صيدلي شريك بانتظار قراره؛ لا يمكن قبوله أو رفضه داخليًا حتى يرد الشريك أو تنتهي مهلة الرد.');
    error.code = 'PARTNER_DECISION_PENDING';
    throw error;
  }
}

export class OrderIdempotencyConflictError extends Error {
  constructor() { super('The order idempotency key was used for a different request.'); this.code='IDEMPOTENCY_CONFLICT'; }
}
export class OrderConflictError extends Error {
  constructor(message='Order state conflicts with this command.') { super(message); this.code='ORDER_CONFLICT'; }
}

function iso(value,name='timestamp') {
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value))) throw new TypeError(name+' must be ISO-8601.');
  if(new Date(value).toISOString()!==value) throw new TypeError(name+' must be normalized UTC ISO-8601.');
  return value;
}
function text(value,name,max=256) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new TypeError(name+' is required and must not exceed '+max+' characters.');
  return value.trim();
}
function optionalText(value,name,max=256) {
  if(value===undefined||value===null||value==='') return null;
  return text(value,name,max);
}
function positive(value,name) {
  const n=typeof value==='bigint'?value:(typeof value==='string'&&/^\d+$/.test(value)?BigInt(value):
    (typeof value==='number'&&Number.isSafeInteger(value)?BigInt(value):0n));
  if(n<=0n||n>MAX) throw new RangeError(name+' must be a positive SQLite integer.');
  return n;
}
function canonical(value) {
  if(Array.isArray(value)) return value.map(canonical);
  if(value&&typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
function hash(value) { return createHash('sha256').update(JSON.stringify(canonical(value??{}))).digest('hex'); }
function key(value) {
  if(typeof value!=='string'||value.length<8||value.length>128) throw new TypeError('Idempotency-Key between 8 and 128 characters is required.');
  return value;
}
function commandTx(db,{actorUserId,branchId,operation,idempotencyKey,request,now},work) {
  const commandKey=key(idempotencyKey), requestHash=hash(request);
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing=db.prepare('SELECT request_hash,response_json,expires_at FROM order_command_keys WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .get(branchId,actorUserId,operation,commandKey);
    if(existing&&existing.expires_at>now) {
      if(existing.request_hash!==requestHash) throw new OrderIdempotencyConflictError();
      if(existing.response_json) { const result=JSON.parse(existing.response_json); db.exec('COMMIT'); return result; }
      throw new OrderConflictError('An earlier command with this key is still being completed.');
    }
    if(existing) db.prepare('DELETE FROM order_command_keys WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .run(branchId,actorUserId,operation,commandKey);
    db.prepare('INSERT INTO order_command_keys(id,branch_id,actor_user_id,operation,idempotency_key,request_hash,response_json,created_at,expires_at) VALUES(?,?,?,?,?,?,NULL,?,?)')
      .run(randomUUID(),branchId,actorUserId,operation,commandKey,requestHash,now,new Date(Date.parse(now)+30*86400000).toISOString());
    const result=work();
    db.prepare('UPDATE order_command_keys SET response_json=? WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .run(JSON.stringify(result),branchId,actorUserId,operation,commandKey);
    db.exec('COMMIT');
    return result;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
function beginResumableCommand(db,{actorUserId,branchId,operation,idempotencyKey,request,now}) {
  const commandKey=key(idempotencyKey), requestHash=hash(request);
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing=db.prepare('SELECT request_hash,response_json,expires_at FROM order_command_keys WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .get(branchId,actorUserId,operation,commandKey);
    if(existing&&existing.expires_at>now) {
      if(existing.request_hash!==requestHash) throw new OrderIdempotencyConflictError();
      const replay=existing.response_json?JSON.parse(existing.response_json):null;
      db.exec('COMMIT');
      return { replay, pending:!replay };
    }
    if(existing) db.prepare('DELETE FROM order_command_keys WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .run(branchId,actorUserId,operation,commandKey);
    db.prepare('INSERT INTO order_command_keys(id,branch_id,actor_user_id,operation,idempotency_key,request_hash,response_json,created_at,expires_at) VALUES(?,?,?,?,?,?,NULL,?,?)')
      .run(randomUUID(),branchId,actorUserId,operation,commandKey,requestHash,now,new Date(Date.parse(now)+30*86400000).toISOString());
    db.exec('COMMIT');
    return { replay:null, pending:true };
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
function finishResumableCommand(db,{actorUserId,branchId,operation,idempotencyKey,request,now},work) {
  const commandKey=key(idempotencyKey), requestHash=hash(request);
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing=db.prepare('SELECT request_hash,response_json FROM order_command_keys WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .get(branchId,actorUserId,operation,commandKey);
    if(!existing||existing.request_hash!==requestHash) throw new OrderIdempotencyConflictError();
    if(existing.response_json) { const result=JSON.parse(existing.response_json); db.exec('COMMIT'); return result; }
    const result=work();
    db.prepare('UPDATE order_command_keys SET response_json=? WHERE branch_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?')
      .run(JSON.stringify(result),branchId,actorUserId,operation,commandKey);
    db.exec('COMMIT');
    return result;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
function audit(db,{actorUserId,branchId,action,type,id,after,reason=null,now,requestId=randomUUID()}) {
  appendAuditEvent(db,{actorUserId,branchId,action,entityType:type,entityId:id,after,reason,requestId,occurredAt:now});
}
function orderEvent(db,{orderId,branchId,actorUserId,eventType,fromStatus=null,toStatus=null,reason=null,event={},now}) {
  db.prepare('INSERT INTO order_events(id,order_id,branch_id,event_type,from_status,to_status,reason,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),orderId,branchId,eventType,fromStatus,toStatus,reason,JSON.stringify(event),actorUserId,now);
}
function deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType,fromStatus=null,toStatus=null,note=null,now}) {
  db.prepare('INSERT INTO delivery_events(id,branch_id,fulfillment_id,event_type,from_status,to_status,note,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),branchId,fulfillmentId,eventType,fromStatus,toStatus,note,actorUserId,now);
}
function normalizePhone(value,defaultCountryCode='+967') {
  if(value===undefined||value===null||value==='') return {display:null,normalized:null};
  const display=text(value,'phone',40);
  let compact=display.replace(/[()\s.-]/g,'');
  if(compact.startsWith('00')) compact='+'+compact.slice(2);
  if(!compact.startsWith('+')) {
    const digits=compact.replace(/\D/g,'');
    if(digits.startsWith('0')) compact=defaultCountryCode+digits.slice(1);
    else if(digits.length===9) compact=defaultCountryCode+digits;
    else compact='+'+digits;
  }
  if(!/^\+[1-9]\d{7,14}$/.test(compact)) throw new TypeError('Phone must be a valid international or supported local number.');
  return {display,normalized:compact};
}
function linkCustomerToBranch(db,{customerId,branchId,actorUserId,now}) {
  const result=db.prepare('INSERT OR IGNORE INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by) VALUES(?,?,?,?)')
    .run(customerId,branchId,now,actorUserId);
  return result.changes===1;
}
function sourceAccess({db,branchId,sourceType,sourceId,action}) {
  if(sourceType!=='order') return false;
  const order=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(sourceId,branchId);
  if(!order) return false;
  return action==='create' ? order.status==='under_review' : true;
}
function childKey(value,suffix) {
  return createHash('sha256').update(value+':'+suffix).digest('hex');
}
function activeReservation(db,branchId,orderId) {
  const row=db.prepare("SELECT id,status,expires_at FROM stock_reservations WHERE branch_id=? AND source_type='order' AND source_id=? AND status='active'")
    .get(branchId,orderId);
  if(!row) return null;
  const lines=db.prepare('SELECT product_id,batch_id,location_id,CAST(quantity_base AS TEXT) AS quantity_base FROM stock_reservation_lines WHERE reservation_id=? ORDER BY id')
    .all(row.id).map(x=>({...x,quantityBase:String(x.quantity_base)}));
  return {id:row.id,status:row.status,expiresAt:row.expires_at,allocations:lines};
}
function settledSale(db,branchId,orderId) {
  return db.prepare("SELECT s.id FROM sales s JOIN sale_issues si ON si.sale_id=s.id AND si.branch_id=s.branch_id AND si.status='posted' JOIN invoices i ON i.sale_id=s.id AND i.branch_id=s.branch_id AND i.status='issued' AND i.settlement_status IN ('paid','credit') WHERE s.branch_id=? AND s.source_order_id=? AND s.status='posted'")
    .get(branchId,orderId);
}
function requireActiveOrderReservation(db,branchId,orderId,at) {
  const sale=settledSale(db,branchId,orderId);
  if(sale) return {id:null,status:'consumed',saleId:sale.id};
  throw new OrderConflictError('An invoiced and settled posted sale is required before fulfillment handover.');
}
function orderLinesForReservation(db,orderId) {
  const stmt=db.prepare('SELECT product_id,base_quantity FROM order_lines WHERE order_id=? ORDER BY line_no');
  stmt.setReadBigInts(true);
  return stmt.all(orderId).map(row=>({productId:row.product_id,quantityBase:String(row.base_quantity)}));
}

export function createCustomer(db,{actorUserId,branchId,displayName,phone=null,email=null,defaultCountryCode='+967',
  idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),name=text(displayName,'displayName',160),contact=normalizePhone(phone,defaultCountryCode);
  const mail=optionalText(email,'email',254);
  return commandTx(db,{actorUserId,branchId,operation:'customer.create',idempotencyKey,
    request:{displayName:name,phone:contact.normalized,email:mail},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'orders.create',branchId});
    if(contact.normalized) {
      const existing=db.prepare('SELECT id,display_name,phone_display,phone_normalized,email FROM customers WHERE phone_normalized=? AND is_active=1')
        .get(contact.normalized);
      if(existing) {
        if(linkCustomerToBranch(db,{customerId:existing.id,branchId,actorUserId,now:at})) {
          audit(db,{actorUserId,branchId,action:'customer.branch_linked',type:'customer',id:existing.id,after:{branchId},now:at});
        }
        return {id:existing.id,displayName:existing.display_name,phone:existing.phone_display,phoneNormalized:existing.phone_normalized,email:existing.email,duplicate:true};
      }
    }
    const id=randomUUID();
    db.prepare('INSERT INTO customers(id,display_name,phone_display,phone_normalized,email,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,name,contact.display,contact.normalized,mail,actorUserId,at,at);
    linkCustomerToBranch(db,{customerId:id,branchId,actorUserId,now:at});
    audit(db,{actorUserId,branchId,action:'customer.created',type:'customer',id,after:{displayName:name,phoneNormalized:contact.normalized},now:at});
    return {id,displayName:name,phone:contact.display,phoneNormalized:contact.normalized,email:mail,duplicate:false};
  });
}

export function createCustomerAddress(db,{actorUserId,branchId,customerId,label=null,contactName,contactPhone,addressText,city=null,
  deliveryNotes=null,isDefault=false,idempotencyKey,now=new Date().toISOString(),defaultCountryCode='+967'}) {
  const at=iso(now),name=text(contactName,'contactName',160),phone=normalizePhone(contactPhone,defaultCountryCode);
  if(!phone.normalized) throw new TypeError('contactPhone is required for a saved address.');
  const address=text(addressText,'addressText',1000);
  if(typeof isDefault!=='boolean') throw new TypeError('isDefault must be boolean.');
  return commandTx(db,{actorUserId,branchId,operation:'customer.address.create',idempotencyKey,
    request:{customerId,label,contactName:name,phone:phone.normalized,addressText:address,city,deliveryNotes,isDefault},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'orders.create',branchId});
    const customer=db.prepare('SELECT c.id FROM customers c JOIN customer_branch_access a ON a.customer_id=c.id AND a.branch_id=? WHERE c.id=? AND c.is_active=1').get(branchId,customerId);
    if(!customer) throw new OrderConflictError('Customer is unavailable.');
    if(isDefault) {
      const previousDefaults=db.prepare('SELECT id FROM customer_addresses WHERE customer_id=? AND is_active=1 AND is_default=1').all(customerId);
      db.prepare('UPDATE customer_addresses SET is_default=0,updated_at=? WHERE customer_id=? AND is_active=1').run(at,customerId);
      for(const previous of previousDefaults) audit(db,{actorUserId,branchId,action:'customer.address.default_cleared',
        type:'customer_address',id:previous.id,after:{isDefault:false},now:at});
    }
    const id=randomUUID();
    db.prepare('INSERT INTO customer_addresses(id,customer_id,label,contact_name,contact_phone,address_text,city,delivery_notes,is_default,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,customerId,optionalText(label,'label',80),name,phone.display??phone.normalized,address,optionalText(city,'city',120),
        optionalText(deliveryNotes,'deliveryNotes',500),isDefault?1:0,at,at);
    audit(db,{actorUserId,branchId,action:'customer.address.created',type:'customer_address',id,after:{customerId,isDefault},now:at});
    return {id,customerId,label,contactName:name,contactPhone:phone.display??phone.normalized,addressText:address,city,deliveryNotes,isDefault};
  });
}

export function listCustomerAddresses(db,{branchId,customerId}) {
  if(!db.prepare('SELECT 1 FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(customerId,branchId)) return null;
  return db.prepare('SELECT id,label,contact_name AS contactName,contact_phone AS contactPhone,address_text AS addressText,city,delivery_notes AS deliveryNotes,is_default AS isDefault FROM customer_addresses WHERE customer_id=? AND is_active=1 ORDER BY is_default DESC,created_at DESC,id LIMIT 100')
    .all(customerId).map(row=>({...row,isDefault:row.isDefault===1}));
}

export function createOrder(db,{actorUserId,branchId,channel='manual',customerId=null,deliveryMethod='pickup',
  currencyCode='YER',contactName,contactPhone,deliveryAddress=null,deliveryNotes=null,externalReference=null,lines,
  idempotencyKey,now=new Date().toISOString(),defaultCountryCode='+967',customerSelfService=false,expectedReview,
  partnerProfileId=null,frozenLinePrices=null,reservationTtlMs=null}) {
  // The reservation window comes from the approved order plan unless a caller
  // (demo/seed scripts) passes an explicit value.
  const planState=readActiveOrderPlan(db);
  const ttl=Number(reservationTtlMs ?? reservationTtlMsFor(planState.plan));
  if(!Number.isSafeInteger(ttl)||ttl<60_000||ttl>DEFAULT_RESERVATION_TTL_MS) throw new RangeError('Reservation TTL must be between one minute and 24 hours.');
  const selfService = customerSelfService === true;
  if (customerSelfService !== false && typeof customerSelfService !== 'boolean') throw new TypeError('customerSelfService must be a boolean.');
  const partnerPurchase = partnerProfileId !== null && partnerProfileId !== undefined;
  if (partnerPurchase && (typeof partnerProfileId !== 'string' || !(frozenLinePrices instanceof Map))) {
    throw new TypeError('partnerProfileId and frozenLinePrices are required for partner wholesale orders.');
  }
  if (partnerPurchase && selfService) throw new TypeError('An order cannot be both customer self-service and partner wholesale.');
  if (partnerPurchase) channel = 'api';
  if (selfService) {
    const linked = getLinkedCustomerForUser(db, { userId: actorUserId });
    const settings = getEnabledStorefrontSettings(db, branchId);
    if (!linked || !settings) throw new OrderConflictError('Customer account or storefront is unavailable.');
    customerId = linked.id;
    currencyCode = settings.currencyCode;
    contactName = linked.displayName;
    contactPhone = linked.phone;
    channel = 'storefront';
    if ((deliveryMethod === 'pickup' && settings.allowPickup !== 1) ||
        (deliveryMethod === 'delivery' && settings.allowDelivery !== 1)) {
      throw new OrderConflictError('This fulfillment method is not available for the selected storefront.');
    }
  }
  const at=iso(now),name=text(contactName,'contactName',160),phone=normalizePhone(contactPhone,defaultCountryCode);
  if(!phone.normalized) throw new TypeError('contactPhone is required for an order.');
  if(!CHANNELS.has(channel)) throw new TypeError('Invalid order channel.');
  if(!['pickup','delivery'].includes(deliveryMethod)) throw new TypeError('Invalid delivery method.');
  const address=optionalText(deliveryAddress,'deliveryAddress',1000);
  if(deliveryMethod==='delivery'&&!address) throw new TypeError('deliveryAddress is required for delivery orders.');
  if(!Array.isArray(lines)||!lines.length||lines.length>100) throw new TypeError('Between 1 and 100 order lines are required.');
  const normalizedLines=lines.map(line=>({
    productId:text(line.productId,'productId',64),productUnitId:text(line.productUnitId,'productUnitId',64),
    quantityNumerator:positive(line.quantityNumerator,'quantityNumerator').toString(),
    quantityDenominator:positive(line.quantityDenominator??1,'quantityDenominator').toString()
  }));
  return commandTx(db,{actorUserId,branchId,operation:'order.create',idempotencyKey,
    request:{channel,customerId,deliveryMethod,currencyCode,contactName:name,contactPhone:phone.normalized,
      deliveryAddress:address,deliveryNotes,externalReference,lines:normalizedLines,
      ...(partnerPurchase ? {partnerProfileId,frozenLinePrices:[...frozenLinePrices.entries()]} : {}),
      ...(selfService && expectedReview!==undefined ? {expectedReview} : {})},now:at},()=>{
    if (selfService) {
      assertPermission(db,{userId:actorUserId,permissionCode:'customer.self.order'});
      const linked = getLinkedCustomerForUser(db, { userId: actorUserId });
      const settings = getEnabledStorefrontSettings(db, branchId);
      if (!linked || linked.id !== customerId || !settings || settings.currencyCode !== currencyCode) {
        throw new OrderConflictError('Customer account or storefront changed before order submission.');
      }
      if ((deliveryMethod === 'pickup' && settings.allowPickup !== 1) ||
          (deliveryMethod === 'delivery' && settings.allowDelivery !== 1)) {
        throw new OrderConflictError('This fulfillment method is not available for the selected storefront.');
      }
      // Store-level intake controls from the admin settings console.
      const storeSettings = readStoreSettings(db);
      if (storeSettings.maintenanceMode) {
        throw new OrderConflictError('الصيدلية في وضع الصيانة حالياً؛ أعد المحاولة لاحقاً.');
      }
      if (!storeSettings.ordersEnabled) {
        throw new OrderConflictError('استقبال الطلبات متوقف مؤقتاً؛ تواصل مع الصيدلية.');
      }
      const access = db.prepare('SELECT 1 FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(customerId,branchId);
      if (!access) {
        db.prepare('INSERT INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by) VALUES(?,?,?,?)')
          .run(customerId,branchId,at,actorUserId);
        audit(db,{actorUserId,branchId,action:'customer.branch.accessed',type:'customer',id:customerId,
          after:{branchId,source:'storefront'},now:at});
      }
    } else if (partnerPurchase) {
      // Partner identity was verified by the partner service immediately before
      // this call; partners never hold branch staff permissions.
      const partner=db.prepare(`SELECT 1 FROM entity_profiles
        WHERE id=? AND category_code='partner_pharmacist' AND status='approved'`).get(partnerProfileId);
      if(!partner) throw new OrderConflictError('Partner pharmacist is unavailable or not approved.');
      if(!customerId) throw new OrderConflictError('A dedicated partner customer record is required.');
    } else {
      assertPermission(db,{userId:actorUserId,permissionCode:'orders.create',branchId});
    }
    const currency=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE code=? AND is_active=1').get(currencyCode);
    if(!currency) throw new TypeError('An active order currency is required.');
    if(customerId&&!db.prepare('SELECT 1 FROM customers c JOIN customer_branch_access a ON a.customer_id=c.id AND a.branch_id=? WHERE c.id=? AND c.is_active=1').get(branchId,customerId)) throw new OrderConflictError('Customer is unavailable to this branch.');
    db.prepare("INSERT OR IGNORE INTO document_sequences(branch_id,document_type,prefix,current_value,updated_at) VALUES(?,'order','ORD',0,?)")
      .run(branchId,at);
    const sequence=db.prepare("UPDATE document_sequences SET current_value=current_value+1,updated_at=? WHERE branch_id=? AND document_type='order' RETURNING prefix,current_value")
      .get(at,branchId);
    const orderNumber=sequence.prefix+'-'+String(sequence.current_value).padStart(6,'0');
    const orderId=randomUUID();
    // Storefront delivery orders carry the configured delivery fee; tax is
    // finalized once the line subtotal is known (see below).
    // Partner wholesale orders always require management approval regardless of policy.
    const storePolicySettings = readStoreSettings(db);
    // Same snapshot decides the requirement and is frozen on the order, so an
    // open order always reports the plan version that actually decided it.
    const approvalRequired = partnerPurchase
      ? 1
      : (planState.plan.orderApprovalPolicy === 'auto_standard' ? 0 : 1);
    const storeCheckout = selfService ? storePolicySettings : null;
    const deliveryFeeMinor = storeCheckout && deliveryMethod==='delivery'
      ? BigInt(storeCheckout.deliveryFeeMinor) : 0n;
    if (deliveryFeeMinor > MAX) throw new RangeError('Delivery fee exceeds SQLite integer range.');
    db.prepare('INSERT INTO orders(id,branch_id,order_number,channel,external_reference,customer_id,partner_profile_id,status,approval_required,plan_version,delivery_method,currency_code,contact_name,contact_phone,delivery_address,delivery_notes,delivery_fee_minor,tax_minor,submitted_at,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(orderId,branchId,orderNumber,channel,optionalText(externalReference,'externalReference',160),customerId,
        partnerPurchase?partnerProfileId:null,'submitted',approvalRequired,planState.version,deliveryMethod,
        currencyCode,name,phone.display??phone.normalized,address,optionalText(deliveryNotes,'deliveryNotes',500),
        deliveryFeeMinor,0n,at,actorUserId,actorUserId,at,at);
    const insertLine=db.prepare('INSERT INTO order_lines(id,order_id,branch_id,line_no,product_id,product_unit_id,unit_version_no,conversion_numerator,conversion_denominator,entered_quantity_numerator,entered_quantity_denominator,base_quantity,sku_snapshot,product_name_snapshot,requires_prescription,quoted_unit_price_minor,currency_code,price_source,quoted_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const savedLines=[];
    const requestedBaseByProduct = new Map();
    let lineSubtotalMinor = 0n;
    for(let index=0;index<normalizedLines.length;index++) {
      const line=normalizedLines[index];
      const product=db.prepare('SELECT p.id,p.sku,p.name,p.is_active,p.requires_prescription,pu.id AS product_unit_id,pu.version_no,CAST(pu.to_base_numerator AS TEXT) AS to_base_numerator,CAST(pu.to_base_denominator AS TEXT) AS to_base_denominator,pu.can_sell,pu.valid_from,pu.valid_to,u.precision_policy,u.is_active AS unit_active FROM products p JOIN product_units pu ON pu.product_id=p.id JOIN units u ON u.id=pu.unit_id WHERE p.id=? AND pu.id=?')
        .get(line.productId,line.productUnitId);
      if(!product||product.is_active!==1||product.unit_active!==1||product.can_sell!==1||
        product.valid_from>at||(product.valid_to!==null&&product.valid_to<=at)) throw new OrderConflictError('Product or sellable unit is unavailable.');
      if (selfService && !db.prepare('SELECT 1 FROM branch_storefront_products WHERE branch_id=? AND product_id=? AND is_visible=1').get(branchId,line.productId)) {
        throw new OrderConflictError('A requested product is no longer published in this storefront.');
      }
      const base=convertToBase({quantityNumerator:line.quantityNumerator,quantityDenominator:line.quantityDenominator,
        conversionNumerator:product.to_base_numerator,conversionDenominator:product.to_base_denominator,precisionPolicy:product.precision_policy});
      if (selfService) requestedBaseByProduct.set(line.productId,(requestedBaseByProduct.get(line.productId)??0n)+base);
      const price=partnerPurchase
        ? frozenLinePrices.get(line.productId+':'+line.productUnitId) ?? null
        : resolveProductPrice(db,{branchId,productId:line.productId,productUnitId:line.productUnitId,currencyCode,at});
      if (partnerPurchase && !price) throw new OrderConflictError('A requested product has no frozen wholesale price.');
      if (selfService && !price) throw new OrderConflictError('A requested product has no current storefront price.');
      const amount=price?BigInt(price.amountMinor):null;
      if(amount!==null&&amount>MAX) throw new RangeError('Quoted price exceeds SQLite integer range.');
      insertLine.run(randomUUID(),orderId,branchId,index+1,line.productId,line.productUnitId,product.version_no,
        BigInt(product.to_base_numerator),BigInt(product.to_base_denominator),BigInt(line.quantityNumerator),BigInt(line.quantityDenominator),
        base,product.sku,product.name,product.requires_prescription,amount,currencyCode,price?.source??null,price?at:null,at);
      savedLines.push({productId:line.productId,productUnitId:line.productUnitId,baseQuantity:String(base),
        quotedUnitPriceMinor:amount===null?null:amount.toString(),priceSource:price?.source??null,
        requiresPrescription:product.requires_prescription===1});
      if (selfService && amount !== null) {
        const qtyNum = BigInt(line.quantityNumerator), qtyDen = BigInt(line.quantityDenominator);
        lineSubtotalMinor += (amount * qtyNum + qtyDen / 2n) / qtyDen;
      }
    }
    let taxMinor = 0n;
    if (selfService) {
      if (storeCheckout.minimumOrderMinor > 0 && lineSubtotalMinor < BigInt(storeCheckout.minimumOrderMinor)) {
        throw new OrderConflictError('إجمالي الطلب أقل من الحد الأدنى المسموح للطلب من المتجر.');
      }
      if (storeCheckout.taxRateBp > 0) {
        taxMinor = (lineSubtotalMinor * BigInt(storeCheckout.taxRateBp) + 5000n) / 10000n;
        if (taxMinor > 0n) db.prepare('UPDATE orders SET tax_minor=? WHERE id=?').run(taxMinor, orderId);
      }
      // Compare inside the same write transaction, after replay lookup. A review
      // is a precondition only: all amounts and ownership still come from the DB.
      if (expectedReview !== undefined) {
        const actual = {customerId,currencyCode,minorUnitScale:currency.minor_unit_scale,
          taxMinor:String(taxMinor),deliveryFeeMinor:String(deliveryFeeMinor),
          lines:savedLines.map(({productId,productUnitId,baseQuantity,quotedUnitPriceMinor,requiresPrescription}) =>
            ({productId,productUnitId,baseQuantity,quotedUnitPriceMinor,requiresPrescription}))};
        if (hash(expectedReview)!==hash(actual)) throw new OrderConflictError('Storefront review changed.');
      }
      for (const [productId, requestedBase] of requestedBaseByProduct) {
        if (getStorefrontAvailableBase(db,branchId,productId,at) < requestedBase) {
          const willAutoAccept = approvalRequired === 0 && !savedLines.some(line => line.requiresPrescription);
          if (!willAutoAccept) {
            throw new OrderConflictError('Insufficient available stock for one or more storefront products.');
          }
        }
      }
    }
    const hasPrescriptionLine = savedLines.some(line => line.requiresPrescription);
    orderEvent(db,{orderId,branchId,actorUserId,eventType:'submitted',toStatus:'submitted',
      event:{channel,deliveryMethod,lineCount:savedLines.length,approvalRequired:approvalRequired===1,
        requiresPrescription:hasPrescriptionLine,planVersion:planState.version,
        ...(partnerPurchase ? {partnerProfileId,pricing:'wholesale'} : {})},now:at});
    audit(db,{actorUserId,branchId,action:'order.submitted',type:'order',id:orderId,
      after:{orderNumber,status:'submitted',approvalRequired:approvalRequired===1,
        requiresPrescription:hasPrescriptionLine,lineCount:savedLines.length,
        ...(partnerPurchase ? {partnerProfileId,pricing:'wholesale'} : {})},now:at});
    if (approvalRequired === 0 && !hasPrescriptionLine) {
      const reservationLines = orderLinesForReservation(db, orderId);
      const reservation = reserveStockFefoWithinTransaction(db, {
        actorUserId, branchId, sourceType: 'order', sourceId: orderId, lines: reservationLines,
        expiresAt: new Date(Date.parse(at) + ttl).toISOString(), now: at,
        skipPermissionCheck: true,
        assertSourceAccess: ({ db: database, branchId: bId, sourceType, sourceId, action }) =>
          action === 'create' && sourceType === 'order' &&
          Boolean(database.prepare('SELECT 1 FROM orders WHERE id=? AND branch_id=?').get(sourceId, bId))
      });
      db.prepare("UPDATE orders SET status='accepted',accepted_at=?,updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
        .run(at, actorUserId, at, orderId, branchId);
      const fulfillmentId = randomUUID();
      db.prepare('INSERT INTO fulfillments(id,branch_id,order_id,revision_no,status,delivery_method,created_by,created_at,updated_at) VALUES(?,?,?,1,?,?,?,?,?)')
        .run(fulfillmentId, branchId, orderId, 'pending', deliveryMethod, actorUserId, at, at);
      orderEvent(db, { orderId, branchId, actorUserId, eventType: 'accepted', fromStatus: 'submitted', toStatus: 'accepted',
        event: { reservationId: reservation.id, fulfillmentId, autoAccepted: true }, now: at });
      audit(db, { actorUserId, branchId, action: 'order.accepted', type: 'order', id: orderId,
        after: { reservationId: reservation.id, fulfillmentId, autoAccepted: true }, now: at });
      return { id: orderId, branchId, orderNumber, status: 'accepted', approvalRequired: false,
        deliveryMethod, currencyCode, lines: savedLines, submittedAt: at,
        deliveryFeeMinor: String(deliveryFeeMinor), taxMinor: String(taxMinor),
        reservation, fulfillmentId };
    }
    db.prepare("UPDATE orders SET status='under_review',reviewed_at=?,updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
      .run(at, actorUserId, at, orderId, branchId);
    orderEvent(db, { orderId, branchId, actorUserId, eventType: 'under_review', fromStatus: 'submitted', toStatus: 'under_review',
      event: { approvalRequired: approvalRequired === 1, requiresPrescription: hasPrescriptionLine }, now: at });
    audit(db, { actorUserId, branchId, action: 'order.under_review', type: 'order', id: orderId,
      after: { fromStatus: 'submitted', toStatus: 'under_review',
        approvalRequired: approvalRequired === 1, requiresPrescription: hasPrescriptionLine }, now: at });
    return { id: orderId, branchId, orderNumber, status: 'under_review',
      approvalRequired: approvalRequired === 1, deliveryMethod, currencyCode, lines: savedLines,
      submittedAt: at, deliveryFeeMinor: String(deliveryFeeMinor), taxMinor: String(taxMinor),
      ...(partnerPurchase ? { partnerProfileId } : {}) };
  });
}

export function createStorefrontOrder(db, {
  actorUserId, branchId, deliveryMethod, deliveryAddress = null,
  deliveryNotes = null, lines, expectedReview, idempotencyKey, now = new Date().toISOString(),
  reservationTtlMs = null
}) {
  return createOrder(db, {
    actorUserId, branchId, channel: 'storefront', deliveryMethod,
    deliveryAddress, deliveryNotes, lines, idempotencyKey, now,
    customerSelfService: true, expectedReview, reservationTtlMs
  });
}

export function listOrders(db,{branchId,limit=50,status=null}={}) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>100) throw new RangeError('limit must be between 1 and 100.');
  if(status!==null&&!['submitted','under_review','accepted','preparing','ready','dispatched','delivered','rejected','cancelled','delivery_failed','needs_revalidation'].includes(status)) throw new TypeError('Invalid order status filter.');
  return db.prepare('SELECT id,order_number AS orderNumber,channel,customer_id AS customerId,status,approval_required AS approvalRequiredRaw,plan_version AS planVersion,delivery_method AS deliveryMethod,currency_code AS currencyCode,contact_name AS contactName,contact_phone AS contactPhone,partner_return_badge AS returnBadgeCode,submitted_at AS submittedAt,updated_at AS updatedAt FROM orders WHERE branch_id=? AND (? IS NULL OR status=?) ORDER BY submitted_at DESC,id DESC LIMIT ?')
    .all(branchId,status,status,limit)
    .map(({returnBadgeCode,approvalRequiredRaw,...row})=>({...row,approvalRequired:approvalRequiredRaw===1,partnerReturnBadge:partnerReturnBadgeLabel(returnBadgeCode)}));
}
export function getOrder(db,{branchId,orderId,workspace=false,viewerUserId=null,now=new Date().toISOString()}) {
  const order=db.prepare('SELECT * FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
  if(!order) return null;
  const lineStmt=db.prepare('SELECT id,line_no AS lineNo,product_id AS productId,product_unit_id AS productUnitId,unit_version_no AS unitVersionNo,CAST(conversion_numerator AS TEXT) AS conversionNumerator,CAST(conversion_denominator AS TEXT) AS conversionDenominator,CAST(entered_quantity_numerator AS TEXT) AS enteredQuantityNumerator,CAST(entered_quantity_denominator AS TEXT) AS enteredQuantityDenominator,CAST(base_quantity AS TEXT) AS baseQuantity,sku_snapshot AS sku,product_name_snapshot AS name,CAST(quoted_unit_price_minor AS TEXT) AS quotedUnitPriceMinor,requires_prescription AS requiresPrescription,currency_code AS currencyCode,price_source AS priceSource,quoted_at AS quotedAt FROM order_lines WHERE order_id=? ORDER BY line_no');
  const lines=lineStmt.all(orderId).map(line=>({...line,requiresPrescription:line.requiresPrescription===1}));
  const rawEvents=db.prepare('SELECT event_type AS eventType,from_status AS fromStatus,to_status AS toStatus,reason,event_json AS event,actor_user_id AS actorUserId,u.display_name AS actorName,occurred_at AS occurredAt FROM order_events oe LEFT JOIN users u ON u.id=oe.actor_user_id WHERE oe.order_id=? AND oe.branch_id=? ORDER BY oe.occurred_at,oe.id').all(orderId,branchId);
  const roleByActor=new Map();
  const events=rawEvents.map(ev=>{
    if(!ev.actorUserId) return {...ev,actorName:ev.actorName??null,actorRoleLabel:null};
    if(!roleByActor.has(ev.actorUserId)) {
      const roles=db.prepare('SELECT r.code,r.name FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.is_active=1 WHERE ur.user_id=? AND (ur.branch_id=? OR ur.branch_id IS NULL)').all(ev.actorUserId,branchId);
      const order=['branch_manager','pharmacist','cashier','inventory_officer','accountant','courier','support_agent','owner','customer'];
      let chosen=null;
      for(const r of roles) {
        const idx=order.indexOf(r.code);
        const rank=idx===-1?50:idx;
        if(!chosen||rank<chosen.rank) chosen={rank,label:roleLabelFor(r.code,r.name)};
      }
      roleByActor.set(ev.actorUserId,chosen?chosen.label:'موظف');
    }
    return {...ev,actorName:ev.actorName??null,actorRoleLabel:roleByActor.get(ev.actorUserId)};
  });
  const fulfillment=db.prepare(`SELECT f.id,f.status,f.delivery_method AS deliveryMethod,
    f.dispatched_at AS dispatchedAt,f.delivered_at AS deliveredAt,
    ca.courier_user_id AS courierUserId,u.display_name AS courierName
    FROM fulfillments f
    LEFT JOIN courier_assignments ca ON ca.fulfillment_id=f.id AND ca.branch_id=f.branch_id AND ca.revoked_at IS NULL
    LEFT JOIN users u ON u.id=ca.courier_user_id
    WHERE f.order_id=? ORDER BY f.revision_no DESC LIMIT 1`).get(orderId)??null;
  if(workspace) {
    const hold=db.prepare(`SELECT status,expires_at AS expiresAt FROM stock_reservations
      WHERE branch_id=? AND source_type='order' AND source_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1`)
      .get(branchId,orderId)??null;
    if(hold?.status==='active' && hold.expiresAt<=now) hold.status='expired';
    const units=db.prepare(`SELECT ol.id,u.name FROM order_lines ol JOIN product_units pu ON pu.id=ol.product_unit_id
      JOIN units u ON u.id=pu.unit_id WHERE ol.order_id=? AND ol.branch_id=?`).all(orderId,branchId);
    const names=new Map(units.map(u=>[u.id,u.name]));
    const scale=db.prepare('SELECT minor_unit_scale AS scale FROM currencies WHERE code=?').get(order.currency_code).scale;
    const sale=db.prepare(`SELECT s.id,s.sale_number AS saleNumber,s.status AS saleStatus,
      i.id AS invoiceId,i.status AS invoiceStatus,i.settlement_status AS settlementStatus
      FROM sales s LEFT JOIN invoices i ON i.sale_id=s.id AND i.branch_id=s.branch_id
      WHERE s.branch_id=? AND s.source_order_id=? ORDER BY s.created_at DESC,s.id DESC LIMIT 1`)
      .get(branchId,orderId)??null;
    const handoverReady=Boolean(settledSale(db,branchId,orderId));
    const responsibility=getOrderResponsibility(db,{branchId,orderId,order,fulfillment,sale,handoverReady});
    const canDecide=viewerUserId?canDecideOrder(db,{userId:viewerUserId,branchId,order}):undefined;
    const partnerRouting=db.prepare(`SELECT status,expires_at AS expiresAt,decided_at AS decidedAt,decision_reason AS decisionReason
      FROM partner_inbound_requests
      WHERE source_type='customer_order' AND source_internal_id=? AND source_branch_id=?
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(orderId,branchId)??null;
    return {...order,approvalRequired:order.approval_required===1,planVersion:order.plan_version,
      ...(canDecide===undefined?{}:{canDecide}),
      partnerReturnBadge:partnerReturnBadgeLabel(order.partner_return_badge),
      partnerRouting:partnerRouting?{...partnerRouting,decidedAt:partnerRouting.decidedAt??null,decisionReason:partnerRouting.decisionReason??null}:null,
      responsibility,
      lines:lines.map(l=>({...l,unit:names.get(l.id)})),events,fulfillment,hold,scale,sale,
      handoverReady};
  }
  const responsibility=getOrderResponsibility(db,{branchId,orderId,order,fulfillment,sale:null,handoverReady:undefined});
  return {...order,approvalRequired:order.approval_required===1,planVersion:order.plan_version,
    partnerReturnBadge:partnerReturnBadgeLabel(order.partner_return_badge),responsibility,lines,events,fulfillment};
}
function simpleTransition(db,{actorUserId,branchId,orderId,idempotencyKey,now,operation,toStatus,fromStatuses,permissionCode,reason=null}) {
  const at=iso(now);
  return commandTx(db,{actorUserId,branchId,operation,idempotencyKey,request:{orderId,toStatus,reason},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode,branchId});
    const order=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
    if(!order) throw new OrderConflictError('Order is unavailable.');
    if(order.status===toStatus) return {id:orderId,status:toStatus,changed:false};
    if(!fromStatuses.includes(order.status)) throw new OrderConflictError('Order cannot move from '+order.status+' to '+toStatus+'.');
    db.prepare('UPDATE orders SET status=?,reviewed_at=CASE WHEN ?=1 THEN ? ELSE reviewed_at END,updated_by=?,updated_at=? WHERE id=? AND branch_id=?')
      .run(toStatus,toStatus==='under_review'?1:0,at,actorUserId,at,orderId,branchId);
    orderEvent(db,{orderId,branchId,actorUserId,eventType:toStatus,fromStatus:order.status,toStatus,reason,event:{},now:at});
    audit(db,{actorUserId,branchId,action:'order.'+toStatus,type:'order',id:orderId,after:{fromStatus:order.status,toStatus,reason},now:at});
    return {id:orderId,status:toStatus,changed:true};
  });
}
export function reviewOrder(db,input) {
  return simpleTransition(db,{...input,operation:'order.review',toStatus:'under_review',fromStatuses:['submitted'],permissionCode:'orders.review'});
}
export function rejectOrder(db,{actorUserId,branchId,orderId,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=text(reason,'reason',500);
  return commandTx(db,{actorUserId,branchId,operation:'order.reject',idempotencyKey,
    request:{orderId,toStatus:'rejected',reason:why},now:at},()=>{
    const order=db.prepare('SELECT id,status,approval_required,partner_profile_id FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
    if(!order) {
      if(!hasPermission(db,{userId:actorUserId,permissionCode:'orders.review',branchId}) &&
         !hasPermission(db,{userId:actorUserId,permissionCode:'orders.approve',branchId})) {
        assertPermission(db,{userId:actorUserId,permissionCode:'orders.approve',branchId});
      }
      throw new OrderConflictError('Order is unavailable.');
    }
    assertOrderDecisionPermission(db,{userId:actorUserId,branchId,order});
    assertNoPendingPartnerDecision(db,orderId);
    if(order.status==='rejected') return {id:orderId,status:'rejected',changed:false};
    if(order.status!=='under_review') throw new OrderConflictError('Order cannot move from '+order.status+' to rejected.');
    // Defensively release any stray active reservation inside the same transaction.
    const activeReservation=db.prepare("SELECT id FROM stock_reservations WHERE branch_id=? AND source_type='order' AND source_id=? AND status='active'")
      .get(branchId,orderId);
    let releasedReservationId=null;
    if(activeReservation) {
      const released=releaseStockReservationWithinTransaction(db,{
        actorUserId,branchId,reservationId:activeReservation.id,
        assertSourceAccess:sourceAccess,skipPermissionCheck:true,now:at
      });
      if(released.changed) releasedReservationId=released.id;
    }
    db.prepare("UPDATE orders SET status='rejected',updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
      .run(actorUserId,at,orderId,branchId);
    const eventMeta=releasedReservationId?{releasedReservationId}:{};
    orderEvent(db,{orderId,branchId,actorUserId,eventType:'rejected',fromStatus:order.status,toStatus:'rejected',reason:why,event:eventMeta,now:at});
    audit(db,{actorUserId,branchId,action:'order.rejected',type:'order',id:orderId,after:{fromStatus:order.status,toStatus:'rejected',reason:why,...eventMeta},now:at});
    // Treatment recovery: a rejected order that came from a treatment request
    // reopens the patient's quote in the same transaction (status checks and
    // append-only triggers allow quoted ← converted_to_order), so nobody stays
    // locked behind a dead order.
    const treatment=db.prepare(`SELECT id FROM treatment_requests
      WHERE order_id=? AND branch_id=? AND status='converted_to_order'`).get(orderId,branchId);
    let reopenedTreatmentId=null;
    if(treatment) {
      const reopened=db.prepare(`UPDATE treatment_requests
        SET status='quoted',approved_at=NULL,converted_at=NULL,updated_at=?
        WHERE id=? AND status='converted_to_order'`).run(at,treatment.id);
      if(reopened.changes===1) {
        reopenedTreatmentId=treatment.id;
        const notice='أعادت الإدارة طلب الشراء الناتج عن طلبك إلى التسعيرة بعد رفضه. السبب: '+why+'. يمكنك إعادة الاعتماد أو مناقشة البدائل هنا.';
        db.prepare(`INSERT INTO treatment_request_messages
          (id,request_id,sender_user_id,sender_role,body,patient_read_at,staff_read_at,created_at)
          VALUES(?,?,?,'system',?,?,?,?)`)
          .run(randomUUID(),treatment.id,actorUserId,notice.slice(0,2000),null,at,at);
        audit(db,{actorUserId,branchId,action:'treatment_request.reopened',type:'treatment_request',id:treatment.id,
          after:{status:'quoted',fromStatus:'converted_to_order',orderStatus:'rejected',reason:why},now:at});
      }
    }
    return {id:orderId,status:'rejected',changed:true,...eventMeta,
      ...(reopenedTreatmentId?{treatmentRequestId:reopenedTreatmentId,treatmentStatus:'quoted'}:{})};
  });
}
export function revalidateOrder(db,{actorUserId,branchId,orderId,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=text(reason,'reason',500),request={orderId,reason:why};
  assertPermission(db,{userId:actorUserId,permissionCode:'orders.review',branchId});
  const begun=beginResumableCommand(db,{actorUserId,branchId,operation:'order.revalidate',idempotencyKey,request,now:at});
  if(begun.replay) return begun.replay;
  const before=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
  if(!before) throw new OrderConflictError('Order is unavailable.');
  if(before.status==='delivery_failed'||before.status==='dispatched') {
    const reservation=db.prepare("SELECT id FROM stock_reservations WHERE branch_id=? AND source_type='order' AND source_id=? AND status='active'").get(branchId,orderId);
    if(reservation) releaseStockReservation(db,{actorUserId,branchId,reservationId:reservation.id,
      idempotencyKey:childKey(idempotencyKey,'failed-delivery-release'),now:at,assertSourceAccess:sourceAccess});
  }
  return finishResumableCommand(db,{actorUserId,branchId,operation:'order.revalidate',idempotencyKey,request,now:at},()=>{
    const current=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
    if(!current) throw new OrderConflictError('Order is unavailable.');
    if(current.status==='under_review') return {id:orderId,status:'under_review',changed:false};
    if(current.status==='delivery_failed'||current.status==='dispatched') {
      db.prepare("UPDATE orders SET status='needs_revalidation',updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
        .run(actorUserId,at,orderId,branchId);
      orderEvent(db,{orderId,branchId,actorUserId,eventType:'needs_revalidation',fromStatus:current.status,
        toStatus:'needs_revalidation',reason:why,event:{},now:at});
      const oldFulfillments=db.prepare("SELECT id,status FROM fulfillments WHERE order_id=? AND status IN ('delivery_failed','dispatched')").all(orderId);
      for(const fulfillment of oldFulfillments) {
        db.prepare("UPDATE fulfillments SET status='cancelled',updated_at=? WHERE id=?").run(at,fulfillment.id);
        db.prepare('UPDATE courier_assignments SET revoked_at=?,revoke_reason=? WHERE fulfillment_id=? AND revoked_at IS NULL')
          .run(at,'revalidation_required',fulfillment.id);
        deliveryEvent(db,{fulfillmentId:fulfillment.id,branchId,actorUserId,eventType:'revalidation_required',
          fromStatus:fulfillment.status,toStatus:'cancelled',note:why,now:at});
      }
      db.prepare("UPDATE courier_assignments SET revoked_at=?,revoke_reason=? WHERE fulfillment_id IN (SELECT id FROM fulfillments WHERE order_id=?) AND revoked_at IS NULL")
        .run(at,'delivery_failed_revalidation',orderId);
    } else if(current.status!=='needs_revalidation') {
      throw new OrderConflictError('Only orders needing revalidation or failed delivery can be revalidated.');
    }
    db.prepare("UPDATE orders SET status='under_review',reviewed_at=?,updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
      .run(at,actorUserId,at,orderId,branchId);
    orderEvent(db,{orderId,branchId,actorUserId,eventType:'under_review',fromStatus:'needs_revalidation',
      toStatus:'under_review',reason:why,event:{},now:at});
    audit(db,{actorUserId,branchId,action:'order.revalidated',type:'order',id:orderId,
      after:{status:'under_review',reason:why},now:at});
    return {id:orderId,status:'under_review',changed:true};
  });
}

export function acceptOrder(db,{actorUserId,branchId,orderId,note=null,idempotencyKey,now=new Date().toISOString(),reservationTtlMs=null}) {
  const at=iso(now),ttl=Number(reservationTtlMs ?? reservationTtlMsFor(readActiveOrderPlan(db).plan));
  const acceptedNote=optionalText(note,'note',500);
  if(!Number.isSafeInteger(ttl)||ttl<60_000||ttl>DEFAULT_RESERVATION_TTL_MS) throw new RangeError('Reservation TTL must be between one minute and 24 hours.');
  const request=acceptedNote?{orderId,reservationTtlMs:ttl,note:acceptedNote}:{orderId,reservationTtlMs:ttl};
  return commandTx(db,{actorUserId,branchId,operation:'order.accept',idempotencyKey,request,now:at},()=>{
    const order=db.prepare('SELECT id,status,approval_required,delivery_method,partner_profile_id FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
    if(!order) {
      if(!hasPermission(db,{userId:actorUserId,permissionCode:'orders.review',branchId}) &&
         !hasPermission(db,{userId:actorUserId,permissionCode:'orders.approve',branchId})) {
        assertPermission(db,{userId:actorUserId,permissionCode:'orders.approve',branchId});
      }
      throw new OrderConflictError('Order is unavailable.');
    }
    assertOrderDecisionPermission(db,{userId:actorUserId,branchId,order});
    assertNoPendingPartnerDecision(db,orderId);
    if(order.status==='accepted') {
      const current=activeReservation(db,branchId,orderId);
      if(!current||Date.parse(current.expiresAt)<=Date.parse(at)) throw new OrderConflictError('Accepted order reservation has expired and requires revalidation.');
      return {id:orderId,status:'accepted',reservation:current,alreadyAccepted:true};
    }
    if(order.status!=='under_review') throw new OrderConflictError('Only an order under review can be accepted.');
    // Partner wholesale orders carry no patient prescription on file; the
    // partner catalog guarantees the Rx line, so only the approval gate applies.
    const requiresPrescription=!order.partner_profile_id&&orderRequiresPrescription(db,orderId);
    if(requiresPrescription){
      const approved=db.prepare("SELECT 1 FROM prescriptions p JOIN orders o ON o.id=p.order_id AND o.branch_id=p.branch_id AND o.customer_id=p.customer_id WHERE p.order_id=? AND p.branch_id=? AND p.status='approved' LIMIT 1").get(orderId,branchId);
      if(!approved)throw new OrderConflictError('A pharmacist-approved prescription is required before this order can be accepted.');
    }
    const lines=orderLinesForReservation(db,orderId);
    const reservation=reserveStockFefoWithinTransaction(db,{actorUserId,branchId,sourceType:'order',sourceId:orderId,lines,
      expiresAt:new Date(Date.parse(at)+ttl).toISOString(),now:at,assertSourceAccess:sourceAccess,skipPermissionCheck:true});
    if(!reservation?.expiresAt||Date.parse(reservation.expiresAt)<=Date.parse(at)) {
      throw new OrderConflictError('Reservation expired before order acceptance could complete.');
    }
    db.prepare("UPDATE orders SET status='accepted',accepted_at=?,updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
      .run(at,actorUserId,at,orderId,branchId);
    const fulfillmentId=randomUUID();
    const revisionNo=db.prepare('SELECT COALESCE(MAX(revision_no),0)+1 AS next FROM fulfillments WHERE order_id=?').get(orderId).next;
    db.prepare('INSERT INTO fulfillments(id,branch_id,order_id,revision_no,status,delivery_method,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(fulfillmentId,branchId,orderId,revisionNo,'pending',order.delivery_method,actorUserId,at,at);
    orderEvent(db,{orderId,branchId,actorUserId,eventType:'accepted',fromStatus:'under_review',toStatus:'accepted',
      reason:acceptedNote,event:{reservationId:reservation.id,fulfillmentId,...(acceptedNote?{note:acceptedNote}:{})},now:at});
    audit(db,{actorUserId,branchId,action:'order.accepted',type:'order',id:orderId,
      after:{reservationId:reservation.id,fulfillmentId,...(acceptedNote?{note:acceptedNote}:{})},
      reason:acceptedNote,now:at});
    return {id:orderId,status:'accepted',reservation,fulfillmentId,...(acceptedNote?{note:acceptedNote}:{})};
  });
}

export function cancelOrder(db,{actorUserId,branchId,orderId,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=text(reason,'reason',500),request={orderId,reason:why};
  assertPermission(db,{userId:actorUserId,permissionCode:'orders.review',branchId});
  const begun=beginResumableCommand(db,{actorUserId,branchId,operation:'order.cancel',idempotencyKey,request,now:at});
  if(begun.replay) return begun.replay;
  const order=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
  if(!order) throw new OrderConflictError('Order is unavailable.');
  if(!['submitted','under_review','accepted','preparing','ready','delivery_failed'].includes(order.status)) throw new OrderConflictError('This order cannot be cancelled from its current state.');
  const reservation=db.prepare("SELECT id FROM stock_reservations WHERE branch_id=? AND source_type='order' AND source_id=? AND status='active'").get(branchId,orderId);
  if(reservation) releaseStockReservation(db,{actorUserId,branchId,reservationId:reservation.id,
    idempotencyKey:childKey(idempotencyKey,'cancel-release'),now:at,assertSourceAccess:sourceAccess});
  return finishResumableCommand(db,{actorUserId,branchId,operation:'order.cancel',idempotencyKey,request,now:at},()=>{
    const current=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(orderId,branchId);
    if(!current) throw new OrderConflictError('Order is unavailable.');
    if(current.status==='cancelled') return {id:orderId,status:'cancelled',changed:false};
    if(!['submitted','under_review','accepted','preparing','ready','delivery_failed'].includes(current.status)) throw new OrderConflictError('Order cannot be cancelled now.');
    db.prepare("UPDATE orders SET status='cancelled',cancelled_at=?,updated_by=?,updated_at=? WHERE id=? AND branch_id=?")
      .run(at,actorUserId,at,orderId,branchId);
    db.prepare("UPDATE fulfillments SET status='cancelled',updated_at=? WHERE order_id=? AND status IN ('pending','preparing','ready','dispatched','delivery_failed')")
      .run(at,orderId);
    db.prepare("UPDATE courier_assignments SET revoked_at=?,revoke_reason=? WHERE fulfillment_id IN (SELECT id FROM fulfillments WHERE order_id=?) AND revoked_at IS NULL")
      .run(at,'order_cancelled',orderId);
    orderEvent(db,{orderId,branchId,actorUserId,eventType:'cancelled',fromStatus:current.status,toStatus:'cancelled',reason:why,event:{},now:at});
    audit(db,{actorUserId,branchId,action:'order.cancelled',type:'order',id:orderId,after:{reason:why},now:at});
    return {id:orderId,status:'cancelled',changed:true};
  });
}

export function prepareFulfillment(db,{actorUserId,branchId,fulfillmentId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return commandTx(db,{actorUserId,branchId,operation:'fulfillment.prepare',idempotencyKey,request:{fulfillmentId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'fulfillment.dispatch',branchId});
    const row=db.prepare('SELECT f.status AS fulfillment_status,o.id AS order_id,o.status AS order_status FROM fulfillments f JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id WHERE f.id=? AND f.branch_id=?')
      .get(fulfillmentId,branchId);
    if(!row) throw new OrderConflictError('Fulfillment is unavailable.');
    if(row.fulfillment_status==='preparing') return {id:fulfillmentId,status:'preparing',changed:false};
    if(row.fulfillment_status!=='pending'||row.order_status!=='accepted') throw new OrderConflictError('Fulfillment is not ready to prepare.');
    db.prepare("UPDATE fulfillments SET status='preparing',updated_at=? WHERE id=?").run(at,fulfillmentId);
    db.prepare("UPDATE orders SET status='preparing',updated_by=?,updated_at=? WHERE id=?").run(actorUserId,at,row.order_id);
    orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:'preparing',fromStatus:'accepted',toStatus:'preparing',event:{fulfillmentId},now:at});
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:'preparing',fromStatus:'pending',toStatus:'preparing',now:at});
    audit(db,{actorUserId,branchId,action:'fulfillment.preparing',type:'fulfillment',id:fulfillmentId,after:{orderId:row.order_id},now:at});
    return {id:fulfillmentId,status:'preparing',changed:true};
  });
}
export function readyFulfillment(db,{actorUserId,branchId,fulfillmentId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return commandTx(db,{actorUserId,branchId,operation:'fulfillment.ready',idempotencyKey,request:{fulfillmentId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'fulfillment.dispatch',branchId});
    const row=db.prepare('SELECT f.status AS fulfillment_status,o.id AS order_id,o.status AS order_status FROM fulfillments f JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id WHERE f.id=? AND f.branch_id=?')
      .get(fulfillmentId,branchId);
    if(!row) throw new OrderConflictError('Fulfillment is unavailable.');
    if(row.fulfillment_status==='ready') return {id:fulfillmentId,status:'ready',changed:false};
    if(row.fulfillment_status!=='preparing'||row.order_status!=='preparing') throw new OrderConflictError('Fulfillment is not preparing.');
    db.prepare("UPDATE fulfillments SET status='ready',updated_at=? WHERE id=?").run(at,fulfillmentId);
    db.prepare("UPDATE orders SET status='ready',updated_by=?,updated_at=? WHERE id=?").run(actorUserId,at,row.order_id);
    orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:'ready',fromStatus:'preparing',toStatus:'ready',event:{fulfillmentId},now:at});
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:'ready',fromStatus:'preparing',toStatus:'ready',now:at});
    audit(db,{actorUserId,branchId,action:'fulfillment.ready',type:'fulfillment',id:fulfillmentId,after:{orderId:row.order_id},now:at});
    return {id:fulfillmentId,status:'ready',changed:true};
  });
}
export function assignCourier(db,{actorUserId,branchId,fulfillmentId,courierUserId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),courier=text(courierUserId,'courierUserId',64);
  return commandTx(db,{actorUserId,branchId,operation:'fulfillment.assign_courier',idempotencyKey,request:{fulfillmentId,courierUserId:courier},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'fulfillment.dispatch',branchId});
    const row=db.prepare('SELECT status,delivery_method FROM fulfillments WHERE id=? AND branch_id=?').get(fulfillmentId,branchId);
    if(!row||row.status!=='ready'||row.delivery_method!=='delivery') throw new OrderConflictError('Only ready delivery fulfillments can be assigned.');
    assertPermission(db,{userId:courier,permissionCode:'fulfillment.deliver.assigned',branchId});
    db.prepare('UPDATE courier_assignments SET revoked_at=?,revoke_reason=? WHERE fulfillment_id=? AND revoked_at IS NULL')
      .run(at,'Reassigned by '+actorUserId,fulfillmentId);
    const id=randomUUID();
    db.prepare('INSERT INTO courier_assignments(id,branch_id,fulfillment_id,courier_user_id,assigned_by,assigned_at) VALUES(?,?,?,?,?,?)')
      .run(id,branchId,fulfillmentId,courier,actorUserId,at);
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:'courier_assigned',note:'courier:'+courier,now:at});
    audit(db,{actorUserId,branchId,action:'fulfillment.courier_assigned',type:'courier_assignment',id,after:{fulfillmentId,courierUserId:courier},now:at});
    return {id,fulfillmentId,courierUserId:courier,assignedAt:at};
  });
}
export function dispatchFulfillment(db,{actorUserId,branchId,fulfillmentId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return commandTx(db,{actorUserId,branchId,operation:'fulfillment.dispatch',idempotencyKey,request:{fulfillmentId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'fulfillment.dispatch',branchId});
    const row=db.prepare('SELECT f.status,f.delivery_method,o.id AS order_id,o.status AS order_status FROM fulfillments f JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id WHERE f.id=? AND f.branch_id=?')
      .get(fulfillmentId,branchId);
    if(!row) throw new OrderConflictError('Fulfillment is unavailable.');
    if(row.status==='dispatched') return {id:fulfillmentId,status:'dispatched',changed:false};
    if(row.status!=='ready'||row.order_status!=='ready') throw new OrderConflictError('Fulfillment is not ready for dispatch.');
    if(row.delivery_method!=='delivery') throw new OrderConflictError('Pickup orders must use the collection workflow.');
    requireActiveOrderReservation(db,branchId,row.order_id,at);
    if(!db.prepare('SELECT 1 FROM courier_assignments WHERE fulfillment_id=? AND branch_id=? AND revoked_at IS NULL').get(fulfillmentId,branchId)) {
      throw new OrderConflictError('A delivery courier must be assigned before dispatch.');
    }
    db.prepare("UPDATE fulfillments SET status='dispatched',dispatched_at=?,updated_at=? WHERE id=?").run(at,at,fulfillmentId);
    db.prepare("UPDATE orders SET status='dispatched',updated_by=?,updated_at=? WHERE id=?").run(actorUserId,at,row.order_id);
    orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:'dispatched',fromStatus:'ready',toStatus:'dispatched',event:{fulfillmentId},now:at});
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:'dispatched',fromStatus:'ready',toStatus:'dispatched',now:at});
    audit(db,{actorUserId,branchId,action:'fulfillment.dispatched',type:'fulfillment',id:fulfillmentId,after:{orderId:row.order_id},now:at});
    return {id:fulfillmentId,status:'dispatched',changed:true};
  });
}
export function completePickup(db,{actorUserId,branchId,fulfillmentId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return commandTx(db,{actorUserId,branchId,operation:'fulfillment.collect',idempotencyKey,request:{fulfillmentId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'fulfillment.dispatch',branchId});
    const row=db.prepare('SELECT f.status,f.delivery_method,o.id AS order_id,o.status AS order_status FROM fulfillments f JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id WHERE f.id=? AND f.branch_id=?')
      .get(fulfillmentId,branchId);
    if(!row||row.delivery_method!=='pickup'||row.status!=='ready'||row.order_status!=='ready') {
      throw new OrderConflictError('Only ready pickup fulfillments can be collected.');
    }
    requireActiveOrderReservation(db,branchId,row.order_id,at);
    db.prepare("UPDATE fulfillments SET status='dispatched',dispatched_at=?,updated_at=? WHERE id=?").run(at,at,fulfillmentId);
    db.prepare("UPDATE orders SET status='dispatched',updated_by=?,updated_at=? WHERE id=?").run(actorUserId,at,row.order_id);
    orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:'pickup_collected',fromStatus:'ready',toStatus:'dispatched',event:{fulfillmentId},now:at});
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:'pickup_collected',fromStatus:'ready',toStatus:'dispatched',now:at});
    db.prepare("UPDATE fulfillments SET status='delivered',delivered_at=?,updated_at=? WHERE id=?").run(at,at,fulfillmentId);
    db.prepare("UPDATE orders SET status='delivered',updated_by=?,updated_at=? WHERE id=?").run(actorUserId,at,row.order_id);
    orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:'delivered',fromStatus:'dispatched',toStatus:'delivered',event:{fulfillmentId},now:at});
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:'delivered',fromStatus:'dispatched',toStatus:'delivered',now:at});
    audit(db,{actorUserId,branchId,action:'fulfillment.pickup_collected',type:'fulfillment',id:fulfillmentId,after:{orderId:row.order_id},now:at});
    return {id:fulfillmentId,status:'delivered',changed:true};
  });
}

export function recordCourierOutcome(db,{actorUserId,branchId,fulfillmentId,outcome,reason=null,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),failureReason=outcome==='delivery_failed'?text(reason,'reason',500):null;
  if(!['delivered','delivery_failed'].includes(outcome)) throw new TypeError('Invalid courier outcome.');
  return commandTx(db,{actorUserId,branchId,operation:'fulfillment.'+outcome,idempotencyKey,request:{fulfillmentId,outcome,reason:failureReason},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'fulfillment.deliver.assigned',branchId});
    const row=db.prepare('SELECT f.status,f.delivery_method,o.id AS order_id,o.status AS order_status FROM fulfillments f JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id WHERE f.id=? AND f.branch_id=?').get(fulfillmentId,branchId);
    if(!row||row.delivery_method!=='delivery'||row.status!=='dispatched'||row.order_status!=='dispatched') throw new OrderConflictError('Dispatched delivery fulfillment is unavailable.');
    requireActiveOrderReservation(db,branchId,row.order_id,at);
    const assignment=db.prepare('SELECT id FROM courier_assignments WHERE fulfillment_id=? AND branch_id=? AND courier_user_id=? AND revoked_at IS NULL')
      .get(fulfillmentId,branchId,actorUserId);
    if(!assignment) throw new OrderConflictError('Courier is not assigned to this fulfillment.');
    const next=outcome;
    db.prepare('UPDATE fulfillments SET status=?,delivered_at=?,updated_at=? WHERE id=?')
      .run(next==='delivered'?'delivered':'delivery_failed',next==='delivered'?at:null,at,fulfillmentId);
    db.prepare('UPDATE orders SET status=?,updated_by=?,updated_at=? WHERE id=?')
      .run(next,actorUserId,at,row.order_id);
    orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:outcome,fromStatus:'dispatched',toStatus:outcome,reason:failureReason,event:{fulfillmentId},now:at});
    deliveryEvent(db,{fulfillmentId,branchId,actorUserId,eventType:outcome,fromStatus:'dispatched',toStatus:outcome,note:failureReason,now:at});
    db.prepare('UPDATE courier_assignments SET revoked_at=?,revoke_reason=? WHERE fulfillment_id=? AND courier_user_id=? AND revoked_at IS NULL')
      .run(at,outcome,fulfillmentId,actorUserId);
    audit(db,{actorUserId,branchId,action:'fulfillment.'+outcome,type:'fulfillment',id:fulfillmentId,after:{orderId:row.order_id,reason:failureReason},now:at});
    return {id:fulfillmentId,status:outcome,changed:true};
  });
}
export function listCourierAssignments(db,{branchId,userId,limit=50}={}) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>100) throw new RangeError('limit must be between 1 and 100.');
  return db.prepare("SELECT ca.id AS assignmentId,ca.fulfillment_id AS fulfillmentId,o.order_number AS orderNumber,f.status,f.delivery_method AS deliveryMethod,o.contact_name AS contactName,o.contact_phone AS contactPhone,o.delivery_address AS deliveryAddress,o.delivery_notes AS deliveryNotes FROM courier_assignments ca JOIN fulfillments f ON f.id=ca.fulfillment_id AND f.branch_id=ca.branch_id JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id WHERE ca.branch_id=? AND ca.courier_user_id=? AND ca.revoked_at IS NULL ORDER BY ca.assigned_at DESC LIMIT ?")
    .all(branchId,userId,limit);
}
/** Attribution for expiry runs triggered by ordinary reads: prefer the dedicated
 * `system` user when the deployment has one, otherwise the triggering reader. */
function systemOrderActor(db,fallbackUserId=null) {
  const system=db.prepare("SELECT id FROM users WHERE id='system' AND is_active=1").get();
  return system?.id??fallbackUserId??null;
}
function runOrderReservationExpiry(db,{actorUserId,branchId,now}) {
  const at=now;
  const rows=db.prepare("SELECT sr.id AS reservation_id,sr.source_id AS order_id FROM stock_reservations sr JOIN orders o ON o.id=sr.source_id AND o.branch_id=sr.branch_id WHERE sr.branch_id=? AND sr.source_type='order' AND sr.status IN ('active','expired') AND sr.expires_at<=? AND o.status IN ('accepted','preparing','ready','dispatched','delivery_failed') ORDER BY sr.expires_at,sr.id")
    .all(branchId,at);
  const results=[];
  for(const row of rows) {
    // The permission gate lives on the exported manual entry point; the lazy
    // reader path is deliberately system-level and skips the inner assertion.
    releaseStockReservation(db,{actorUserId,branchId,reservationId:row.reservation_id,
      idempotencyKey:childKey(row.reservation_id,'expire-order'),now:at,assertSourceAccess:sourceAccess,skipPermissionCheck:true});
    const result=commandTx(db,{actorUserId,branchId,operation:'order.reservation.expire',idempotencyKey:childKey(row.reservation_id,'order-revalidate'),
      request:{orderId:row.order_id,reservationId:row.reservation_id},now:at},()=>{
      const current=db.prepare('SELECT status FROM orders WHERE id=? AND branch_id=?').get(row.order_id,branchId);
      if(!current||!['accepted','preparing','ready','dispatched','delivery_failed'].includes(current.status)) return {id:row.order_id,status:current?.status??'missing',changed:false};
      db.prepare("UPDATE orders SET status='needs_revalidation',updated_by=?,updated_at=? WHERE id=?").run(actorUserId,at,row.order_id);
      const oldFulfillments=db.prepare("SELECT id,status FROM fulfillments WHERE order_id=? AND status IN ('pending','preparing','ready','dispatched','delivery_failed')").all(row.order_id);
      for(const fulfillment of oldFulfillments) {
        db.prepare("UPDATE fulfillments SET status='cancelled',updated_at=? WHERE id=?").run(at,fulfillment.id);
        db.prepare("UPDATE courier_assignments SET revoked_at=?,revoke_reason=? WHERE fulfillment_id=? AND revoked_at IS NULL")
          .run(at,'reservation_expired',fulfillment.id);
        deliveryEvent(db,{fulfillmentId:fulfillment.id,branchId,actorUserId,eventType:'reservation_expired',
          fromStatus:fulfillment.status,toStatus:'cancelled',note:'reservation_expired',now:at});
      }
      orderEvent(db,{orderId:row.order_id,branchId,actorUserId,eventType:'needs_revalidation',fromStatus:current.status,toStatus:'needs_revalidation',
        reason:'reservation_expired',event:{reservationId:row.reservation_id},now:at});
      audit(db,{actorUserId,branchId,action:'order.reservation_expired',type:'order',id:row.order_id,
        after:{reservationId:row.reservation_id,status:'needs_revalidation'},now:at});
      return {id:row.order_id,status:'needs_revalidation',changed:true};
    });
    results.push(result);
  }
  return results;
}
/** Manual/script entry point: still gated by `orders.reservation.manage`. */
export function expireOrderReservations(db,{actorUserId,branchId,now=new Date().toISOString()}) {
  const at=iso(now);
  assertPermission(db,{userId:actorUserId,permissionCode:'orders.reservation.manage',branchId});
  return runOrderReservationExpiry(db,{actorUserId,branchId,now:at});
}
/** Lazy path used by ordinary queue/detail/conversion reads: releases stale
 * holds without requiring the reader to hold `orders.reservation.manage`. */
export function expireOrderReservationsLazily(db,{branchId,actorUserId=null,now=new Date().toISOString()}) {
  const at=iso(now);
  if(!branchId||!branchId.trim()) return [];
  const actor=systemOrderActor(db,actorUserId);
  if(!actor) return [];
  return runOrderReservationExpiry(db,{actorUserId:actor,branchId,now:at});
}
