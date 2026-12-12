import { randomUUID } from 'node:crypto';
import { postJournalInTransaction,reverseJournalInTransaction } from './journal.js';

const MAX=9_223_372_036_854_775_807n;
function big(value,name) {
  let n; try { n=typeof value==='bigint'?value:BigInt(value); } catch { n=-1n; }
  if(n<0n||n>MAX) throw new RangeError(name+' exceeds supported integer range.');
  return n;
}
function readBig(stmt) { stmt.setReadBigInts(true); return stmt; }
function pow10(n) { return 10n**BigInt(n); }
function roundHalfUp(n,d) { if(d<=0n||n<0n) throw new RangeError('Invalid WAC rational.'); return (2n*n+d)/(2n*d); }
function checked(n,name) { if(n<0n||n>MAX) throw new RangeError(name+' exceeds SQLite INTEGER range.'); return n; }
function scaledToMinor(valueScaled,minorScale) {
  const scale=6-Number(minorScale);
  return scale>=0?roundHalfUp(valueScaled,pow10(scale)):checked(valueScaled*pow10(-scale),'base amount');
}
function baseCurrency(db) {
  const row=db.prepare('SELECT code,minor_unit_scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if(!row) throw new Error('An active base accounting currency is required.');
  return row;
}
function balance(db,branchId,productId) {
  const stmt=readBig(db.prepare('SELECT quantity_base,inventory_value_scaled,wac_unit_cost_scaled,last_unit_cost_scaled FROM inventory_cost_balances WHERE branch_id=? AND product_id=?'));
  const row=stmt.get(branchId,productId);
  return row?{quantity:BigInt(row.quantity_base),value:BigInt(row.inventory_value_scaled),wac:BigInt(row.wac_unit_cost_scaled),last:BigInt(row.last_unit_cost_scaled)}:
    {quantity:0n,value:0n,wac:0n,last:0n};
}
function saveBalance(db,{branchId,productId,quantity,value,wac,last,eventId,now}) {
  checked(quantity,'inventory quantity');checked(value,'inventory value');checked(wac,'WAC unit cost');checked(last,'last unit cost');
  db.prepare('INSERT INTO inventory_cost_balances(branch_id,product_id,quantity_base,inventory_value_scaled,wac_unit_cost_scaled,last_unit_cost_scaled,updated_at,last_cost_event_id) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(branch_id,product_id) DO UPDATE SET quantity_base=excluded.quantity_base,inventory_value_scaled=excluded.inventory_value_scaled,wac_unit_cost_scaled=excluded.wac_unit_cost_scaled,last_unit_cost_scaled=excluded.last_unit_cost_scaled,updated_at=excluded.updated_at,last_cost_event_id=excluded.last_cost_event_id')
    .run(branchId,productId,quantity,value,wac,last,now,eventId);
}
function addEvent(db,{actorUserId,branchId,productId,sourceType,sourceId,eventType,quantityDelta,unitCost,valueDelta,after,now}) {
  const id=randomUUID();
  db.prepare('INSERT INTO inventory_cost_events(id,branch_id,product_id,source_type,source_id,event_type,quantity_delta_base,unit_cost_scaled,value_delta_scaled,balance_quantity_after,balance_value_after,wac_after_scaled,occurred_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id,branchId,productId,sourceType,sourceId,eventType,quantityDelta,unitCost,valueDelta,after.quantity,after.value,after.wac,now,actorUserId);
  saveBalance(db,{branchId,productId,...after,last:after.last,eventId:id,now});
  return id;
}
export function applyReceiptWacInTransaction(db,{actorUserId,branchId,receiptId,now}) {
  const receipt=db.prepare('SELECT source_type,received_at,status FROM goods_receipts WHERE id=? AND branch_id=?').get(receiptId,branchId);
  if(!receipt||receipt.status!=='posted') throw new Error('Posted goods receipt is required for WAC valuation.');
  const stmt=readBig(db.prepare('SELECT l.id,l.product_id,l.base_quantity,l.rejected_quantity_base,l.unit_cost_scaled,l.location_id,sl.location_type FROM goods_receipt_lines l JOIN stock_locations sl ON sl.id=l.location_id AND sl.branch_id=l.branch_id WHERE l.receipt_id=? AND l.branch_id=? ORDER BY l.id'));
  const lines=stmt.all(receiptId,branchId);
  let totalValue=0n;
  const currency=baseCurrency(db);
  let valuedLines=0;
  for(const line of lines) {
    const accepted=BigInt(line.base_quantity)-BigInt(line.rejected_quantity_base);
    if(accepted<=0n||line.location_type!=='saleable') continue;
    const unitCost=BigInt(line.unit_cost_scaled),value=checked(accepted*unitCost,'receipt cost value');
    const old=balance(db,branchId,line.product_id);
    const quantity=checked(old.quantity+accepted,'WAC receipt quantity');
    const newValue=checked(old.value+value,'WAC receipt value');
    const wac=roundHalfUp(newValue,quantity);
    const after={quantity,value:newValue,wac,last:unitCost};
    addEvent(db,{actorUserId,branchId,productId:line.product_id,sourceType:'goods_receipt_line',sourceId:line.id,
      eventType:'receipt_in',quantityDelta:accepted,unitCost,valueDelta:value,after,now});
    totalValue=checked(totalValue+value,'receipt total cost');valuedLines++;
  }
  const amount=scaledToMinor(totalValue,currency.minor_unit_scale);
  if(amount>0n) {
    const offset=receipt.source_type==='opening'?'opening_balance_clearing':'grni';
    postJournalInTransaction(db,{actorUserId,branchId,sourceType:'goods_receipt',sourceId:receiptId,
      postingKind:'inventory_receipt',postingDate:receipt.received_at.slice(0,10),description:'Inventory receipt valuation',now,
      lines:[
        {controlKey:'inventory',transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:String(amount),creditBaseMinor:'0'},
        {controlKey:offset,transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:'0',creditBaseMinor:String(amount)}
      ]});
  }
  return {receiptId,valuedLines,valueScaled:String(totalValue),baseAmountMinor:String(amount)};
}
export function applySaleIssueWacInTransaction(db,{actorUserId,branchId,saleIssueId,now}) {
  const issue=db.prepare("SELECT si.sale_id,si.status,s.posted_at,s.currency_code FROM sale_issues si JOIN sales s ON s.id=si.sale_id AND s.branch_id=si.branch_id WHERE si.id=? AND si.branch_id=? AND si.status='posted' AND s.status='posted'").get(saleIssueId,branchId);
  if(!issue) throw new Error('Posted sale issue and sale are required for WAC costing.');
  const lines=readBig(db.prepare('SELECT id,product_id,quantity_base FROM sale_issue_lines WHERE sale_issue_id=? AND branch_id=? ORDER BY product_id,id')).all(saleIssueId,branchId);
  if(!lines.length) throw new Error('Sale issue has no stock issue lines.');
  let totalCogsScaled=0n;
  for(const line of lines) {
    const quantity=BigInt(line.quantity_base),old=balance(db,branchId,line.product_id);
    if(old.quantity<quantity) throw new Error('WAC quantity is lower than the posted sale issue quantity.');
    const unitCost=old.wac||old.last;
    const cost=quantity===old.quantity?old.value:roundHalfUp(quantity*old.value,old.quantity);
    const nextQuantity=old.quantity-quantity,nextValue=old.value-cost;
    if(nextValue<0n) throw new Error('WAC issue would make inventory value negative.');
    const wac=nextQuantity===0n?0n:roundHalfUp(nextValue,nextQuantity),after={quantity:nextQuantity,value:nextValue,wac,last:unitCost};
    addEvent(db,{actorUserId,branchId,productId:line.product_id,sourceType:'sale_issue_line',sourceId:line.id,
      eventType:'issue_out',quantityDelta:-quantity,unitCost,valueDelta:-cost,after,now});
    db.prepare('INSERT INTO inventory_issue_costs(id,branch_id,sale_issue_line_id,product_id,quantity_base,wac_unit_cost_scaled,cogs_value_scaled,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(randomUUID(),branchId,line.id,line.product_id,quantity,unitCost,cost,now);
    totalCogsScaled=checked(totalCogsScaled+cost,'sale COGS total');
  }
  const currency=baseCurrency(db),amount=scaledToMinor(totalCogsScaled,currency.minor_unit_scale);
  if(amount>0n) postJournalInTransaction(db,{actorUserId,branchId,sourceType:'sale_issue',sourceId:saleIssueId,
    postingKind:'cogs',postingDate:issue.posted_at.slice(0,10),description:'Cost of goods sold',now,
    lines:[
      {controlKey:'cost_of_goods_sold',transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:String(amount),creditBaseMinor:'0'},
      {controlKey:'inventory',transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:'0',creditBaseMinor:String(amount)}
    ]});
  return {saleIssueId,cogsValueScaled:String(totalCogsScaled),baseCogsMinor:String(amount),lineCount:lines.length};
}
export function applyAdjustmentWacInTransaction(db,{actorUserId,branchId,movementId,productId,quantityBase,direction,unitCostScaled,offsetControlKey='inventory_variance',now}) {
  if(!['gain','loss'].includes(direction)) throw new TypeError('Adjustment direction must be gain or loss.');
  const quantity=big(quantityBase,'quantityBase'),old=balance(db,branchId,productId);
  const unitCost=unitCostScaled===undefined?(old.wac||old.last):big(unitCostScaled,'unitCostScaled');
  const value=direction==='loss'&&quantity===old.quantity?old.value:
    direction==='loss'?roundHalfUp(quantity*old.value,old.quantity):checked(quantity*unitCost,'adjustment value');
  const nextQuantity=direction==='gain'?old.quantity+quantity:old.quantity-quantity;
  if(nextQuantity<0n) throw new Error('Inventory cost quantity cannot become negative.');
  const nextValue=direction==='gain'?old.value+value:old.value-value;
  if(nextValue<0n) throw new Error('Inventory cost value cannot become negative.');
  const wac=nextQuantity===0n?0n:roundHalfUp(nextValue,nextQuantity);
  const after={quantity:nextQuantity,value:nextValue,wac,last:unitCost};
  addEvent(db,{actorUserId,branchId,productId,sourceType:'stock_movement',sourceId:movementId,
    eventType:direction==='gain'?'adjustment_in':'adjustment_out',quantityDelta:direction==='gain'?quantity:-quantity,
    unitCost,valueDelta:direction==='gain'?value:-value,after,now});
  if(!['inventory_variance','grni','opening_balance_clearing'].includes(offsetControlKey)) throw new TypeError('Invalid inventory adjustment offset account.');
  const currency=baseCurrency(db),amount=scaledToMinor(value,currency.minor_unit_scale);
  if(amount>0n) postJournalInTransaction(db,{actorUserId,branchId,sourceType:'stock_movement',sourceId:movementId,
    postingKind:'inventory_adjustment',postingDate:now.slice(0,10),description:'Inventory quantity adjustment',now,
    lines:direction==='gain'?[
      {controlKey:'inventory',transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:String(amount),creditBaseMinor:'0'},
      {controlKey:offsetControlKey,transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:'0',creditBaseMinor:String(amount)}
    ]:[
      {controlKey:offsetControlKey,transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:String(amount),creditBaseMinor:'0'},
      {controlKey:'inventory',transactionCurrency:currency.code,transactionAmountMinor:String(amount),debitBaseMinor:'0',creditBaseMinor:String(amount)}
    ]});
  return {productId,quantityBase:String(quantity),unitCostScaled:String(unitCost),valueScaled:String(value),wacAfterScaled:String(wac)};
}

/**
 * Reduce WAC inventory for a supplier return and post the supplier credit note
 * journal in the caller-owned transaction. Vendor credit is based on receipt
 * cost; inventory is relieved at current weighted-average carrying value.
 */
export function applySupplierReturnWacInTransaction(db,{actorUserId,branchId,returnId,postingDate,
  vendorCreditMinor,lines,now}) {
  if(!Array.isArray(lines)||!lines.length) throw new TypeError('Supplier return valuation lines are required.');
  const grouped=new Map();
  for(const line of lines){
    const productId=String(line.productId),quantity=big(line.quantityBase,'return quantity');
    if(quantity<=0n) throw new RangeError('Supplier return quantity must be positive.');
    if(!grouped.has(productId))grouped.set(productId,[]);
    grouped.get(productId).push({lineId:String(line.lineId),quantity});
  }
  const currency=baseCurrency(db),credit=big(vendorCreditMinor,'supplier credit amount');
  let totalCarryingScaled=0n;
  const valuations=[];
  for(const [productId,productLines] of [...grouped.entries()].sort(([a],[b])=>a.localeCompare(b))){
    const quantity=productLines.reduce((sum,line)=>sum+line.quantity,0n);
    const old=balance(db,branchId,productId);
    if(old.quantity<quantity) throw new Error('WAC inventory quantity is insufficient for supplier return.');
    const unitCost=old.wac||old.last;
    const value=quantity===old.quantity?old.value:roundHalfUp(quantity*old.value,old.quantity);
    let distributed=0n;
    for(let i=0;i<productLines.length;i++){
      const line=productLines[i];
      const lineValue=i===productLines.length-1?value-distributed:(value*line.quantity)/quantity;
      distributed+=lineValue;
      valuations.push({lineId:line.lineId,productId,quantityBase:String(line.quantity),
        unitCostScaled:String(unitCost),carryingValueScaled:String(lineValue)});
    }
    const nextQuantity=old.quantity-quantity,nextValue=old.value-value;
    if(nextValue<0n) throw new Error('Supplier return would make inventory value negative.');
    const wac=nextQuantity===0n?0n:roundHalfUp(nextValue,nextQuantity);
    const after={quantity:nextQuantity,value:nextValue,wac,last:unitCost};
    addEvent(db,{actorUserId,branchId,productId,sourceType:'supplier_return',
      sourceId:returnId+':'+productId,eventType:'adjustment_out',quantityDelta:-quantity,
      unitCost,valueDelta:-value,after,now});
    totalCarryingScaled=checked(totalCarryingScaled+value,'supplier return carrying value');
  }
  const carryingMinor=scaledToMinor(totalCarryingScaled,currency.minor_unit_scale);
  const difference=credit-carryingMinor;
  const journalLines=[
    {controlKey:'accounts_payable',transactionCurrency:currency.code,transactionAmountMinor:String(credit),
      debitBaseMinor:String(credit),creditBaseMinor:'0'}
  ];
  if(carryingMinor>0n)journalLines.push({controlKey:'inventory',transactionCurrency:currency.code,
    transactionAmountMinor:String(carryingMinor),debitBaseMinor:'0',creditBaseMinor:String(carryingMinor)});
  if(difference>0n) journalLines.push({controlKey:'inventory_variance',transactionCurrency:currency.code,
    transactionAmountMinor:String(difference),debitBaseMinor:'0',creditBaseMinor:String(difference)});
  else if(difference<0n) journalLines.push({controlKey:'inventory_variance',transactionCurrency:currency.code,
    transactionAmountMinor:String(-difference),debitBaseMinor:String(-difference),creditBaseMinor:'0'});
  postJournalInTransaction(db,{actorUserId,branchId,sourceType:'supplier_return',sourceId:returnId,
    postingKind:'credit_note',postingDate,description:'Supplier return credit note',now,lines:journalLines});
  return {currencyCode:currency.code,carryingValueScaled:String(totalCarryingScaled),
    carryingMinor:String(carryingMinor),vendorCreditMinor:String(credit),
    varianceMinor:String(difference<0n?-difference:difference),valuations};
}

export function applyMovementReversalWacInTransaction(db,{actorUserId,branchId,originalMovementId,reversalMovementId,
  sourceType,sourceId,reason,now}) {
  let events=[],journalSource=null;
  if(sourceType==='goods_receipt') {
    events=readBig(db.prepare(`SELECT e.product_id,e.quantity_delta_base,e.value_delta_scaled,e.unit_cost_scaled
      FROM inventory_cost_events e JOIN goods_receipt_lines grl ON grl.id=e.source_id AND grl.branch_id=e.branch_id
      JOIN goods_receipts gr ON gr.id=grl.receipt_id AND gr.branch_id=grl.branch_id
      WHERE e.branch_id=? AND e.source_type='goods_receipt_line' AND gr.id=? ORDER BY e.event_no`))
      .all(branchId,sourceId);
    journalSource={sourceType:'goods_receipt',sourceId,postingKind:'inventory_receipt'};
  } else if(sourceType==='sale') {
    const issue=db.prepare('SELECT id FROM sale_issues WHERE stock_movement_id=? AND branch_id=?').get(originalMovementId,branchId);
    if(!issue) throw new Error('Sale issue history is unavailable; movement reversal is unsafe.');
    events=readBig(db.prepare(`SELECT e.product_id,e.quantity_delta_base,e.value_delta_scaled,e.unit_cost_scaled
      FROM inventory_cost_events e JOIN sale_issue_lines sil ON sil.id=e.source_id AND sil.branch_id=e.branch_id
      WHERE e.branch_id=? AND e.source_type='sale_issue_line' AND sil.sale_issue_id=? ORDER BY e.event_no`))
      .all(branchId,issue.id);
    if(!events.length) throw new Error('Sale WAC event history is unavailable; movement reversal is unsafe.');
    journalSource={sourceType:'sale_issue',sourceId:issue.id,postingKind:'cogs'};
    const costs=readBig(db.prepare(`SELECT ic.sale_issue_line_id,ic.quantity_base,ic.cogs_value_scaled
      FROM inventory_issue_costs ic JOIN sale_issue_lines sil ON sil.id=ic.sale_issue_line_id AND sil.branch_id=ic.branch_id
      WHERE ic.branch_id=? AND sil.sale_issue_id=? ORDER BY sil.id`)).all(branchId,issue.id);
    const expectedCosts=db.prepare('SELECT COUNT(*) AS n FROM sale_issue_lines WHERE branch_id=? AND sale_issue_id=?').get(branchId,issue.id).n;
    if(costs.length!==expectedCosts) throw new Error('Sale issue cost snapshots are incomplete; movement reversal is unsafe.');
    for(const cost of costs) {
      db.prepare('INSERT INTO inventory_issue_cost_reversals(id,branch_id,reversal_movement_id,sale_issue_line_id,quantity_base,cogs_value_scaled,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(randomUUID(),branchId,reversalMovementId,cost.sale_issue_line_id,BigInt(cost.quantity_base),
          BigInt(cost.cogs_value_scaled),actorUserId,now);
    }
  } else if(sourceType==='manual_adjustment'||sourceType==='quarantine_release') {
    events=readBig(db.prepare(`SELECT product_id,quantity_delta_base,value_delta_scaled,unit_cost_scaled
      FROM inventory_cost_events WHERE branch_id=? AND source_type='stock_movement' AND source_id=? ORDER BY event_no`))
      .all(branchId,originalMovementId);
    if(!events.length) throw new Error('Stock adjustment WAC event history is unavailable; movement reversal is unsafe.');
    journalSource={sourceType:'stock_movement',sourceId:originalMovementId,postingKind:'inventory_adjustment'};
  } else if(sourceType==='transfer') {
    return {productsReversed:0,journalReversed:false};
  } else {
    throw new Error('Unsupported stock movement source for WAC-safe reversal.');
  }
  const grouped=new Map();
  for(const event of events) {
    if(!grouped.has(event.product_id)) grouped.set(event.product_id,{quantity:0n,value:0n});
    const group=grouped.get(event.product_id);
    group.quantity+=BigInt(event.quantity_delta_base);
    group.value+=BigInt(event.value_delta_scaled);
  }
  for(const [productId,original] of grouped) {
    const quantityDelta=-original.quantity,valueDelta=-original.value,old=balance(db,branchId,productId);
    const nextQuantity=old.quantity+quantityDelta,nextValue=old.value+valueDelta;
    if(nextQuantity<0n||nextValue<0n) throw new Error('Stock movement reversal would make WAC quantity or value negative.');
    const wac=nextQuantity===0n?0n:roundHalfUp(nextValue,nextQuantity);
    const after={quantity:nextQuantity,value:nextValue,wac,last:old.last};
    addEvent(db,{actorUserId,branchId,productId,sourceType:'movement_reversal',
      sourceId:reversalMovementId+':'+productId,eventType:'reversal',quantityDelta,unitCost:old.last,
      valueDelta,after,now});
  }
  let journalReversed=false;
  if(journalSource) {
    const originalJournal=db.prepare("SELECT id FROM journal_entries WHERE branch_id=? AND source_type=? AND source_id=? AND posting_kind=? AND status='posted'")
      .get(branchId,journalSource.sourceType,journalSource.sourceId,journalSource.postingKind);
    if(originalJournal) {
      reverseJournalInTransaction(db,{actorUserId,branchId,journalId:originalJournal.id,
        postingDate:now.slice(0,10),reason:'Stock movement reversal: '+reason,now});
      journalReversed=true;
    }
  }
  return {productsReversed:grouped.size,journalReversed};
}

export function getInventoryValuation(db,{branchId,productId=null}={}) {
  const sql='SELECT product_id,CAST(quantity_base AS TEXT) AS quantity_base,CAST(inventory_value_scaled AS TEXT) AS inventory_value_scaled,CAST(wac_unit_cost_scaled AS TEXT) AS wac_unit_cost_scaled,CAST(last_unit_cost_scaled AS TEXT) AS last_unit_cost_scaled,updated_at FROM inventory_cost_balances WHERE branch_id=?'+(productId?' AND product_id=?':'')+' ORDER BY product_id';
  return productId?db.prepare(sql).all(branchId,productId):db.prepare(sql).all(branchId);
}
export function reconcileInventoryValuation(db,{branchId}) {
  const rows=db.prepare('SELECT b.product_id,CAST(b.quantity_base AS TEXT) AS projected_quantity,CAST(b.inventory_value_scaled AS TEXT) AS projected_value,CAST(COALESCE(SUM(e.quantity_delta_base),0) AS TEXT) AS ledger_quantity,CAST(COALESCE(SUM(e.value_delta_scaled),0) AS TEXT) AS ledger_value FROM inventory_cost_balances b LEFT JOIN inventory_cost_events e ON e.branch_id=b.branch_id AND e.product_id=b.product_id WHERE b.branch_id=? GROUP BY b.product_id ORDER BY b.product_id').all(branchId);
  return rows.map(row=>({...row,reconciles:row.projected_quantity===row.ledger_quantity&&row.projected_value===row.ledger_value}));
}

// M8 deterministic replay/rebuild support, ported without replacing M9 supplier-return logic.
function replayCostEvents(db,branchId,productId) {
  const stmt=readBig(db.prepare('SELECT id,event_no,event_type,quantity_delta_base,value_delta_scaled,unit_cost_scaled,balance_quantity_after,balance_value_after,wac_after_scaled FROM inventory_cost_events WHERE branch_id=? AND product_id=? ORDER BY event_no'));
  const events=stmt.all(branchId,productId);
  let quantity=0n,value=0n,wac=0n,last=0n,lastEventId=null,expectedNo=1,valid=true;
  for(const event of events) {
    if(Number(event.event_no)!==expectedNo) valid=false;
    expectedNo++;
    const priorWac=wac;
    quantity+=BigInt(event.quantity_delta_base);
    value+=BigInt(event.value_delta_scaled);
    if(quantity<0n||value<0n) valid=false;
    const outbound=event.event_type==='issue_out'||event.event_type==='adjustment_out';
    const expectedWac=quantity===0n?0n:outbound?priorWac:roundHalfEven(value,quantity);
    if(quantity!==BigInt(event.balance_quantity_after)||value!==BigInt(event.balance_value_after)||
      expectedWac!==BigInt(event.wac_after_scaled)) valid=false;
    wac=expectedWac;last=BigInt(event.unit_cost_scaled);lastEventId=event.id;
  }
  return {quantity,value,wac,last,lastEventId,eventCount:events.length,valid};
}
export function planInventoryValuationRebuild(db,{branchId,productId=null}) {
  const keys=db.prepare(`SELECT product_id FROM inventory_cost_balances WHERE branch_id=?
    UNION SELECT product_id FROM inventory_cost_events WHERE branch_id=? ORDER BY product_id`).all(branchId,branchId);
  const selected=productId===null?keys:keys.filter(row=>row.product_id===productId);
  if(productId!==null&&!selected.length) throw new Error('No immutable cost events exist for this product in the branch.');
  return selected.map(({product_id})=>{
    const replay=replayCostEvents(db,branchId,product_id);
    const current=readBig(db.prepare('SELECT quantity_base,inventory_value_scaled,wac_unit_cost_scaled,last_unit_cost_scaled,last_cost_event_id FROM inventory_cost_balances WHERE branch_id=? AND product_id=?')).get(branchId,product_id);
    const rebuildable=replay.valid&&replay.eventCount>0;
    const matches=Boolean(current)&&rebuildable&&BigInt(current.quantity_base)===replay.quantity&&
      BigInt(current.inventory_value_scaled)===replay.value&&BigInt(current.wac_unit_cost_scaled)===replay.wac&&
      BigInt(current.last_unit_cost_scaled)===replay.last&&current.last_cost_event_id===replay.lastEventId;
    return {productId:product_id,rebuildable,reconciles:matches,eventCount:replay.eventCount,
      quantityBase:replay.quantity.toString(),inventoryValueScaled:replay.value.toString(),
      wacUnitCostScaled:replay.wac.toString(),lastUnitCostScaled:replay.last.toString(),
      lastCostEventId:replay.lastEventId,current:current?{
        quantityBase:String(current.quantity_base),inventoryValueScaled:String(current.inventory_value_scaled),
        wacUnitCostScaled:String(current.wac_unit_cost_scaled),lastUnitCostScaled:String(current.last_unit_cost_scaled),
        lastCostEventId:current.last_cost_event_id
      }:null};
  });
}
export function applyInventoryValuationRebuild(db,{branchId,rows,now}) {
  const upsert=db.prepare(`INSERT INTO inventory_cost_balances(branch_id,product_id,quantity_base,inventory_value_scaled,
    wac_unit_cost_scaled,last_unit_cost_scaled,updated_at,last_cost_event_id) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(branch_id,product_id) DO UPDATE SET quantity_base=excluded.quantity_base,
    inventory_value_scaled=excluded.inventory_value_scaled,wac_unit_cost_scaled=excluded.wac_unit_cost_scaled,
    last_unit_cost_scaled=excluded.last_unit_cost_scaled,updated_at=excluded.updated_at,last_cost_event_id=excluded.last_cost_event_id`);
  for(const row of rows) {
    if(!row.rebuildable||!row.lastCostEventId) throw new Error('Immutable WAC event history is incomplete; projection cannot be rebuilt.');
    upsert.run(branchId,row.productId,BigInt(row.quantityBase),BigInt(row.inventoryValueScaled),
      BigInt(row.wacUnitCostScaled),BigInt(row.lastUnitCostScaled),now,row.lastCostEventId);
  }
  return rows.length;
}
