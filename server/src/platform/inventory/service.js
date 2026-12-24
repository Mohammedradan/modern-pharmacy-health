import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { convertToBase } from '../catalog/quantity.js';
import { applyReceiptWacInTransaction,applyAdjustmentWacInTransaction,applyMovementReversalWacInTransaction } from '../accounting/wac.js';

const MAX = 9_223_372_036_854_775_807n;

function iso(value, name='timestamp') {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new TypeError(`${name} must be ISO-8601.`);
  const normalized = new Date(value).toISOString();
  if (normalized !== value) throw new TypeError(`${name} must be normalized UTC ISO-8601.`);
  return value;
}
function dateOnly(value, name, required=false) {
  if (value === null || value === undefined || value === '') {
    if (required) throw new TypeError(`${name} is required.`);
    return null;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      new Date(`${value}T00:00:00.000Z`).toISOString().slice(0,10) !== value) {
    throw new TypeError(`${name} must be a valid YYYY-MM-DD date.`);
  }
  return value;
}
function text(value, name, max=128) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length>max) throw new TypeError(`${name} is required and must not exceed ${max} characters.`);
  return value.trim();
}
function positive(value, name) {
  const n = typeof value==='bigint' ? value :
    (typeof value==='string' && /^\d+$/.test(value) ? BigInt(value) :
      (typeof value==='number' && Number.isSafeInteger(value) ? BigInt(value) : 0n));
  if (n<=0n || n>MAX) throw new RangeError(`${name} must be a positive SQLite integer.`);
  return n;
}
function nonNegative(value, name) {
  const n = typeof value==='bigint' ? value :
    (typeof value==='string' && /^\d+$/.test(value) ? BigInt(value) :
      (typeof value==='number' && Number.isSafeInteger(value) ? BigInt(value) : -1n));
  if (n<0n || n>MAX) throw new RangeError(`${name} must be a non-negative SQLite integer.`);
  return n;
}
function readBigStatement(statement) { statement.setReadBigInts(true); return statement; }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
function tx(db, {actorUserId,branchId,operation,key,request,now}, work) {
  if (!actorUserId || !branchId || typeof key!=='string' || key.length<8 || key.length>128) {
    throw new TypeError('Actor, branch and 8-128 character idempotency key are required.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const scope = `${actorUserId}:${branchId}`;
    const hash = createHash('sha256').update(JSON.stringify(canonical(request ?? {}))).digest('hex');
    const existing = db.prepare(`SELECT request_hash,status,response_json,expires_at FROM idempotency_keys
      WHERE client_scope=? AND operation=? AND idempotency_key=?`).get(scope,operation,key);
    if (existing && existing.expires_at>now) {
      if (existing.request_hash!==hash || existing.status!=='succeeded' || !existing.response_json) {
        const error=new Error('Idempotency key conflicts with a different or incomplete request.');
        error.code='IDEMPOTENCY_CONFLICT'; throw error;
      }
      const replay=JSON.parse(existing.response_json);
      db.exec('COMMIT');
      return replay;
    }
    if (existing) db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,key);
    db.prepare(`INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,created_at,expires_at)
      VALUES(?,?,?,?,?,?,'processing',?,?)`).run(randomUUID(),actorUserId,scope,operation,key,hash,now,
      new Date(Date.parse(now)+30*86400000).toISOString());
    const result=work();
    const resourceId=result && typeof result==='object' ? (result.id ?? result.receiptId ?? result.reservationId ?? null) : null;
    db.prepare(`UPDATE idempotency_keys SET status='succeeded',resource_id=?,response_json=?
      WHERE client_scope=? AND operation=? AND idempotency_key=?`)
      .run(resourceId,JSON.stringify(result),scope,operation,key);
    db.exec('COMMIT');
    return result;
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function permission(db, actorUserId, branchId, code) {
  assertPermission(db,{userId:actorUserId,permissionCode:code,branchId});
}
function changeBalance(db,{branchId,locationId,productId,batchId,onHandDelta=0n,reservedDelta=0n,movementId=null,now}) {
  const current=readBigStatement(db.prepare(`SELECT on_hand_base,reserved_base FROM inventory_balances
    WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=?`)).get(branchId,locationId,productId,batchId);
  const onHand=BigInt(current?.on_hand_base ?? 0n)+BigInt(onHandDelta);
  const reserved=BigInt(current?.reserved_base ?? 0)+BigInt(reservedDelta);
  if(onHand<0n || reserved<0n || reserved>onHand || onHand>MAX || reserved>MAX) {
    throw new RangeError('Stock movement would create negative or out-of-range available inventory.');
  }
  db.prepare(`INSERT INTO inventory_balances(branch_id,location_id,product_id,batch_id,on_hand_base,reserved_base,updated_at,last_movement_id)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(branch_id,location_id,product_id,batch_id) DO UPDATE SET
      on_hand_base=excluded.on_hand_base,reserved_base=excluded.reserved_base,
      updated_at=excluded.updated_at,last_movement_id=COALESCE(excluded.last_movement_id,inventory_balances.last_movement_id)`)
    .run(branchId,locationId,productId,batchId,onHand,reserved,now,movementId);
}
function expireReservationsTx(db,branchId,actorUserId,now) {
  const expired=db.prepare(`SELECT id FROM stock_reservations
    WHERE branch_id=? AND status='active' AND expires_at<=?`).all(branchId,now);
  for(const reservation of expired) {
    const lines=readBigStatement(db.prepare('SELECT location_id,product_id,batch_id,quantity_base FROM stock_reservation_lines WHERE reservation_id=?')).all(reservation.id);
    for(const line of lines) changeBalance(db,{branchId,locationId:line.location_id,productId:line.product_id,
      batchId:line.batch_id,reservedDelta:-BigInt(line.quantity_base),now});
    db.prepare(`UPDATE stock_reservations SET status='expired',released_at=?,released_by=? WHERE id=? AND status='active'`)
      .run(now,actorUserId,reservation.id);
    appendAuditEvent(db,{actorUserId,branchId,action:'inventory.reservation.expired',entityType:'stock_reservation',
      entityId:reservation.id,after:{status:'expired'},requestId:randomUUID(),occurredAt:now});
  }
}
function addMovement(db,{id,branchId,type,sourceType,sourceId,actorUserId,occurredAt,reason=null,reversalOfId=null}) {
  db.prepare(`INSERT INTO stock_movements(id,branch_id,movement_type,source_type,source_id,status,occurred_at,posted_at,posted_by,reversal_of_id,reason)
    VALUES(?,?,?,?,?,'draft',?,NULL,NULL,?,?)`).run(id,branchId,type,sourceType,sourceId,occurredAt,reversalOfId,reason);
}
function postMovement(db,{id,actorUserId,now}) {
  const result=db.prepare("UPDATE stock_movements SET status='posted',posted_at=?,posted_by=? WHERE id=? AND status='draft'")
    .run(now,actorUserId,id);
  if(result.changes!==1) throw new Error('Stock movement could not be posted exactly once.');
}
function movementLine(db,{movementId,branchId,productId,batchId,fromLocationId=null,toLocationId=null,quantityBase,unitCostScaled,receiptLineId=null,now}) {
  const quantity=positive(quantityBase,'quantityBase');
  const cost=nonNegative(unitCostScaled,'unitCostScaled');
  const value=quantity*cost;
  if(value>MAX) throw new RangeError('Inventory value exceeds SQLite signed 64-bit range.');
  const id=randomUUID();
  db.prepare(`INSERT INTO stock_movement_lines(id,movement_id,branch_id,product_id,batch_id,from_location_id,to_location_id,
    quantity_base,unit_cost_scaled,line_value_scaled,receipt_line_id,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,movementId,branchId,productId,batchId,
      fromLocationId,toLocationId,quantity,cost,value,receiptLineId,now);
  return {id,quantityBase:quantity.toString(),unitCostScaled:cost.toString(),lineValueScaled:value.toString()};
}
function appendAudit(db,actorUserId,branchId,action,type,id,after,now,requestId=randomUUID()) {
  appendAuditEvent(db,{actorUserId,branchId,action,entityType:type,entityId:id,after,requestId,occurredAt:now});
}

export function createStockLocation(db,{actorUserId,branchId,code,name,locationType='saleable',idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  const normalizedCode=text(code,'location code',64).toUpperCase();
  const displayName=text(name,'location name',128);
  if(!['saleable','quarantine'].includes(locationType)) throw new TypeError('Invalid stock location type.');
  return tx(db,{actorUserId,branchId,operation:'inventory.location.create',key:idempotencyKey,
    request:{code:normalizedCode,name:displayName,locationType},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    const id=randomUUID();
    db.prepare(`INSERT INTO stock_locations(id,branch_id,code,name,location_type,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id,branchId,normalizedCode,displayName,locationType,actorUserId,at,at);
    appendAudit(db,actorUserId,branchId,'inventory.location.created','stock_location',id,{code:normalizedCode,name:displayName,locationType},at);
    return {id,branchId,code:normalizedCode,name:displayName,locationType};
  });
}

export function createGoodsReceipt(db,{actorUserId,branchId,receiptNumber,sourceType='other',sourceReference=null,
  receivedAt=new Date().toISOString(),idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now), received=iso(receivedAt,'receivedAt');
  if(received>at) throw new TypeError('Receipt time cannot be in the future.');
  const number=text(receiptNumber,'receiptNumber',64);
  if(!['opening','supplier','transfer_in','return','other'].includes(sourceType)) throw new TypeError('Invalid receipt source type.');
  return tx(db,{actorUserId,branchId,operation:'inventory.receipt.create',key:idempotencyKey,
    request:{receiptNumber:number,sourceType,sourceReference,receivedAt:received},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.receipt.post');
    const id=randomUUID();
    db.prepare(`INSERT INTO goods_receipts(id,branch_id,receipt_number,source_type,source_reference,status,received_at,created_by)
      VALUES(?,?,?,?,?,'draft',?,?)`).run(id,branchId,number,sourceType,
      sourceReference===null?null:text(sourceReference,'sourceReference',128),received,actorUserId);
    appendAudit(db,actorUserId,branchId,'inventory.receipt.created','goods_receipt',id,{receiptNumber:number,status:'draft'},at);
    return {id,branchId,receiptNumber:number,status:'draft',receivedAt:received};
  });
}

export function addGoodsReceiptLine(db,{actorUserId,branchId,receiptId,productId,productUnitId,
  quantityNumerator,quantityDenominator=1,batchNumber=null,expiryDate=null,manufacturedDate=null,
  locationId,rejectedQuantityBase=0,unitCostScaled=0,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  const batch=batchNumber===null?null:text(batchNumber,'batchNumber',128);
  const expiry=dateOnly(expiryDate,'expiryDate'), manufactured=dateOnly(manufacturedDate,'manufacturedDate');
  const rejected=nonNegative(rejectedQuantityBase,'rejectedQuantityBase');
  const cost=nonNegative(unitCostScaled,'unitCostScaled');
  return tx(db,{actorUserId,branchId,operation:'inventory.receipt.line.create',key:idempotencyKey,
    request:{receiptId,productId,productUnitId,quantityNumerator:String(quantityNumerator),quantityDenominator:String(quantityDenominator),
      batchNumber:batch,expiryDate:expiry,manufacturedDate:manufactured,locationId,rejectedQuantityBase:rejected.toString(),unitCostScaled:cost.toString()},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.receipt.post');
    const receipt=db.prepare(`SELECT id,received_at,status FROM goods_receipts WHERE id=? AND branch_id=?`).get(receiptId,branchId);
    if(!receipt || receipt.status!=='draft') throw new Error('Draft goods receipt is unavailable.');
    const product=db.prepare('SELECT tracking_policy,is_active FROM products WHERE id=?').get(productId);
    const unit=readBigStatement(db.prepare(`SELECT pu.id,pu.version_no,pu.to_base_numerator,pu.to_base_denominator,pu.can_purchase,
      pu.valid_from,pu.valid_to,u.precision_policy,u.is_active AS unit_is_active FROM product_units pu JOIN units u ON u.id=pu.unit_id
      WHERE pu.id=? AND pu.product_id=?`)).get(productUnitId,productId);
    if(!product || product.is_active!==1 || !unit || unit.valid_from>receipt.received_at || (unit.valid_to!==null && unit.valid_to<=receipt.received_at) || unit.can_purchase!==1n || unit.unit_is_active!==1n) {
      throw new Error('Active purchasable product unit is required.');
    }
    if(product.tracking_policy!=='not_tracked' && !batch) throw new Error('A batch number is required by product tracking policy.');
    if(product.tracking_policy==='batch_expiry_required' && !expiry) throw new Error('An expiry date is required by product tracking policy.');
    if(expiry && (expiry<=receipt.received_at.slice(0,10) || expiry<=at.slice(0,10))) throw new Error('Expired batches cannot be received into stock.');
    if(manufactured && (manufactured>receipt.received_at.slice(0,10) || (expiry && manufactured>=expiry))) throw new TypeError('Manufactured date must precede receipt and expiry dates.');
    const location=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(locationId,branchId);
    if(!location || location.is_active!==1 || location.location_type!=='saleable') throw new Error('An active saleable receiving location is required.');
    const base=convertToBase({quantityNumerator,quantityDenominator,
      conversionNumerator:unit.to_base_numerator,conversionDenominator:unit.to_base_denominator,
      precisionPolicy:unit.precision_policy});
    if(rejected>base) throw new RangeError('Rejected quantity cannot exceed received quantity.');
    const id=randomUUID();
    db.prepare(`INSERT INTO goods_receipt_lines(id,receipt_id,branch_id,product_id,product_unit_id,unit_version_no,
      conversion_numerator,conversion_denominator,entered_quantity_numerator,entered_quantity_denominator,
      base_quantity,rejected_quantity_base,batch_number,expiry_date,manufactured_date,location_id,unit_cost_scaled,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,receiptId,branchId,productId,productUnitId,unit.version_no,
      unit.to_base_numerator,unit.to_base_denominator,positive(quantityNumerator,'quantityNumerator'),
      positive(quantityDenominator,'quantityDenominator'),base,rejected,batch,expiry,manufactured,
      locationId,cost,at);
    appendAudit(db,actorUserId,branchId,'inventory.receipt_line.created','goods_receipt_line',id,
      {receiptId,productId,productUnitId,baseQuantity:base.toString(),rejectedQuantityBase:rejected.toString()},at);
    return {id,receiptId,productId,productUnitId,baseQuantity:base.toString(),rejectedQuantityBase:rejected.toString()};
  });
}

export function postGoodsReceipt(db,{actorUserId,branchId,receiptId,expectedLineIds,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return tx(db,{actorUserId,branchId,operation:'inventory.receipt.post',key:idempotencyKey,request:expectedLineIds===undefined?{receiptId}:{receiptId,expectedLineIds},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.receipt.post');
    const receipt=db.prepare('SELECT * FROM goods_receipts WHERE id=? AND branch_id=?').get(receiptId,branchId);
    if(!receipt || receipt.status!=='draft') throw new Error('Draft goods receipt is unavailable.');
    const lines=readBigStatement(db.prepare('SELECT * FROM goods_receipt_lines WHERE receipt_id=? ORDER BY id')).all(receiptId);
    if(expectedLineIds!==undefined) {
      if(!Array.isArray(expectedLineIds)) throw new TypeError('Expected a list of receipt lines.');
      const expected=new Set(expectedLineIds);
      if(expected.size!==lines.length||lines.some(line=>!expected.has(line.id))) {
        throw Object.assign(new Error('Receipt lines changed during review.'),{code:'RECEIPT_CHANGED'});
      }
    }
    if(!lines.length) throw new Error('A goods receipt must contain at least one line.');
    const movementId=randomUUID();
    addMovement(db,{id:movementId,branchId,type:'receipt',sourceType:'goods_receipt',sourceId:receiptId,
      actorUserId,occurredAt:receipt.received_at});
    const quarantine=db.prepare("SELECT id FROM stock_locations WHERE branch_id=? AND location_type='quarantine' AND is_active=1 ORDER BY code LIMIT 1").get(branchId);
    for(const line of lines) {
      const product=db.prepare('SELECT tracking_policy FROM products WHERE id=? AND is_active=1').get(line.product_id);
      const receivingLocation=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(line.location_id,branchId);
      if(!product) throw new Error('Receipt product is no longer active.');
      if(!receivingLocation || receivingLocation.is_active!==1 || receivingLocation.location_type!=='saleable') throw new Error('Receiving location is no longer saleable and active.');
      if(product.tracking_policy==='batch_expiry_required' && !line.expiry_date) throw new Error('Expiry date is required for this product.');
      if(line.expiry_date && (line.expiry_date<=receipt.received_at.slice(0,10) || line.expiry_date<=at.slice(0,10))) throw new Error('Expired batches cannot be posted.');
      if(line.manufactured_date && (line.manufactured_date>receipt.received_at.slice(0,10) || (line.expiry_date && line.manufactured_date>=line.expiry_date))) throw new Error('Manufactured date must precede receipt and expiry dates.');
      if(product.tracking_policy!=='not_tracked' && !line.batch_number) throw new Error('Batch number is required for this product.');
      const accepted=BigInt(line.base_quantity)-BigInt(line.rejected_quantity_base);
      const rejected=BigInt(line.rejected_quantity_base);
      if(rejected>0n && !quarantine) throw new Error('An active quarantine location is required for rejected goods.');
      const batchId=randomUUID();
      db.prepare(`INSERT INTO batches(id,branch_id,product_id,receipt_line_id,batch_number,expiry_date,manufactured_date,
        status,original_unit_cost_scaled,received_at,created_at)
        VALUES(?,?,?,?,?,?,?, ?,?,?,?)`).run(batchId,branchId,line.product_id,line.id,line.batch_number,line.expiry_date,
          line.manufactured_date,accepted>0n?'active':'quarantine',line.unit_cost_scaled,receipt.received_at,at);
      if(accepted>0n) {
        movementLine(db,{movementId,branchId,productId:line.product_id,batchId,toLocationId:line.location_id,
          quantityBase:accepted,unitCostScaled:line.unit_cost_scaled,receiptLineId:line.id,now:at});
        changeBalance(db,{branchId,locationId:line.location_id,productId:line.product_id,batchId,onHandDelta:accepted,movementId,now:at});
      }
      if(rejected>0n) {
        movementLine(db,{movementId,branchId,productId:line.product_id,batchId,toLocationId:quarantine.id,
          quantityBase:rejected,unitCostScaled:line.unit_cost_scaled,receiptLineId:line.id,now:at});
        changeBalance(db,{branchId,locationId:quarantine.id,productId:line.product_id,batchId,onHandDelta:rejected,movementId,now:at});
      }
    }
    postMovement(db,{id:movementId,actorUserId,now:at});
    db.prepare("UPDATE goods_receipts SET status='posted',posted_at=?,posted_by=? WHERE id=? AND status='draft'")
      .run(at,actorUserId,receiptId);
    applyReceiptWacInTransaction(db,{actorUserId,branchId,receiptId,now:at});
    appendAudit(db,actorUserId,branchId,'inventory.receipt.posted','goods_receipt',receiptId,
      {movementId,lineCount:lines.length,status:'posted'},at);
    return {id:receiptId,movementId,status:'posted',lineCount:lines.length};
  });
}

export function transferStock(db,{actorUserId,branchId,batchId,productId,fromLocationId,toLocationId,
  quantityBase,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now), qty=positive(quantityBase,'quantityBase'), why=text(reason,'reason',500);
  return tx(db,{actorUserId,branchId,operation:'inventory.transfer',key:idempotencyKey,
    request:{batchId,productId,fromLocationId,toLocationId,quantityBase:qty.toString(),reason:why},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    expireReservationsTx(db,branchId,actorUserId,at);
    if(fromLocationId===toLocationId) throw new TypeError('Source and destination locations must differ.');
    const batch=db.prepare('SELECT status,expiry_date FROM batches WHERE id=? AND branch_id=? AND product_id=?').get(batchId,branchId,productId);
    const from=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(fromLocationId,branchId);
    const to=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(toLocationId,branchId);
    if(!batch || !from || !to || from.is_active!==1 || to.is_active!==1) throw new Error('Batch or stock location is unavailable.');
    if(from.location_type==='quarantine' && to.location_type==='saleable') throw new Error('Quarantine stock requires an explicit inspection release.');
    if(batch.status!=='active' && to.location_type==='saleable') throw new Error('Blocked or quarantined batches cannot enter saleable stock.');
    if(to.location_type==='saleable' && batch.expiry_date && batch.expiry_date<=at.slice(0,10)) throw new Error('Expired batches cannot enter saleable stock.');
    const balance=readBigStatement(db.prepare('SELECT on_hand_base,reserved_base FROM inventory_balances WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=?'))
      .get(branchId,fromLocationId,productId,batchId);
    if(!balance || BigInt(balance.on_hand_base)-BigInt(balance.reserved_base)<qty) throw new RangeError('Insufficient available stock for transfer.');
    const cost=readBigStatement(db.prepare('SELECT original_unit_cost_scaled FROM batches WHERE id=?')).get(batchId).original_unit_cost_scaled;
    const movementId=randomUUID();
    addMovement(db,{id:movementId,branchId,type:'transfer',sourceType:'manual_transfer',sourceId:movementId,actorUserId,occurredAt:at,reason:why});
    movementLine(db,{movementId,branchId,productId,batchId,fromLocationId,toLocationId,quantityBase:qty,unitCostScaled:cost,now:at});
    postMovement(db,{id:movementId,actorUserId,now:at});
    changeBalance(db,{branchId,locationId:fromLocationId,productId,batchId,onHandDelta:-qty,movementId,now:at});
    changeBalance(db,{branchId,locationId:toLocationId,productId,batchId,onHandDelta:qty,movementId,now:at});
    appendAudit(db,actorUserId,branchId,'inventory.stock.transferred','stock_movement',movementId,
      {batchId,productId,fromLocationId,toLocationId,quantityBase:qty.toString(),reason:why},at);
    return {id:movementId,movementType:'transfer',quantityBase:qty.toString()};
  });
}

export function adjustStock(db,{actorUserId,branchId,batchId,productId,locationId,direction,quantityBase,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now), qty=positive(quantityBase,'quantityBase'), why=text(reason,'reason',500);
  if(!['gain','loss'].includes(direction)) throw new TypeError('direction must be gain or loss.');
  return tx(db,{actorUserId,branchId,operation:'inventory.adjustment',key:idempotencyKey,
    request:{batchId,productId,locationId,direction,quantityBase:qty.toString(),reason:why},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    expireReservationsTx(db,branchId,actorUserId,at);
    const batch=readBigStatement(db.prepare('SELECT status,expiry_date,original_unit_cost_scaled FROM batches WHERE id=? AND branch_id=? AND product_id=?')).get(batchId,branchId,productId);
    const location=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(locationId,branchId);
    if(!batch || !location || location.is_active!==1) throw new Error('Batch or stock location is unavailable.');
    if(direction==='gain') {
      const product=db.prepare('SELECT is_active FROM products WHERE id=?').get(productId);
      if(!product || product.is_active!==1) throw new Error('Archived products must be reactivated before stock can be added.');
    }
    if(direction==='gain' && batch.status!=='active' && location.location_type==='saleable') throw new Error('Blocked or quarantined batches cannot be added to saleable stock.');
    if(direction==='gain' && location.location_type==='saleable' && batch.expiry_date && batch.expiry_date<=at.slice(0,10)) throw new Error('Expired batches cannot be added to saleable stock.');
    const movementId=randomUUID();
    addMovement(db,{id:movementId,branchId,type:direction==='gain'?'adjustment_gain':'adjustment_loss',
      sourceType:'manual_adjustment',sourceId:movementId,actorUserId,occurredAt:at,reason:why});
    movementLine(db,{movementId,branchId,productId,batchId,
      fromLocationId:direction==='loss'?locationId:null,toLocationId:direction==='gain'?locationId:null,
      quantityBase:qty,unitCostScaled:batch.original_unit_cost_scaled,now:at});
    postMovement(db,{id:movementId,actorUserId,now:at});
    changeBalance(db,{branchId,locationId,productId,batchId,onHandDelta:direction==='gain'?qty:-qty,movementId,now:at});
    if(location.location_type==='saleable') applyAdjustmentWacInTransaction(db,{actorUserId,branchId,movementId,productId,quantityBase:qty,direction,now:at});
    appendAudit(db,actorUserId,branchId,'inventory.stock.adjusted','stock_movement',movementId,
      {batchId,productId,locationId,direction,quantityBase:qty.toString(),reason:why},at);
    return {id:movementId,movementType:direction==='gain'?'adjustment_gain':'adjustment_loss',quantityBase:qty.toString()};
  });
}

export function reserveStockFefoWithinTransaction(db,{actorUserId,branchId,sourceType='order',sourceId,lines,expiresAt,
  assertSourceAccess=null,skipPermissionCheck=false,now=new Date().toISOString()}) {
  const at=iso(now), expiry=iso(expiresAt,'expiresAt');
  if(expiry<=at) throw new TypeError('Reservation expiry must be in the future.');
  if(sourceType!=='order') throw new TypeError('M4 reservations must reference an order.');
  if(!Array.isArray(lines) || !lines.length || lines.length>100) throw new TypeError('Reservation lines are required.');
  const normalized=lines.map(line=>({productId:text(line.productId,'productId'),quantityBase:positive(line.quantityBase,'quantityBase').toString()}));
  if(!skipPermissionCheck) permission(db,actorUserId,branchId,'orders.reservation.manage');
  expireReservationsTx(db,branchId,actorUserId,at);
  const source=text(sourceId,'sourceId');
  if (assertSourceAccess && assertSourceAccess({db,action:'create',actorUserId,branchId,sourceType,sourceId:source}) !== true) {
    const error=new Error('Reservation source is not authorized.'); error.code='RESERVATION_SOURCE_NOT_FOUND'; throw error;
  }
  const active=db.prepare("SELECT id FROM stock_reservations WHERE branch_id=? AND source_type=? AND source_id=? AND status='active'")
    .get(branchId,sourceType,source);
  if(active) throw new Error('An active reservation already exists for this source.');
  const reservationId=randomUUID();
  db.prepare(`INSERT INTO stock_reservations(id,branch_id,source_type,source_id,status,expires_at,created_by,created_at)
    VALUES(?,?,?,?,'active',?,?,?)`).run(reservationId,branchId,text(sourceType,'sourceType'),source,expiry,actorUserId,at);
  const allocations=[];
  for(const line of normalized) {
    const product=db.prepare('SELECT tracking_policy,is_active FROM products WHERE id=?').get(line.productId);
    if(!product || product.is_active!==1) throw new Error('Reservation product is unavailable.');
    let remaining=BigInt(line.quantityBase);
    const candidates=readBigStatement(db.prepare(`SELECT b.id AS batch_id,b.expiry_date,b.received_at,ib.location_id,ib.on_hand_base,ib.reserved_base
      FROM inventory_balances ib JOIN batches b ON b.id=ib.batch_id
      JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id
      WHERE ib.branch_id=? AND ib.product_id=? AND sl.is_active=1 AND sl.location_type='saleable'
        AND b.status='active' AND (b.expiry_date IS NULL OR b.expiry_date>?)
        AND (?<>'batch_expiry_required' OR b.expiry_date IS NOT NULL)
        AND ib.on_hand_base>ib.reserved_base
      ORDER BY CASE WHEN ?='batch_expiry_required' AND b.expiry_date IS NULL THEN 1 ELSE 0 END,
        CASE WHEN ?='batch_expiry_required' THEN b.expiry_date END,b.received_at,b.id`))
      .all(branchId,line.productId,at.slice(0,10),product.tracking_policy,product.tracking_policy,product.tracking_policy);
    for(const candidate of candidates) {
      if(remaining===0n) break;
      const available=BigInt(candidate.on_hand_base)-BigInt(candidate.reserved_base);
      const allocated=available<remaining?available:remaining;
      if(allocated<=0n) continue;
      const lineId=randomUUID();
      db.prepare(`INSERT INTO stock_reservation_lines(id,reservation_id,branch_id,location_id,product_id,batch_id,quantity_base,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(lineId,reservationId,branchId,candidate.location_id,line.productId,candidate.batch_id,allocated,at);
      changeBalance(db,{branchId,locationId:candidate.location_id,productId:line.productId,batchId:candidate.batch_id,
        reservedDelta:allocated,now:at});
      allocations.push({productId:line.productId,batchId:candidate.batch_id,locationId:candidate.location_id,quantityBase:allocated.toString(),
        expiryDate:candidate.expiry_date});
      remaining-=allocated;
    }
    if(remaining>0n) {
      const sum=rows=>String(rows.filter(row=>row.productId===line.productId).reduce((total,row)=>total+BigInt(row.quantityBase),0n));
      // The product is exhausted here, so what was allocated is all that was available.
      throw Object.assign(new RangeError(`Insufficient eligible stock for product ${line.productId}.`),{shortage:{
        productId:line.productId,requestedBase:sum(normalized),availableBase:sum(allocations)}});
    }
  }
  appendAudit(db,actorUserId,branchId,'inventory.reservation.created','stock_reservation',reservationId,
    {sourceType,sourceId:source,expiresAt:expiry,allocations},at);
  return {id:reservationId,status:'active',expiresAt:expiry,allocations};
}

export function reserveStockFefo(db,{actorUserId,branchId,sourceType='order',sourceId,lines,expiresAt,
  idempotencyKey,assertSourceAccess=null,now=new Date().toISOString()}) {
  const at=iso(now), expiry=iso(expiresAt,'expiresAt');
  if(expiry<=at) throw new TypeError('Reservation expiry must be in the future.');
  if(sourceType!=='order') throw new TypeError('M4 reservations must reference an order.');
  if(!Array.isArray(lines) || !lines.length || lines.length>100) throw new TypeError('Reservation lines are required.');
  const normalized=lines.map(line=>({productId:text(line.productId,'productId'),quantityBase:positive(line.quantityBase,'quantityBase').toString()}));
  return tx(db,{actorUserId,branchId,operation:'inventory.reservation.create',key:idempotencyKey,
    request:{sourceType,sourceId,lines:normalized,expiresAt:expiry},now:at},()=>
    reserveStockFefoWithinTransaction(db,{actorUserId,branchId,sourceType,sourceId,lines:normalized,
      expiresAt:expiry,assertSourceAccess,now:at}));
}

/**
 * Release an active stock reservation inside the caller's existing transaction.
 * Pass `skipPermissionCheck: true` only after the caller has already enforced
 * its own workflow authorization (e.g. defensive release inside rejectOrder).
 */
export function releaseStockReservationWithinTransaction(db,{actorUserId,branchId,reservationId,
  assertSourceAccess=null,skipPermissionCheck=false,now=new Date().toISOString()}) {
  const at=iso(now);
  if(!skipPermissionCheck) permission(db,actorUserId,branchId,'orders.reservation.manage');
  expireReservationsTx(db,branchId,actorUserId,at);
  const reservation=db.prepare('SELECT status,source_type,source_id FROM stock_reservations WHERE id=? AND branch_id=?').get(reservationId,branchId);
  if(!reservation) throw new Error('Reservation is unavailable.');
  if (assertSourceAccess && assertSourceAccess({db,action:'release',actorUserId,branchId,
    sourceType:reservation.source_type,sourceId:reservation.source_id,reservationId}) !== true) {
    const error=new Error('Reservation source is not authorized.'); error.code='RESERVATION_SOURCE_NOT_FOUND'; throw error;
  }
  if(reservation.status!=='active') return {id:reservationId,status:reservation.status,changed:false};
  const lines=readBigStatement(db.prepare('SELECT location_id,product_id,batch_id,quantity_base FROM stock_reservation_lines WHERE reservation_id=?')).all(reservationId);
  for(const line of lines) changeBalance(db,{branchId,locationId:line.location_id,productId:line.product_id,batchId:line.batch_id,
    reservedDelta:-BigInt(line.quantity_base),now:at});
  db.prepare("UPDATE stock_reservations SET status='released',released_at=?,released_by=? WHERE id=?")
    .run(at,actorUserId,reservationId);
  appendAudit(db,actorUserId,branchId,'inventory.reservation.released','stock_reservation',reservationId,{status:'released'},at);
  return {id:reservationId,status:'released',changed:true};
}

export function releaseStockReservation(db,{actorUserId,branchId,reservationId,idempotencyKey,
  assertSourceAccess=null,skipPermissionCheck=false,now=new Date().toISOString()}) {
  const at=iso(now);
  return tx(db,{actorUserId,branchId,operation:'inventory.reservation.release',key:idempotencyKey,request:{reservationId},now:at},()=>
    releaseStockReservationWithinTransaction(db,{actorUserId,branchId,reservationId,assertSourceAccess,skipPermissionCheck,now:at}));
}

export function listInventoryBalances(db,{branchId,productId=null,now=new Date().toISOString()}={}) {
  const at=iso(now);
  const rows=readBigStatement(db.prepare(`SELECT ib.location_id,sl.code AS location_code,sl.name AS location_name,
    ib.product_id,p.sku,p.name AS product_name,ib.batch_id,b.batch_number,b.expiry_date,b.status AS batch_status,
    ib.on_hand_base,
    COALESCE((SELECT SUM(srl.quantity_base) FROM stock_reservation_lines srl
      JOIN stock_reservations sr ON sr.id=srl.reservation_id
      WHERE srl.branch_id=ib.branch_id AND srl.location_id=ib.location_id
        AND srl.product_id=ib.product_id AND srl.batch_id=ib.batch_id
        AND sr.status='active' AND sr.expires_at>?),0) AS reserved_base
    FROM inventory_balances ib JOIN stock_locations sl ON sl.id=ib.location_id
    JOIN products p ON p.id=ib.product_id JOIN batches b ON b.id=ib.batch_id
    WHERE ib.branch_id=? AND (? IS NULL OR ib.product_id=?)
    ORDER BY p.normalized_sku,CASE WHEN b.expiry_date IS NULL THEN 1 ELSE 0 END,b.expiry_date,b.received_at,sl.code,b.id`))
    .all(at,branchId,productId,productId);
  return rows.map(r=>({...r,on_hand_base:String(r.on_hand_base),reserved_base:String(r.reserved_base),
    available_base:String(BigInt(r.on_hand_base)-BigInt(r.reserved_base)),
    is_expired:r.expiry_date!==null && r.expiry_date<=at.slice(0,10)}));
}

export function reconcileInventoryBalances(db,{actorUserId,branchId,now=new Date().toISOString(),idempotencyKey}) {
  const at=iso(now);
  return tx(db,{actorUserId,branchId,operation:'inventory.reconcile',key:idempotencyKey,request:{branchId},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    expireReservationsTx(db,branchId,actorUserId,at);
    const totals=new Map();
    const keyOf=(locationId,productId,batchId)=>[locationId,productId,batchId].join('|');
    const rows=readBigStatement(db.prepare(`SELECT sml.from_location_id,sml.to_location_id,sml.product_id,sml.batch_id,sml.quantity_base,sm.id AS movement_id
      FROM stock_movement_lines sml JOIN stock_movements sm ON sm.id=sml.movement_id
      WHERE sm.branch_id=? AND sm.status='posted' ORDER BY sm.occurred_at,sm.id,sml.id`)).all(branchId);
    for(const row of rows) {
      const qty=BigInt(row.quantity_base);
      if(row.from_location_id) {
        const key=keyOf(row.from_location_id,row.product_id,row.batch_id);
        const entry=totals.get(key)??{locationId:row.from_location_id,productId:row.product_id,batchId:row.batch_id,onHand:0n,lastMovementId:row.movement_id};
        entry.onHand-=qty; entry.lastMovementId=row.movement_id; totals.set(key,entry);
      }
      if(row.to_location_id) {
        const key=keyOf(row.to_location_id,row.product_id,row.batch_id);
        const entry=totals.get(key)??{locationId:row.to_location_id,productId:row.product_id,batchId:row.batch_id,onHand:0n,lastMovementId:row.movement_id};
        entry.onHand+=qty; entry.lastMovementId=row.movement_id; totals.set(key,entry);
      }
    }
    const reservations=readBigStatement(db.prepare(`SELECT srl.location_id,srl.product_id,srl.batch_id,srl.quantity_base
      FROM stock_reservation_lines srl JOIN stock_reservations sr ON sr.id=srl.reservation_id
      WHERE sr.branch_id=? AND sr.status='active' AND sr.expires_at>?`)).all(branchId,at);
    const reserved=new Map();
    for(const row of reservations) {
      const key=keyOf(row.location_id,row.product_id,row.batch_id);
      reserved.set(key,(reserved.get(key)??0n)+BigInt(row.quantity_base));
    }
    for(const [key,value] of totals) {
      value.reserved=reserved.get(key)??0n;
      if(value.onHand<0n || value.reserved>value.onHand || value.onHand>MAX || value.reserved>MAX) {
        throw new Error('Inventory ledger reconciliation found an invalid balance.');
      }
    }
    for(const [key,amount] of reserved) if(!totals.has(key) && amount>0n) throw new Error('Reservation references a batch/location with no ledger balance.');
    db.prepare('DELETE FROM inventory_balances WHERE branch_id=?').run(branchId);
    const insert=db.prepare(`INSERT INTO inventory_balances(branch_id,location_id,product_id,batch_id,on_hand_base,reserved_base,updated_at,last_movement_id)
      VALUES(?,?,?,?,?,?,?,?)`);
    for(const value of totals.values()) {
      if(value.onHand===0n && value.reserved===0n) continue;
      insert.run(branchId,value.locationId,value.productId,value.batchId,value.onHand,value.reserved,at,value.lastMovementId);
    }
    appendAudit(db,actorUserId,branchId,'inventory.balances.reconciled','inventory_balance',branchId,
      {balanceRows:totals.size},at);
    return {branchId,balanceRows:totals.size,reconciledAt:at};
  });
}


export function releaseQuarantinedStock(db,{actorUserId,branchId,batchId,productId,fromLocationId,toLocationId,
  quantityBase,inspectionDecision,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now), qty=positive(quantityBase,'quantityBase'), why=text(reason,'reason',500);
  if(inspectionDecision!=='saleable') throw new TypeError('An explicit saleable inspection decision is required.');
  return tx(db,{actorUserId,branchId,operation:'inventory.quarantine.release',key:idempotencyKey,
    request:{batchId,productId,fromLocationId,toLocationId,quantityBase:qty.toString(),inspectionDecision,reason:why},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    expireReservationsTx(db,branchId,actorUserId,at);
    const batch=readBigStatement(db.prepare('SELECT b.status,b.original_unit_cost_scaled,b.expiry_date,gr.source_type FROM batches b JOIN goods_receipt_lines grl ON grl.id=b.receipt_line_id JOIN goods_receipts gr ON gr.id=grl.receipt_id AND gr.branch_id=grl.branch_id WHERE b.id=? AND b.branch_id=? AND b.product_id=?'))
      .get(batchId,branchId,productId);
    const from=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(fromLocationId,branchId);
    const to=db.prepare('SELECT location_type,is_active FROM stock_locations WHERE id=? AND branch_id=?').get(toLocationId,branchId);
    if(!batch || !from || !to || from.is_active!==1 || to.is_active!==1 ||
      from.location_type!=='quarantine' || to.location_type!=='saleable') {
      throw new Error('Quarantine batch or destination location is unavailable.');
    }
    if(batch.status==='blocked' || batch.status==='expired' || (batch.expiry_date && batch.expiry_date<=at.slice(0,10))) throw new Error('Blocked or expired batches cannot be released.');
    const balance=readBigStatement(db.prepare(`SELECT on_hand_base,reserved_base FROM inventory_balances
      WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=?`)).get(branchId,fromLocationId,productId,batchId);
    if(!balance || BigInt(balance.on_hand_base)-BigInt(balance.reserved_base)<qty) {
      throw new RangeError('Insufficient quarantine quantity for inspection release.');
    }
    if(batch.status==='quarantine') db.prepare("UPDATE batches SET status='active' WHERE id=?").run(batchId);
    const movementId=randomUUID();
    addMovement(db,{id:movementId,branchId,type:'transfer',sourceType:'quarantine_release',sourceId:movementId,
      actorUserId,occurredAt:at,reason:why});
    movementLine(db,{movementId,branchId,productId,batchId,fromLocationId,toLocationId,
      quantityBase:qty,unitCostScaled:batch.original_unit_cost_scaled,now:at});
    postMovement(db,{id:movementId,actorUserId,now:at});
    changeBalance(db,{branchId,locationId:fromLocationId,productId,batchId,onHandDelta:-qty,movementId,now:at});
    changeBalance(db,{branchId,locationId:toLocationId,productId,batchId,onHandDelta:qty,movementId,now:at});
    const offsetControlKey=batch.source_type==='supplier'?'grni':batch.source_type==='opening'?'opening_balance_clearing':'inventory_variance';
    applyAdjustmentWacInTransaction(db,{actorUserId,branchId,movementId,productId,quantityBase:qty,direction:'gain',
      unitCostScaled:batch.original_unit_cost_scaled,offsetControlKey,now:at});
    appendAudit(db,actorUserId,branchId,'inventory.quarantine.released','stock_movement',movementId,
      {batchId,productId,fromLocationId,toLocationId,quantityBase:qty.toString(),inspectionDecision,reason:why},at);
    return {id:movementId,movementType:'transfer',quantityBase:qty.toString(),inspectionDecision};
  });
}

export function reverseStockMovement(db,{actorUserId,branchId,movementId,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now), why=text(reason,'reason',500);
  return tx(db,{actorUserId,branchId,operation:'inventory.movement.reverse',key:idempotencyKey,
    request:{movementId,reason:why},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    expireReservationsTx(db,branchId,actorUserId,at);
    const original=db.prepare('SELECT id,movement_type,source_type,source_id,reversal_of_id,status FROM stock_movements WHERE id=? AND branch_id=?')
      .get(movementId,branchId);
    if(!original || original.status!=='posted' || original.reversal_of_id!==null) throw new Error('Original stock movement is unavailable for reversal.');
    if(original.source_type==='supplier_return') throw new Error('Supplier return stock must be reversed through the supplier return workflow.');
    if(original.source_type==='sale' && db.prepare("SELECT 1 FROM invoices i JOIN sales s ON s.id=i.sale_id AND s.branch_id=i.branch_id WHERE s.id=? AND s.branch_id=? AND i.status='issued'").get(original.source_id,branchId))
      throw new Error('An invoiced sale cannot be reversed as a stock movement; use the approved sales return workflow.');
    const existing=db.prepare('SELECT id FROM stock_movements WHERE reversal_of_id=?').get(movementId);
    if(existing) throw new Error('Stock movement has already been reversed.');
    const lines=readBigStatement(db.prepare('SELECT * FROM stock_movement_lines WHERE movement_id=? AND branch_id=? ORDER BY id'))
      .all(movementId,branchId);
    if(!lines.length) throw new Error('Stock movement has no lines to reverse.');
    for(const line of lines) {
      const reverseFrom=line.to_location_id;
      const reverseTo=line.from_location_id;
      if(reverseFrom && reverseTo) {
        const fromType=db.prepare('SELECT location_type FROM stock_locations WHERE id=? AND branch_id=?').get(reverseFrom,branchId)?.location_type;
        const toType=db.prepare('SELECT location_type FROM stock_locations WHERE id=? AND branch_id=?').get(reverseTo,branchId)?.location_type;
        if(fromType==='quarantine' && toType==='saleable') {
          throw new Error('Movement reversal cannot bypass quarantine inspection release.');
        }
      }
      if(reverseTo) {
        const product=db.prepare('SELECT is_active FROM products WHERE id=?').get(line.product_id);
        if(!product || product.is_active!==1) {
          throw new Error('Archived products must be reactivated before a stock movement can restore inventory.');
        }
        const targetType=db.prepare('SELECT location_type FROM stock_locations WHERE id=? AND branch_id=?').get(reverseTo,branchId)?.location_type;
        if(targetType==='saleable') {
          const targetBatch=db.prepare('SELECT status,expiry_date FROM batches WHERE id=? AND branch_id=?').get(line.batch_id,branchId);
          if(!targetBatch || targetBatch.status!=='active' || (targetBatch.expiry_date && targetBatch.expiry_date<=at.slice(0,10))) {
            throw new Error('Blocked or expired stock cannot be restored to a saleable location.');
          }
        }
      }
      if(reverseFrom) {
        const balance=readBigStatement(db.prepare(`SELECT on_hand_base,reserved_base FROM inventory_balances
          WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=?`))
          .get(branchId,reverseFrom,line.product_id,line.batch_id);
        if(!balance || BigInt(balance.on_hand_base)-BigInt(balance.reserved_base)<BigInt(line.quantity_base)) {
          throw new RangeError('Insufficient unreserved stock to reverse the original movement.');
        }
      }
    }
    const reversalId=randomUUID();
    addMovement(db,{id:reversalId,branchId,type:'reversal',sourceType:'movement_reversal',sourceId:movementId,
      actorUserId,occurredAt:at,reason:why,reversalOfId:movementId});
    for(const line of lines) {
      const fromLocationId=line.to_location_id;
      const toLocationId=line.from_location_id;
      movementLine(db,{movementId:reversalId,branchId,productId:line.product_id,batchId:line.batch_id,
        fromLocationId,toLocationId,quantityBase:line.quantity_base,unitCostScaled:line.unit_cost_scaled,now:at});
      if(fromLocationId) changeBalance(db,{branchId,locationId:fromLocationId,productId:line.product_id,batchId:line.batch_id,
        onHandDelta:-BigInt(line.quantity_base),movementId:reversalId,now:at});
      if(toLocationId) changeBalance(db,{branchId,locationId:toLocationId,productId:line.product_id,batchId:line.batch_id,
        onHandDelta:BigInt(line.quantity_base),movementId:reversalId,now:at});
    }
    postMovement(db,{id:reversalId,actorUserId,now:at});
    const valuationReversal=applyMovementReversalWacInTransaction(db,{actorUserId,branchId,originalMovementId:movementId,
      reversalMovementId:reversalId,sourceType:original.source_type,sourceId:original.source_id,reason:why,now:at});
    appendAudit(db,actorUserId,branchId,'inventory.stock_movement.reversed','stock_movement',reversalId,
      {originalMovementId:movementId,reason:why,valuationReversal},at);
    return {id:reversalId,reversalOfId:movementId,status:'posted',lineCount:lines.length,...valuationReversal};
  });
}


export function listInventoryBatches(db,{branchId,productId=null,now=new Date().toISOString()}={}) {
  const at=iso(now);
  const rows=readBigStatement(db.prepare(`SELECT b.id,b.product_id,p.sku,p.name AS product_name,b.batch_number,
    b.expiry_date,b.manufactured_date,b.status,b.original_unit_cost_scaled,b.received_at,u.name AS unit,
    COALESCE(SUM(ib.on_hand_base),0) AS on_hand_base,
    COALESCE((SELECT SUM(srl.quantity_base) FROM stock_reservation_lines srl
      JOIN stock_reservations sr ON sr.id=srl.reservation_id
      WHERE srl.branch_id=b.branch_id AND srl.batch_id=b.id
        AND sr.status='active' AND sr.expires_at>?),0) AS reserved_base
    FROM batches b JOIN products p ON p.id=b.product_id JOIN units u ON u.id=p.base_unit_id
    LEFT JOIN inventory_balances ib ON ib.batch_id=b.id AND ib.branch_id=b.branch_id
    WHERE b.branch_id=? AND (? IS NULL OR b.product_id=?)
    GROUP BY b.id,p.sku,p.name
    ORDER BY CASE WHEN b.expiry_date IS NULL THEN 1 ELSE 0 END,b.expiry_date,b.received_at,b.id`))
    .all(at,branchId,productId,productId);
  return rows.map(row=>({...row,on_hand_base:String(row.on_hand_base),reserved_base:String(row.reserved_base),
    available_base:String(BigInt(row.on_hand_base)-BigInt(row.reserved_base)),
    original_unit_cost_scaled:String(row.original_unit_cost_scaled),
    is_expired:row.expiry_date!==null && row.expiry_date<=at.slice(0,10)}));
}


export function setBatchBlocked(db,{actorUserId,branchId,batchId,blocked,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now), why=text(reason,'reason',500);
  if(typeof blocked!=='boolean') throw new TypeError('blocked must be boolean.');
  return tx(db,{actorUserId,branchId,operation:'inventory.batch.block',key:idempotencyKey,
    request:{batchId,blocked,reason:why},now:at},()=>{
    permission(db,actorUserId,branchId,'inventory.adjust');
    expireReservationsTx(db,branchId,actorUserId,at);
    const batch=db.prepare('SELECT status,expiry_date FROM batches WHERE id=? AND branch_id=?').get(batchId,branchId);
    if(!batch) throw new Error('Batch is unavailable.');
    const target=blocked?'blocked':'active';
    if(batch.status===target) return {id:batchId,status:target,changed:false};
    if(blocked && batch.status!=='active') throw new Error('Only active batches can be blocked.');
    if(!blocked && batch.status!=='blocked') throw new Error('Only blocked batches can be reactivated.');
    if(!blocked && batch.expiry_date && batch.expiry_date<=at.slice(0,10)) throw new Error('Expired batches cannot be reactivated.');
    if(blocked) {
      const reserved=readBigStatement(db.prepare(`SELECT COALESCE(SUM(srl.quantity_base),0) AS reserved
        FROM stock_reservation_lines srl JOIN stock_reservations sr ON sr.id=srl.reservation_id
        WHERE srl.branch_id=? AND srl.batch_id=? AND sr.status='active' AND sr.expires_at>?`))
        .get(branchId,batchId,at).reserved;
      if(reserved>0n) throw new Error('Release active reservations before blocking this batch.');
    }
    db.prepare('UPDATE batches SET status=? WHERE id=?').run(target,batchId);
    appendAudit(db,actorUserId,branchId,blocked?'inventory.batch.blocked':'inventory.batch.unblocked',
      'batch',batchId,{status:target,reason:why},at);
    return {id:batchId,status:target,changed:true};
  });
}

/**
 * Post one sale issue inside a caller-owned SQLite transaction.
 * Caller must BEGIN IMMEDIATE and commit/rollback sale, issue and balance writes together.
 */
export function postSaleIssueWithinTransaction(db,{actorUserId,branchId,saleId,saleLines,reservationId=null,now=new Date().toISOString()}) {
  const at=iso(now);
  if(!Array.isArray(saleLines)||saleLines.length===0||saleLines.length>100) throw new TypeError('Sale lines are required.');
  const lines=saleLines.map(line=>({saleLineId:text(line.saleLineId,'saleLineId'),productId:text(line.productId,'productId'),
    baseQuantity:positive(line.baseQuantity,'baseQuantity')}));
  const sale=db.prepare('SELECT id,status,source_order_id FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId);
  if(!sale||sale.status!=='draft') throw new Error('A draft sale is required before stock issue.');
  expireReservationsTx(db,branchId,actorUserId,at);
  let reservation=null;
  if(reservationId) {
    reservation=db.prepare('SELECT id,status,source_type,source_id,expires_at FROM stock_reservations WHERE id=? AND branch_id=?')
      .get(reservationId,branchId);
    if(!reservation||reservation.status!=='active'||reservation.source_type!=='order'||reservation.source_id!==sale.source_order_id||Date.parse(reservation.expires_at)<=Date.parse(at)) {
      throw new Error('An active unexpired order reservation is required for conversion.');
    }
  }
  const allocations=[];
  if(reservation) {
    const held=readBigStatement(db.prepare(`SELECT srl.product_id,srl.batch_id,srl.location_id,srl.quantity_base,
      b.status AS batch_status,b.expiry_date,b.original_unit_cost_scaled,sl.location_type,sl.is_active
      FROM stock_reservation_lines srl JOIN batches b ON b.id=srl.batch_id AND b.branch_id=srl.branch_id AND b.product_id=srl.product_id
      JOIN stock_locations sl ON sl.id=srl.location_id AND sl.branch_id=srl.branch_id
      WHERE srl.reservation_id=? AND srl.branch_id=? ORDER BY srl.product_id,srl.id`)).all(reservationId,branchId);
    const heldByProduct=new Map();
    for(const item of held) {
      if(item.batch_status!=='active'||(item.expiry_date&&item.expiry_date<=at.slice(0,10))||item.location_type!=='saleable'||Number(item.is_active)!==1) {
        throw new Error('Reserved stock is no longer eligible for sale issue.');
      }
      const quantity=BigInt(item.quantity_base);
      const current=readBigStatement(db.prepare(`SELECT on_hand_base,reserved_base FROM inventory_balances
        WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=?`)).get(branchId,item.location_id,item.product_id,item.batch_id);
      if(!current||BigInt(current.on_hand_base)<quantity||BigInt(current.reserved_base)<quantity) throw new RangeError('Reserved stock projection is inconsistent.');
      const list=heldByProduct.get(item.product_id)||[];
      list.push({...item,remaining:quantity});
      heldByProduct.set(item.product_id,list);
    }
    const requestedByProduct=new Map();
    for(const line of lines) requestedByProduct.set(line.productId,(requestedByProduct.get(line.productId)||0n)+line.baseQuantity);
    for(const [productId,quantity] of requestedByProduct) {
      const available=(heldByProduct.get(productId)||[]).reduce((sum,item)=>sum+item.remaining,0n);
      if(available!==quantity) throw new Error('Reservation quantities do not match the sale lines.');
    }
    for(const line of lines) {
      let remaining=line.baseQuantity;
      for(const item of heldByProduct.get(line.productId)||[]) {
        if(remaining===0n) break;
        const take=item.remaining<remaining?item.remaining:remaining;
        if(take===0n) continue;
        allocations.push({saleLineId:line.saleLineId,productId:line.productId,batchId:item.batch_id,locationId:item.location_id,
          quantityBase:take,unitCostScaled:BigInt(item.original_unit_cost_scaled)});
        item.remaining-=take;
        remaining-=take;
      }
      if(remaining!==0n) throw new Error('Reservation allocations could not be matched to sale lines.');
    }
  } else {
    const allocatedByBin=new Map();
    for(const line of lines) {
      const product=db.prepare('SELECT tracking_policy,is_active FROM products WHERE id=?').get(line.productId);
      if(!product||product.is_active!==1) throw new Error('Sale product is unavailable.');
      let remaining=line.baseQuantity;
      const candidates=readBigStatement(db.prepare(`SELECT b.id AS batch_id,b.expiry_date,b.received_at,b.original_unit_cost_scaled,
        ib.location_id,ib.on_hand_base,ib.reserved_base
        FROM inventory_balances ib JOIN batches b ON b.id=ib.batch_id AND b.branch_id=ib.branch_id AND b.product_id=ib.product_id
        JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id
        WHERE ib.branch_id=? AND ib.product_id=? AND sl.is_active=1 AND sl.location_type='saleable'
          AND b.status='active' AND (b.expiry_date IS NULL OR b.expiry_date>?)
          AND (?<>'batch_expiry_required' OR b.expiry_date IS NOT NULL)
          AND ib.on_hand_base>ib.reserved_base
        ORDER BY CASE WHEN ?='batch_expiry_required' AND b.expiry_date IS NULL THEN 1 ELSE 0 END,
          CASE WHEN ?='batch_expiry_required' THEN b.expiry_date END,b.received_at,b.id`))
        .all(branchId,line.productId,at.slice(0,10),product.tracking_policy,product.tracking_policy,product.tracking_policy);
      for(const item of candidates) {
        if(remaining===0n) break;
        const allocationKey=item.location_id+'|'+line.productId+'|'+item.batch_id;
        const already=allocatedByBin.get(allocationKey)||0n;
        const available=BigInt(item.on_hand_base)-BigInt(item.reserved_base)-already;
        const take=available<remaining?available:remaining;
        if(take<=0n) continue;
        allocations.push({saleLineId:line.saleLineId,productId:line.productId,batchId:item.batch_id,locationId:item.location_id,
          quantityBase:take,unitCostScaled:BigInt(item.original_unit_cost_scaled)});
        allocatedByBin.set(allocationKey,already+take);
        remaining-=take;
      }
      if(remaining>0n) {
        const sum=values=>String(values.reduce((total,value)=>total+value,0n));
        throw Object.assign(new RangeError('Insufficient eligible stock for sale product '+line.productId+'.'),{shortage:{
          productId:line.productId,
          requestedBase:sum(lines.filter(other=>other.productId===line.productId).map(other=>other.baseQuantity)),
          availableBase:sum(candidates.map(item=>BigInt(item.on_hand_base)-BigInt(item.reserved_base)))
        }});
      }
    }
  }
  const movementId=randomUUID();
  addMovement(db,{id:movementId,branchId,type:'issue',sourceType:'sale',sourceId:saleId,actorUserId,occurredAt:at,reason:'sale_posted'});
  const movementLines=[];
  for(const allocation of allocations) {
    const current=readBigStatement(db.prepare(`SELECT on_hand_base,reserved_base FROM inventory_balances
      WHERE branch_id=? AND location_id=? AND product_id=? AND batch_id=?`))
      .get(branchId,allocation.locationId,allocation.productId,allocation.batchId);
    const q=allocation.quantityBase;
    if(!current||BigInt(current.on_hand_base)<q||BigInt(current.reserved_base)<(reservation?q:0n)||
      (!reservation&&BigInt(current.on_hand_base)-BigInt(current.reserved_base)<q)) {
      throw new RangeError('Available inventory changed before sale posting.');
    }
    const movementLineResult=movementLine(db,{movementId,branchId,productId:allocation.productId,batchId:allocation.batchId,
      fromLocationId:allocation.locationId,quantityBase:q,unitCostScaled:allocation.unitCostScaled,now:at});
    changeBalance(db,{branchId,locationId:allocation.locationId,productId:allocation.productId,batchId:allocation.batchId,
      onHandDelta:-q,reservedDelta:reservation?-q:0n,movementId,now:at});
    movementLines.push({...allocation,movementLineId:movementLineResult.id,unitCostScaled:movementLineResult.unitCostScaled,
      lineValueScaled:movementLineResult.lineValueScaled,quantityBase:q.toString()});
  }
  if(reservation) {
    const changed=db.prepare(`UPDATE stock_reservations SET status='consumed',released_at=?,released_by=?
      WHERE id=? AND branch_id=? AND status='active'`).run(at,actorUserId,reservationId,branchId);
    if(changed.changes!==1) throw new Error('Reservation was not consumed exactly once.');
    appendAudit(db,actorUserId,branchId,'inventory.reservation.consumed','stock_reservation',reservationId,{saleId},at);
  }
  postMovement(db,{id:movementId,actorUserId,now:at});
  appendAudit(db,actorUserId,branchId,'inventory.sale_issue.posted','stock_movement',movementId,
    {saleId,reservationId,lines:movementLines.map(x=>({productId:x.productId,batchId:x.batchId,quantityBase:x.quantityBase}))},at);
  return {movementId,allocations:movementLines};
}
