/**
 * Read-only view of what a direct sale could issue now. Eligibility and batch
 * order must stay identical to `postSaleIssueWithinTransaction`, which remains
 * the authority when stock is actually deducted.
 *
 * Only live reservations reduce availability: posting expires stale ones first,
 * so the stored `reserved_base` could understate what is really available.
 */
export function eligibleBatches(db,branchId,productId,now) {
  const statement=db.prepare(`WITH held AS (
      SELECT rl.batch_id,rl.location_id,sum(rl.quantity_base) AS qty
      FROM stock_reservation_lines rl JOIN stock_reservations r ON r.id=rl.reservation_id
      WHERE rl.branch_id=? AND rl.product_id=? AND r.status='active' AND r.expires_at>?
      GROUP BY rl.batch_id,rl.location_id
    )
    SELECT b.id AS batchId,b.batch_number AS batchNumber,b.expiry_date AS expiryDate,
      ib.on_hand_base-coalesce(held.qty,0) AS available
    FROM inventory_balances ib
    JOIN products p ON p.id=ib.product_id AND p.is_active=1
    JOIN batches b ON b.id=ib.batch_id AND b.branch_id=ib.branch_id AND b.product_id=ib.product_id
    JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id
    LEFT JOIN held ON held.batch_id=ib.batch_id AND held.location_id=ib.location_id
    WHERE ib.branch_id=? AND ib.product_id=? AND sl.is_active=1 AND sl.location_type='saleable'
      AND b.status='active' AND (b.expiry_date IS NULL OR b.expiry_date>?)
      AND (p.tracking_policy<>'batch_expiry_required' OR b.expiry_date IS NOT NULL)
      AND ib.on_hand_base>coalesce(held.qty,0)
    ORDER BY CASE WHEN p.tracking_policy='batch_expiry_required' THEN b.expiry_date END,b.received_at,b.id`);
  statement.setReadBigInts(true);
  // One batch may sit in several saleable locations; the cashier needs it once.
  const batches=new Map();
  for(const row of statement.all(branchId,productId,now,branchId,productId,now.slice(0,10))) {
    const known=batches.get(row.batchId);
    if(known) known.available+=BigInt(row.available);
    else batches.set(row.batchId,{batchNumber:row.batchNumber,expiryDate:row.expiryDate,available:BigInt(row.available)});
  }
  return [...batches.values()];
}

const total=batches=>batches.reduce((sum,batch)=>sum+batch.available,0n);
const baseUnit=(db,productId)=>db.prepare('SELECT u.name FROM products p JOIN units u ON u.id=p.base_unit_id WHERE p.id=?').get(productId)?.name;

export function parseProductIds(value) {
  const ids=[...new Set(String(value??'').split(',').map(id=>id.trim()).filter(Boolean))];
  if(!ids.length||ids.length>120||ids.some(id=>id.length>200)) throw new TypeError('Between 1 and 120 product identifiers are required.');
  return ids;
}

export function saleAvailability(db,branchId,productIds,now) {
  return productIds.flatMap(productId=>{
    const unitName=baseUnit(db,productId);
    if(unitName===undefined) return [];
    const batches=eligibleBatches(db,branchId,productId,now);
    return [{productId,unitName,availableBase:String(total(batches)),
      batches:batches.map(({available,...batch})=>({...batch,availableBase:String(available)}))}];
  });
}

/** The batches posting this draft would issue, for the cashier's last check. */
export function saleDispensePreview(db,branchId,sale,now) {
  const requested=new Map();
  for(const line of sale.lines) requested.set(line.product_id,(requested.get(line.product_id)??0n)+BigInt(line.base_quantity));
  return [...requested].map(([productId,quantity])=>{
    const batches=eligibleBatches(db,branchId,productId,now);
    let remaining=quantity;
    const issued=[];
    for(const {available,...batch} of batches) {
      if(remaining===0n) break;
      const take=available<remaining?available:remaining;
      issued.push({...batch,quantityBase:String(take)});
      remaining-=take;
    }
    return {productId,productName:sale.lines.find(line=>line.product_id===productId).product_name_snapshot,
      unitName:baseUnit(db,productId)??'',requestedBase:String(quantity),availableBase:String(total(batches)),batches:issued};
  });
}
