import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { applySaleIssueWacInTransaction } from '../accounting/wac.js';
import { convertToBase } from '../catalog/quantity.js';
import { resolveProductPrice } from '../catalog/service.js';
import { postSaleIssueWithinTransaction } from '../inventory/sale-issue.js';

const MAX=9_223_372_036_854_775_807n;
export class SaleConflictError extends Error { constructor(message='Sale state conflicts with this command.') { super(message); this.code='SALE_CONFLICT'; } }
export class SaleIdempotencyError extends Error { constructor() { super('Idempotency key conflicts with a different sale request.'); this.code='IDEMPOTENCY_CONFLICT'; } }
function iso(value) { if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value) throw new TypeError('Timestamp must be normalized UTC ISO-8601.'); return value; }
function text(value,name,max=160) { if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new TypeError(name+' is required and must not exceed '+max+' characters.'); return value.trim(); }
function positive(value,name) { const n=typeof value==='bigint'?value:(typeof value==='string'&&/^\\d+$/.test(value)?BigInt(value):(typeof value==='number'&&Number.isSafeInteger(value)?BigInt(value):0n)); if(n<=0n||n>MAX) throw new RangeError(name+' must be a positive SQLite integer.'); return n; }
function canonical(value) { if(Array.isArray(value)) return value.map(canonical); if(value&&typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])); return value; }
function hash(value) { return createHash('sha256').update(JSON.stringify(canonical(value??{}))).digest('hex'); }
function roundHalfEven(numerator,denominator) {
  const q=numerator/denominator,r=numerator%denominator,twice=r*2n;
  if(twice>denominator||(twice===denominator&&q%2n===1n)) return q+1n;
  return q;
}
function command(db,{actorUserId,branchId,operation,idempotencyKey,request,now},work) {
  const key=text(idempotencyKey,'Idempotency-Key',128);
  if(key.length<8) throw new TypeError('Idempotency-Key must contain at least 8 characters.');
  const scope=actorUserId+':'+branchId,requestHash=hash(request);
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing=db.prepare('SELECT request_hash,status,response_json,expires_at FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?')
      .get(scope,operation,key);
    if(existing&&existing.expires_at>now) {
      if(existing.request_hash!==requestHash||existing.status!=='succeeded'||!existing.response_json) throw new SaleIdempotencyError();
      const replay=JSON.parse(existing.response_json); db.exec('COMMIT'); return replay;
    }
    if(existing) db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?').run(scope,operation,key);
    db.prepare("INSERT INTO idempotency_keys(id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,created_at,expires_at) VALUES(?,?,?,?,?,?,'processing',?,?)")
      .run(randomUUID(),actorUserId,scope,operation,key,requestHash,now,new Date(Date.parse(now)+30*86400000).toISOString());
    const result=work();
    db.prepare("UPDATE idempotency_keys SET status='succeeded',resource_type='sale',resource_id=?,response_json=? WHERE client_scope=? AND operation=? AND idempotency_key=?")
      .run(result.id??result.saleId??null,JSON.stringify(result),scope,operation,key);
    db.exec('COMMIT'); return result;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
function audit(db,{actorUserId,branchId,action,entityType,entityId,after,now}) {
  appendAuditEvent(db,{actorUserId,branchId,action,entityType,entityId,after,requestId:randomUUID(),occurredAt:now});
}
function saleNumber(db,branchId,now) {
  db.prepare("INSERT OR IGNORE INTO document_sequences(branch_id,document_type,prefix,current_value,updated_at) VALUES(?,'sale','SAL',0,?)").run(branchId,now);
  const row=db.prepare("UPDATE document_sequences SET current_value=current_value+1,updated_at=? WHERE branch_id=? AND document_type='sale' RETURNING prefix,current_value").get(now,branchId);
  return row.prefix+'-'+String(row.current_value).padStart(6,'0');
}
function productSnapshot(db,{branchId,productId,productUnitId,currencyCode,quantityNumerator,quantityDenominator,now}) {
  const product=db.prepare(`SELECT p.id,p.sku,p.name,p.is_active,pu.id AS product_unit_id,pu.version_no,
    CAST(pu.to_base_numerator AS TEXT) AS conversion_numerator,CAST(pu.to_base_denominator AS TEXT) AS conversion_denominator,
    pu.can_sell,pu.valid_from,pu.valid_to,u.precision_policy,u.is_active AS unit_active
    FROM products p JOIN product_units pu ON pu.product_id=p.id JOIN units u ON u.id=pu.unit_id
    WHERE p.id=? AND pu.id=?`).get(productId,productUnitId);
  if(!product||product.is_active!==1||product.unit_active!==1||product.can_sell!==1||
    product.valid_from>now||(product.valid_to!==null&&product.valid_to<=now)) throw new SaleConflictError('Product or sellable unit is unavailable.');
  const base=convertToBase({quantityNumerator,quantityDenominator,conversionNumerator:product.conversion_numerator,
    conversionDenominator:product.conversion_denominator,precisionPolicy:product.precision_policy});
  const price=resolveProductPrice(db,{branchId,productId,productUnitId,currencyCode,at:now});
  if(!price) throw new SaleConflictError('No effective price is configured for this product unit and currency.');
  const sourceRow=price.source==='branch'
    ?db.prepare('SELECT id FROM branch_prices WHERE branch_id=? AND product_id=? AND product_unit_id=? AND currency_code=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)').get(branchId,productId,productUnitId,currencyCode,now,now)
    :db.prepare('SELECT id FROM product_prices WHERE product_id=? AND product_unit_id=? AND currency_code=? AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)').get(productId,productUnitId,currencyCode,now,now);
  if(!sourceRow) throw new SaleConflictError('Effective price record is unavailable.');
  const unitPrice=BigInt(price.amountMinor);
  const subtotal=roundHalfEven(unitPrice*BigInt(quantityNumerator),BigInt(quantityDenominator));
  if(subtotal>MAX) throw new RangeError('Sale line total exceeds SQLite integer range.');
  return {product,base,unitPrice,subtotal,priceSource:price.source,priceId:sourceRow.id};
}
function insertSaleLine(db,{saleId,branchId,lineNo,snapshot,currencyCode,quantityNumerator,quantityDenominator,taxMinor=0n,now}) {
  const id=randomUUID(),lineTotal=snapshot.subtotal+taxMinor;
  if(lineTotal>MAX) throw new RangeError('Sale line total exceeds SQLite integer range.');
  db.prepare(`INSERT INTO sale_lines(id,sale_id,branch_id,line_no,product_id,product_unit_id,unit_version_no,
    conversion_numerator,conversion_denominator,entered_quantity_numerator,entered_quantity_denominator,base_quantity,
    sku_snapshot,product_name_snapshot,unit_price_minor,line_subtotal_minor,discount_minor,tax_minor,line_total_minor,
    currency_code,price_source,price_id,quoted_at,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?)`)
    .run(id,saleId,branchId,lineNo,snapshot.product.id,snapshot.product.product_unit_id,snapshot.product.version_no,
      BigInt(snapshot.product.conversion_numerator),BigInt(snapshot.product.conversion_denominator),BigInt(quantityNumerator),
      BigInt(quantityDenominator),snapshot.base,snapshot.product.sku,snapshot.product.name,snapshot.unitPrice,
      snapshot.subtotal,taxMinor,lineTotal,currencyCode,snapshot.priceSource,snapshot.priceId,now,now);
  return {id,productId:snapshot.product.id,baseQuantity:String(snapshot.base),unitPriceMinor:String(snapshot.unitPrice),
    lineTotalMinor:String(lineTotal)};
}
function validateSaleBeforePost(db,sale,lines,now) {
  let calculatedTotal=0n;
  for(const line of lines) {
    if(line.currency_code!==sale.currency_code) throw new SaleConflictError('Sale line currency does not match its sale.');
    const product=db.prepare(`SELECT p.is_active,pu.version_no,CAST(pu.to_base_numerator AS TEXT) AS to_base_numerator,CAST(pu.to_base_denominator AS TEXT) AS to_base_denominator,pu.can_sell,
      pu.valid_from,pu.valid_to,u.is_active AS unit_active,u.precision_policy
      FROM products p JOIN product_units pu ON pu.id=? AND pu.product_id=p.id
      JOIN units u ON u.id=pu.unit_id WHERE p.id=?`).get(line.product_unit_id,line.product_id);
    if(!product||product.is_active!==1) throw new SaleConflictError('Sale product is no longer active.');
    if(sale.source_type==='pos') {
      if(product.unit_active!==1||product.can_sell!==1||product.valid_from>now||(product.valid_to!==null&&product.valid_to<=now)||
        Number(product.version_no)!==Number(line.unit_version_no)||
        BigInt(product.to_base_numerator)!==BigInt(line.conversion_numerator)||
        BigInt(product.to_base_denominator)!==BigInt(line.conversion_denominator)) {
        throw new SaleConflictError('The product unit changed or is no longer sellable; refresh the draft.');
      }
      const price=line.price_source==='branch'
        ?db.prepare('SELECT CAST(amount_minor AS TEXT) AS amount_minor,valid_from,valid_to FROM branch_prices WHERE id=? AND branch_id=?').get(line.price_id,sale.branch_id)
        :db.prepare('SELECT CAST(amount_minor AS TEXT) AS amount_minor,valid_from,valid_to FROM product_prices WHERE id=?').get(line.price_id);
      if(!price||price.valid_from>now||(price.valid_to!==null&&price.valid_to<=now)||BigInt(price.amount_minor)!==BigInt(line.unit_price_minor)) {
        throw new SaleConflictError('The quoted price is no longer effective; refresh the sale draft.');
      }
    }
    const exactBase=convertToBase({quantityNumerator:line.entered_quantity_numerator,quantityDenominator:line.entered_quantity_denominator,
      conversionNumerator:line.conversion_numerator,conversionDenominator:line.conversion_denominator,precisionPolicy:product.precision_policy});
    if(exactBase.toString()!==line.base_quantity) throw new SaleConflictError('Sale line base quantity does not match its exact unit snapshot.');
    const subtotal=BigInt(line.line_subtotal_minor),discount=BigInt(line.discount_minor),tax=BigInt(line.tax_minor),total=BigInt(line.line_total_minor);
    if(subtotal-discount+tax!==total||discount>subtotal) throw new SaleConflictError('Sale line totals are inconsistent.');
    calculatedTotal+=total;
    if(calculatedTotal>MAX) throw new RangeError('Sale total exceeds SQLite integer range.');
  }
  if(calculatedTotal+BigInt(sale.delivery_fee_minor??'0')!==BigInt(sale.total_minor)) throw new SaleConflictError('Sale header total does not match its immutable lines.');
}

function postSaleInTransaction(db,{actorUserId,branchId,saleId,reservationId=null,now}) {
  const sale=db.prepare("SELECT id,branch_id,status,source_order_id,source_type,currency_code,CAST(subtotal_minor AS TEXT) AS subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,CAST(tax_minor AS TEXT) AS tax_minor,CAST(delivery_fee_minor AS TEXT) AS delivery_fee_minor,CAST(total_minor AS TEXT) AS total_minor FROM sales WHERE id=? AND branch_id=?").get(saleId,branchId);
  if(!sale||sale.status!=='draft') throw new SaleConflictError('Only a draft sale can be posted.');
  const lineStatement=db.prepare(`SELECT id AS sale_line_id,id,product_id,product_unit_id,unit_version_no,
    CAST(conversion_numerator AS TEXT) AS conversion_numerator,CAST(conversion_denominator AS TEXT) AS conversion_denominator,
    CAST(entered_quantity_numerator AS TEXT) AS entered_quantity_numerator,
    CAST(entered_quantity_denominator AS TEXT) AS entered_quantity_denominator,CAST(base_quantity AS TEXT) AS base_quantity,
    CAST(line_total_minor AS TEXT) AS line_total_minor,
    CAST(line_subtotal_minor AS TEXT) AS line_subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,
    CAST(tax_minor AS TEXT) AS tax_minor,CAST(unit_price_minor AS TEXT) AS unit_price_minor,currency_code,price_source,price_id
    FROM sale_lines WHERE sale_id=? AND branch_id=? ORDER BY line_no`);
  const lines=lineStatement.all(saleId,branchId);
  if(!lines.length) throw new SaleConflictError('A sale must contain at least one line.');
  validateSaleBeforePost(db,sale,lines,now);
  const issue=postSaleIssueWithinTransaction(db,{actorUserId,branchId,saleId,saleLines:lines.map(x=>({
    saleLineId:x.sale_line_id,productId:x.product_id,baseQuantity:String(x.base_quantity)})),reservationId,now});
  const issueId=randomUUID();
  db.prepare("INSERT INTO sale_issues(id,branch_id,sale_id,stock_movement_id,status,posted_by,posted_at) VALUES(?,?,?,?, 'posted',?,?)")
    .run(issueId,branchId,saleId,issue.movementId,actorUserId,now);
  const insertIssueLine=db.prepare(`INSERT INTO sale_issue_lines(id,sale_issue_id,branch_id,sale_line_id,product_id,
    stock_movement_line_id,batch_id,location_id,quantity_base,unit_cost_scaled,line_value_scaled,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  for(const allocation of issue.allocations) {
    insertIssueLine.run(randomUUID(),issueId,branchId,allocation.saleLineId,allocation.productId,allocation.movementLineId,
      allocation.batchId,allocation.locationId,BigInt(allocation.quantityBase),BigInt(allocation.unitCostScaled),
      BigInt(allocation.lineValueScaled),now);
  }
  const posted=db.prepare("UPDATE sales SET status='posted',posted_by=?,posted_at=?,updated_at=? WHERE id=? AND branch_id=? AND status='draft'")
    .run(actorUserId,now,now,saleId,branchId);
  if(posted.changes!==1) throw new SaleConflictError('Sale could not be posted exactly once.');
  applySaleIssueWacInTransaction(db,{actorUserId,branchId,saleIssueId:issueId,now});
  db.prepare('INSERT INTO sale_events(id,sale_id,branch_id,event_type,from_status,to_status,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),saleId,branchId,'posted','draft','posted',JSON.stringify({issueId,movementId:issue.movementId,reservationId}),actorUserId,now);
  audit(db,{actorUserId,branchId,action:'sales.sale.posted',entityType:'sale',entityId:saleId,
    after:{saleNumber:db.prepare('SELECT sale_number FROM sales WHERE id=?').get(saleId).sale_number,issueId,movementId:issue.movementId,totalMinor:String(sale.total_minor)},now});
  return {id:saleId,status:'posted',issueId,movementId:issue.movementId,totalMinor:String(sale.total_minor)};
}

export function createSale(db,{actorUserId,branchId,currencyCode='YER',customerId=null,lines,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  if(!Array.isArray(lines)||!lines.length||lines.length>100) throw new TypeError('Between 1 and 100 sale lines are required.');
  const normalized=lines.map(line=>({productId:text(line.productId,'productId',64),productUnitId:text(line.productUnitId,'productUnitId',64),
    quantityNumerator:positive(line.quantityNumerator,'quantityNumerator').toString(),
    quantityDenominator:positive(line.quantityDenominator??1,'quantityDenominator').toString()}));
  return command(db,{actorUserId,branchId,operation:'sales.create',idempotencyKey,request:{currencyCode,customerId,lines:normalized},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'sales.sale.create',branchId});
    const currency=db.prepare('SELECT minor_unit_scale FROM currencies WHERE code=? AND is_active=1').get(currencyCode);
    if(!currency) throw new TypeError('An active currency is required.');
    if(customerId&&!db.prepare('SELECT 1 FROM customer_branch_access WHERE customer_id=? AND branch_id=?').get(customerId,branchId)) throw new SaleConflictError('Customer is unavailable to this branch.');
    const saleId=randomUUID(),number=saleNumber(db,branchId,at);
    db.prepare(`INSERT INTO sales(id,branch_id,sale_number,source_type,customer_id,currency_code,currency_minor_scale,status,created_by,created_at,updated_at)
      VALUES(?,?,?,'pos',?,?,?,'draft',?,?,?)`).run(saleId,branchId,number,customerId,currencyCode,currency.minor_unit_scale,actorUserId,at,at);
    const saved=[];
    for(let i=0;i<normalized.length;i++) {
      const line=normalized[i];
      const snapshot=productSnapshot(db,{branchId,...line,currencyCode,now:at});
      saved.push(insertSaleLine(db,{saleId,branchId,lineNo:i+1,snapshot,currencyCode,quantityNumerator:line.quantityNumerator,quantityDenominator:line.quantityDenominator,now:at}));
    }
    const subtotal=saved.reduce((sum,line)=>sum+BigInt(line.lineTotalMinor),0n);
    if(subtotal>MAX) throw new RangeError('Sale total exceeds SQLite integer range.');
    db.prepare('UPDATE sales SET subtotal_minor=?,total_minor=?,updated_at=? WHERE id=?').run(subtotal,subtotal,at,saleId);
    db.prepare('INSERT INTO sale_events(id,sale_id,branch_id,event_type,to_status,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(randomUUID(),saleId,branchId,'created','draft',JSON.stringify({lineCount:saved.length}),actorUserId,at);
    audit(db,{actorUserId,branchId,action:'sales.sale.created',entityType:'sale',entityId:saleId,after:{saleNumber:number,lineCount:saved.length,totalMinor:String(subtotal)},now:at});
    return {id:saleId,saleNumber:number,status:'draft',currencyCode,totalMinor:String(subtotal),lines:saved};
  });
}

export function postSale(db,{actorUserId,branchId,saleId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return command(db,{actorUserId,branchId,operation:'sales.post',idempotencyKey,request:{saleId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'sales.sale.post',branchId});
    const result=postSaleInTransaction(db,{actorUserId,branchId,saleId,now:at});
    return result;
  });
}

export function convertOrderToSale(db,{actorUserId,branchId,orderId,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now);
  return command(db,{actorUserId,branchId,operation:'sales.convert_order',idempotencyKey,request:{orderId},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'sales.sale.post',branchId});
    const order=db.prepare("SELECT o.id,o.status,o.customer_id,o.currency_code,c.minor_unit_scale,CAST(o.tax_minor AS TEXT) AS tax_minor,CAST(o.delivery_fee_minor AS TEXT) AS delivery_fee_minor FROM orders o JOIN currencies c ON c.code=o.currency_code WHERE o.id=? AND o.branch_id=?").get(orderId,branchId);
    if(!order||order.status!=='ready') throw new SaleConflictError('Only a ready order can be converted to a sale.');
    const reservation=db.prepare("SELECT id,status,expires_at FROM stock_reservations WHERE branch_id=? AND source_type='order' AND source_id=?")
      .get(branchId,orderId);
    if(!reservation||reservation.status!=='active'||Date.parse(reservation.expires_at)<=Date.parse(at)) throw new SaleConflictError('An active unexpired reservation is required.');
    const orderLineStatement=db.prepare('SELECT * FROM order_lines WHERE order_id=? AND branch_id=? ORDER BY line_no');
    orderLineStatement.setReadBigInts(true);
    const orderLines=orderLineStatement.all(orderId,branchId);
    if(!orderLines.length||orderLines.some(line=>line.quoted_unit_price_minor===null)) throw new SaleConflictError('Every order line must have a server-calculated price quote.');
    // The order-level tax approved at checkout is apportioned across sale lines
    // (cumulative floor, remainder on the last line) so header and line totals
    // reconcile exactly; the delivery fee stays a sale-level charge.
    const orderTaxMinor=BigInt(order.tax_minor??'0'),orderFeeMinor=BigInt(order.delivery_fee_minor??'0');
    if(orderTaxMinor<0n||orderFeeMinor<0n) throw new SaleConflictError('Order charge amounts are invalid.');
    const subtotals=orderLines.map(line=>{
      const subtotal=roundHalfEven(BigInt(line.quoted_unit_price_minor)*BigInt(line.entered_quantity_numerator),BigInt(line.entered_quantity_denominator));
      if(subtotal>MAX) throw new RangeError('Sale line total exceeds SQLite integer range.');
      return subtotal;
    });
    const merchandiseTotal=subtotals.reduce((sum,value)=>sum+value,0n);
    if(merchandiseTotal>MAX) throw new RangeError('Sale total exceeds SQLite integer range.');
    const lineTaxes=new Array(orderLines.length).fill(0n);
    if(orderTaxMinor>0n) {
      let cumulative=0n,applied=0n;
      for(let i=0;i<subtotals.length;i++) {
        cumulative+=subtotals[i];
        const target=i===subtotals.length-1?orderTaxMinor:
          merchandiseTotal>0n?(orderTaxMinor*cumulative)/merchandiseTotal:0n;
        lineTaxes[i]=target-applied;applied=target;
      }
    }
    const total=merchandiseTotal+orderTaxMinor+orderFeeMinor;
    if(total>MAX) throw new RangeError('Sale total exceeds SQLite integer range.');
    const saleId=randomUUID(),number=saleNumber(db,branchId,at);
    db.prepare(`INSERT INTO sales(id,branch_id,sale_number,source_type,source_order_id,reservation_id,customer_id,currency_code,currency_minor_scale,status,created_by,created_at,updated_at)
      VALUES(?,?,?,'order',?,?,?,?,?,'draft',?,?,?)`).run(saleId,branchId,number,orderId,reservation.id,order.customer_id,order.currency_code,order.minor_unit_scale,actorUserId,at,at);
    const saved=[];
    for(let i=0;i<orderLines.length;i++) {
      const line=orderLines[i],price=BigInt(line.quoted_unit_price_minor);
      const snapshot={product:{id:line.product_id,product_unit_id:line.product_unit_id,version_no:line.unit_version_no,
        conversion_numerator:String(line.conversion_numerator),conversion_denominator:String(line.conversion_denominator),
        sku:line.sku_snapshot,name:line.product_name_snapshot},base:BigInt(line.base_quantity),unitPrice:price,subtotal:subtotals[i],
        priceSource:line.price_source,priceId:'order-quote:'+orderId+':'+line.line_no};
      saved.push(insertSaleLine(db,{saleId,branchId,lineNo:i+1,snapshot,currencyCode:order.currency_code,
        quantityNumerator:String(line.entered_quantity_numerator),quantityDenominator:String(line.entered_quantity_denominator),
        taxMinor:lineTaxes[i],now:at}));
    }
    db.prepare('UPDATE sales SET subtotal_minor=?,discount_minor=0,tax_minor=?,delivery_fee_minor=?,total_minor=?,updated_at=? WHERE id=?')
      .run(merchandiseTotal,orderTaxMinor,orderFeeMinor,total,at,saleId);
    db.prepare('INSERT INTO sale_events(id,sale_id,branch_id,event_type,to_status,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(randomUUID(),saleId,branchId,'created_from_order','draft',JSON.stringify({orderId,reservationId:reservation.id}),actorUserId,at);
    const result=postSaleInTransaction(db,{actorUserId,branchId,saleId,reservationId:reservation.id,now:at});
    db.prepare('INSERT INTO sale_events(id,sale_id,branch_id,event_type,from_status,to_status,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),saleId,branchId,'order_converted','draft','posted',JSON.stringify({orderId,reservationId:reservation.id}),actorUserId,at);
    db.prepare('UPDATE orders SET updated_by=?,updated_at=? WHERE id=? AND branch_id=?').run(actorUserId,at,orderId,branchId);
    db.prepare('INSERT INTO order_events(id,order_id,branch_id,event_type,from_status,to_status,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),orderId,branchId,'sale_converted','ready','ready',JSON.stringify({saleId,reservationId:reservation.id}),actorUserId,at);
    audit(db,{actorUserId,branchId,action:'orders.sale_converted',entityType:'order',entityId:orderId,
      after:{saleId,reservationId:reservation.id},now:at});
    return {...result,saleNumber:number,sourceOrderId:orderId};
  });
}

export function cancelSale(db,{actorUserId,branchId,saleId,reason,idempotencyKey,now=new Date().toISOString()}) {
  const at=iso(now),why=text(reason,'reason',500);
  return command(db,{actorUserId,branchId,operation:'sales.cancel',idempotencyKey,request:{saleId,reason:why},now:at},()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'sales.sale.create',branchId});
    const sale=db.prepare('SELECT status FROM sales WHERE id=? AND branch_id=?').get(saleId,branchId);
    if(!sale) throw new SaleConflictError('Sale is unavailable.');
    if(sale.status==='cancelled') return {id:saleId,status:'cancelled',changed:false};
    if(sale.status!=='draft') throw new SaleConflictError('Only draft sales can be cancelled.');
    db.prepare("UPDATE sales SET status='cancelled',updated_at=? WHERE id=? AND branch_id=? AND status='draft'").run(at,saleId,branchId);
    db.prepare('INSERT INTO sale_events(id,sale_id,branch_id,event_type,from_status,to_status,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),saleId,branchId,'cancelled','draft','cancelled',JSON.stringify({reason:why}),actorUserId,at);
    audit(db,{actorUserId,branchId,action:'sales.sale.cancelled',entityType:'sale',entityId:saleId,after:{status:'cancelled',reason:why},now:at});
    return {id:saleId,status:'cancelled',changed:true};
  });
}

export function getSale(db,{branchId,saleId}) {
  const sale=db.prepare(`SELECT id,branch_id,sale_number,source_type,source_order_id,reservation_id,customer_id,currency_code,currency_minor_scale,status,
    CAST(subtotal_minor AS TEXT) AS subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,
    CAST(tax_minor AS TEXT) AS tax_minor,CAST(delivery_fee_minor AS TEXT) AS delivery_fee_minor,
    CAST(total_minor AS TEXT) AS total_minor,
    created_by,posted_by,created_at,posted_at,updated_at
    FROM sales WHERE id=? AND branch_id=?`).get(saleId,branchId);
  if(!sale) return null;
  const lines=db.prepare(`SELECT id,sale_id,branch_id,line_no,product_id,product_unit_id,unit_version_no,
    CAST(conversion_numerator AS TEXT) AS conversion_numerator,CAST(conversion_denominator AS TEXT) AS conversion_denominator,
    CAST(entered_quantity_numerator AS TEXT) AS entered_quantity_numerator,
    CAST(entered_quantity_denominator AS TEXT) AS entered_quantity_denominator,CAST(base_quantity AS TEXT) AS base_quantity,
    (SELECT u.name FROM product_units pu JOIN units u ON u.id=pu.unit_id WHERE pu.id=sale_lines.product_unit_id) AS unit_name,
    sku_snapshot,product_name_snapshot,CAST(unit_price_minor AS TEXT) AS unit_price_minor,
    CAST(line_subtotal_minor AS TEXT) AS line_subtotal_minor,CAST(discount_minor AS TEXT) AS discount_minor,
    CAST(tax_minor AS TEXT) AS tax_minor,CAST(line_total_minor AS TEXT) AS line_total_minor,
    currency_code,price_source,price_id,quoted_at,created_at
    FROM sale_lines WHERE sale_id=? AND branch_id=? ORDER BY line_no`).all(saleId,branchId);
  const issue=db.prepare(`SELECT si.id,si.branch_id,si.sale_id,si.stock_movement_id,si.status,si.posted_by,si.posted_at,sm.movement_type
    FROM sale_issues si JOIN stock_movements sm ON sm.id=si.stock_movement_id AND sm.branch_id=si.branch_id
    WHERE si.sale_id=? AND si.branch_id=?`).get(saleId,branchId)??null;
  if(issue) issue.lines=db.prepare(`SELECT id,sale_issue_id,branch_id,sale_line_id,product_id,stock_movement_line_id,batch_id,location_id,
    CAST(quantity_base AS TEXT) AS quantity_base,CAST(unit_cost_scaled AS TEXT) AS unit_cost_scaled,
    CAST(line_value_scaled AS TEXT) AS line_value_scaled,created_at
    FROM sale_issue_lines WHERE sale_issue_id=? AND branch_id=? ORDER BY id`).all(issue.id,branchId);
  sale.source_order_number=sale.source_order_id
    ? db.prepare('SELECT order_number FROM orders WHERE id=? AND branch_id=?')
      .get(sale.source_order_id,branchId)?.order_number??null
    : null;
  return {...sale,lines,issue};
}
