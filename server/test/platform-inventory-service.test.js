import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { createSale,postSale } from '../src/platform/sales/service.js';
import { getInventoryValuation,reconcileInventoryValuation,planInventoryValuationRebuild,applyInventoryValuationRebuild } from '../src/platform/accounting/wac.js';
import { reconcileAccounting } from '../src/platform/accounting/service.js';
import { issueInvoiceForSale } from '../src/platform/finance/service.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { createCatalogProduct, addProductUnitVersion, setBranchProductPrice } from '../src/platform/catalog/service.js';
import {
  createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt,
  transferStock, reserveStockFefo, releaseStockReservation,
  listInventoryBalances, listInventoryBatches, reconcileInventoryBalances, adjustStock,
  releaseQuarantinedStock, reverseStockMovement, setBatchBlocked
} from '../src/platform/inventory/service.js';

const now='2026-06-01T00:00:00.000Z';
function bigGet(db,sql,...args) { const statement=db.prepare(sql); statement.setReadBigInts(true); return statement.get(...args); }
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m4-'));
  const dbPath=join(dir,'inventory.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  return {db,...boot};
}
function location(db,userId,branchId,code,type,key) {
  return createStockLocation(db,{actorUserId:userId,branchId,code,name:code,locationType:type,
    idempotencyKey:key,now});
}
function product(db,userId,branchId,sku='INV-001') {
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku,name:'دواء مخزني',
    baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  const unit=addProductUnitVersion(db,{actorUserId:userId,branchId,productId:p.id,unitId:'unit-strip',
    numerator:10,denominator:1,effectiveAt:now,now});
  return {product:p,unit};
}
function receive(db,userId,branchId,locationId,productId,productUnitId,{number,qty,expiry,batch,rejected=0,receiptAt=now,key}) {
  const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:number,sourceType:'opening',
    receivedAt:receiptAt,idempotencyKey:`receipt-create-${key}`,now});
  const line=addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId,productUnitId,
    quantityNumerator:qty,quantityDenominator:1,batchNumber:batch,expiryDate:expiry,locationId,
    rejectedQuantityBase:rejected,unitCostScaled:'2500000',idempotencyKey:`receipt-line-${key}`,now});
  const posted=postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,
    idempotencyKey:`receipt-post-${key}`,now});
  return {receipt,line,posted};
}

test('posts a receipt atomically into immutable batch and stock ledger records',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0001');
  const {product:p,unit}=product(db,userId,branchId);
  const {receipt,posted}=receive(db,userId,branchId,saleable.id,p.id,unit.id,
    {number:'GR-001',qty:10,expiry:'2027-01-01',batch:'LOT-001',key:'a001'});
  assert.equal(posted.status,'posted');
  assert.equal(db.prepare('SELECT count(*) AS n FROM batches').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,1);
  const balance=bigGet(db,'SELECT on_hand_base FROM inventory_balances');
  assert.equal(balance.on_hand_base,100n);
  assert.throws(()=>db.prepare("UPDATE stock_movements SET reason='changed' WHERE id=(SELECT id FROM stock_movements LIMIT 1)").run());
  assert.throws(()=>db.prepare("DELETE FROM stock_movement_lines WHERE movement_id=(SELECT id FROM stock_movements LIMIT 1)").run());
  const batchId=db.prepare('SELECT id FROM batches').get().id;
  assert.throws(()=>db.prepare(`INSERT INTO stock_movement_lines(
    id,movement_id,branch_id,product_id,batch_id,to_location_id,quantity_base,unit_cost_scaled,line_value_scaled,created_at
  ) VALUES(?,?,?,?,?,?,1,1,1,?)`).run('late-line',posted.movementId,branchId,p.id,batchId,saleable.id,now));
  assert.deepEqual(postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,
    idempotencyKey:'receipt-post-a001',now}),posted);
  assert.throws(()=>postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,
    idempotencyKey:'receipt-post-other',now}),/unavailable/);
});

test('failed receipt posting rolls back every inventory write and can be retried safely',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0002');
  const {product:p,unit}=product(db,userId,branchId);
  const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:'GR-ROLLBACK',
    sourceType:'opening',receivedAt:now,idempotencyKey:'receipt-create-roll',now});
  addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId:p.id,productUnitId:unit.id,
    quantityNumerator:1,batchNumber:'LOT-R',expiryDate:'2027-01-01',locationId:saleable.id,
    rejectedQuantityBase:2,unitCostScaled:'100',idempotencyKey:'receipt-line-roll',now});
  assert.throws(()=>postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,
    idempotencyKey:'receipt-post-roll',now}),/quarantine location/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM batches').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_balances').get().n,0);
  assert.equal(db.prepare('SELECT status FROM goods_receipts WHERE id=?').get(receipt.id).status,'draft');
  const quarantine=location(db,userId,branchId,'QUARANTINE','quarantine','loc-create-0003');
  const posted=postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,
    idempotencyKey:'receipt-post-roll',now});
  assert.equal(posted.status,'posted');
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_balances').get().n,2);
  assert.ok(quarantine.id);
});

test('FEFO reservations allocate earliest eligible expiry and release reserved quantity only',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0004');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-F1',qty:2,expiry:'2026-09-01',batch:'EARLY',key:'f001'});
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-F2',qty:3,expiry:'2027-01-01',batch:'LATE',key:'f002'});
  const reservation=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-1',
    lines:[{productId:p.id,quantityBase:'25'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-fefo-001',now});
  assert.equal(reservation.allocations.length,2);
  assert.equal(reservation.allocations[0].expiryDate,'2026-09-01');
  assert.equal(reservation.allocations[0].quantityBase,'20');
  let balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances.reduce((n,x)=>n+BigInt(x.on_hand_base),0n),50n);
  assert.equal(balances.reduce((n,x)=>n+BigInt(x.reserved_base),0n),25n);
  const released=releaseStockReservation(db,{actorUserId:userId,branchId,reservationId:reservation.id,
    idempotencyKey:'release-fefo-001',now});
  assert.equal(released.status,'released');
  balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances.reduce((n,x)=>n+BigInt(x.on_hand_base),0n),50n);
  assert.equal(balances.reduce((n,x)=>n+BigInt(x.reserved_base),0n),0n);
});

test('transfers preserve branch on-hand and reject movement beyond unreserved quantity',t=>{
  const {db,userId,branchId}=setup(t);
  const main=location(db,userId,branchId,'MAIN','saleable','loc-create-0005');
  const back=location(db,userId,branchId,'BACK','saleable','loc-create-0006');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,main.id,p.id,unit.id,{number:'GR-T1',qty:2,expiry:'2027-01-01',batch:'LOT-T',key:'t001'});
  const batch=db.prepare('SELECT id FROM batches').get().id;
  assert.throws(()=>transferStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    fromLocationId:main.id,toLocationId:back.id,quantityBase:21,reason:'too much',
    idempotencyKey:'transfer-too-much',now}),/Insufficient available/);
  transferStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    fromLocationId:main.id,toLocationId:back.id,quantityBase:15,reason:'replenish shelf',
    idempotencyKey:'transfer-ok-0001',now});
  const balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances.reduce((n,x)=>n+BigInt(x.on_hand_base),0n),20n);
  assert.equal(balances.find(x=>x.location_id===back.id).on_hand_base,'15');
});

test('reconciliation rebuilds a corrupted balance projection from the immutable movement ledger',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0007');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-R1',qty:1,expiry:'2027-01-01',batch:'LOT-R1',key:'r001'});
  reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-RECON',
    lines:[{productId:p.id,quantityBase:'3'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-reconcile',now});
  db.prepare('UPDATE inventory_balances SET on_hand_base=0,reserved_base=0 WHERE branch_id=?').run(branchId);
  reconcileInventoryBalances(db,{actorUserId:userId,branchId,idempotencyKey:'reconcile-0001',now});
  const balance=bigGet(db,'SELECT on_hand_base,reserved_base FROM inventory_balances WHERE branch_id=?',branchId);
  assert.equal(balance.on_hand_base,10n);
  assert.equal(balance.reserved_base,3n);
});


test('quarantine stock cannot move to saleable storage without an explicit inspection release',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0008');
  const quarantine=location(db,userId,branchId,'QUARANTINE','quarantine','loc-create-0009');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-Q1',qty:1,expiry:'2027-01-01',
    batch:'LOT-Q1',rejected:10,key:'q001'});
  const batch=db.prepare('SELECT id FROM batches').get().id;
  assert.throws(()=>transferStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    fromLocationId:quarantine.id,toLocationId:saleable.id,quantityBase:1,reason:'move',
    idempotencyKey:'quarantine-transfer-01',now}),/inspection release/);
  const released=releaseQuarantinedStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    fromLocationId:quarantine.id,toLocationId:saleable.id,quantityBase:3,
    inspectionDecision:'saleable',reason:'فحص الجودة مكتمل',
    idempotencyKey:'quarantine-release-01',now});
  assert.equal(released.inspectionDecision,'saleable');
  const balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances.find(x=>x.location_id===saleable.id).on_hand_base,'3');
  assert.equal(balances.find(x=>x.location_id===quarantine.id).on_hand_base,'7');
  const valuation=getInventoryValuation(db,{branchId,productId:p.id});
  assert.equal(valuation[0].quantity_base,'3');
  assert.equal(valuation[0].inventory_value_scaled,'7500000');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE branch_id=? AND source_type='stock_movement' AND posting_kind='inventory_adjustment' AND source_id=? AND status='posted'")
    .get(branchId,released.id).n,1);
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,true);
});

test('posted movement reversal creates a compensating ledger entry and cannot be repeated',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0010');
  const {product:p,unit}=product(db,userId,branchId);
  const received=receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-REV',qty:1,
    expiry:'2027-01-01',batch:'LOT-REV',key:'rev01'});
  const original=received.posted.movementId;
  const reversed=reverseStockMovement(db,{actorUserId:userId,branchId,movementId:original,
    reason:'إلغاء استلام مكرر',idempotencyKey:'reverse-movement-01',now});
  assert.equal(reversed.reversalOfId,original);
  assert.equal(reversed.productsReversed,1);
  assert.equal(reversed.journalReversed,true);
  const balances=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(balances.reduce((sum,x)=>sum+BigInt(x.on_hand_base),0n),0n);
  const valuation=getInventoryValuation(db,{branchId,productId:p.id});
  assert.equal(valuation[0].quantity_base,'0');
  assert.equal(valuation[0].inventory_value_scaled,'0');
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE branch_id=? AND source_type='journal_reversal' AND status='posted'").get(branchId).n,1);
  assert.throws(()=>reverseStockMovement(db,{actorUserId:userId,branchId,movementId:original,
    reason:'محاولة ثانية',idempotencyKey:'reverse-movement-02',now}),/already been reversed/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_movements WHERE movement_type='reversal'").get().n,1);
});


test('movement reversal cannot move quarantine stock into saleable storage without inspection',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0011');
  const quarantine=location(db,userId,branchId,'QUARANTINE','quarantine','loc-create-0012');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-QREV',qty:1,
    expiry:'2027-01-01',batch:'LOT-QREV',key:'qrev1'});
  const batch=db.prepare('SELECT id FROM batches').get().id;
  const movement=transferStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    fromLocationId:saleable.id,toLocationId:quarantine.id,quantityBase:2,reason:'حجر احترازي',
    idempotencyKey:'transfer-to-quarantine',now});
  assert.throws(()=>reverseStockMovement(db,{actorUserId:userId,branchId,movementId:movement.id,
    reason:'محاولة تجاوز الحجر',idempotencyKey:'reverse-quarantine-transfer',now}),/cannot bypass quarantine/);
});


test('expired reservations are released transactionally before a new FEFO allocation',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0013');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-EXP-RES',qty:1,
    expiry:'2027-01-01',batch:'LOT-EXP-RES',key:'ers01'});
  const first=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-OLD',
    lines:[{productId:p.id,quantityBase:'6'}],expiresAt:'2026-06-01T00:01:00.000Z',
    idempotencyKey:'reserve-expired-001',now});
  const second=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-NEW',
    lines:[{productId:p.id,quantityBase:'5'}],expiresAt:'2026-06-01T00:03:00.000Z',
    idempotencyKey:'reserve-expired-002',now:'2026-06-01T00:02:00.000Z'});
  assert.equal(db.prepare('SELECT status FROM stock_reservations WHERE id=?').get(first.id).status,'expired');
  assert.equal(db.prepare('SELECT status FROM stock_reservations WHERE id=?').get(second.id).status,'active');
  const balance=bigGet(db,'SELECT on_hand_base,reserved_base FROM inventory_balances WHERE branch_id=?',branchId);
  assert.equal(balance.on_hand_base,10n);
  assert.equal(balance.reserved_base,5n);
  const batches=listInventoryBatches(db,{branchId,now:'2026-06-01T00:02:00.000Z'});
  assert.equal(batches[0].reserved_base,'5');
});


test('blocked batches are excluded from FEFO and cannot be unblocked after expiry',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0014');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-BLOCK',qty:1,
    expiry:'2026-06-02',batch:'LOT-BLOCK',key:'block01'});
  const batch=db.prepare('SELECT id FROM batches').get().id;
  const reservation=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-BLOCK-HOLD',
    lines:[{productId:p.id,quantityBase:'1'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-before-block',now});
  assert.throws(()=>setBatchBlocked(db,{actorUserId:userId,branchId,batchId:batch,blocked:true,reason:'تحقق من التشغيلة',
    idempotencyKey:'batch-block-denied',now}),/Release active reservations/);
  releaseStockReservation(db,{actorUserId:userId,branchId,reservationId:reservation.id,
    idempotencyKey:'release-before-block',now});
  setBatchBlocked(db,{actorUserId:userId,branchId,batchId:batch,blocked:true,reason:'تحقق من التشغيلة',
    idempotencyKey:'batch-block-0001',now});
  assert.throws(()=>reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-BLOCK',
    lines:[{productId:p.id,quantityBase:'1'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-blocked-01',now}),/Insufficient eligible stock/);
  assert.throws(()=>setBatchBlocked(db,{actorUserId:userId,branchId,batchId:batch,blocked:false,reason:'unblock',
    idempotencyKey:'batch-unblock-expired',now:'2026-06-03T00:00:00.000Z'}),/Expired batches cannot be reactivated/);
});


test('controlled adjustments cannot consume reserved stock and are posted as compensating ledger movements',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0015');
  const {product:p,unit}=product(db,userId,branchId);
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'GR-ADJ',qty:1,
    expiry:'2027-01-01',batch:'LOT-ADJ',key:'adj01'});
  const batch=db.prepare('SELECT id FROM batches').get().id;
  const reservation=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-ADJ',
    lines:[{productId:p.id,quantityBase:'5'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-adjust-01',now});
  assert.throws(()=>adjustStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    locationId:saleable.id,direction:'loss',quantityBase:6,reason:'تسوية غير مسموحة',
    idempotencyKey:'adjust-loss-denied',now}),/negative or out-of-range/);
  releaseStockReservation(db,{actorUserId:userId,branchId,reservationId:reservation.id,
    idempotencyKey:'release-adjust-01',now});
  adjustStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,locationId:saleable.id,
    direction:'loss',quantityBase:3,reason:'تالف موثق',idempotencyKey:'adjust-loss-allowed',now});
  adjustStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,locationId:saleable.id,
    direction:'gain',quantityBase:2,reason:'تصحيح جرد',idempotencyKey:'adjust-gain-allowed',now});
  assert.throws(()=>adjustStock(db,{actorUserId:userId,branchId,batchId:batch,productId:p.id,
    locationId:saleable.id,direction:'loss',quantityBase:10,reason:'تجاوز الرصيد',
    idempotencyKey:'adjust-loss-over',now}),/negative or out-of-range/);
  const balance=bigGet(db,'SELECT on_hand_base FROM inventory_balances WHERE branch_id=?',branchId);
  assert.equal(balance.on_hand_base,9n);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,3);
});


test('exact carton-to-tablet receipt and FEFO reservation preserve the 979 base-unit remainder',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-create-0016');
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'INV-EXACT-001',
    name:'دواء تحويل دقيق',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  const carton=addProductUnitVersion(db,{actorUserId:userId,branchId,productId:p.id,unitId:'unit-carton',
    numerator:100,denominator:1,effectiveAt:now,now});
  receive(db,userId,branchId,saleable.id,p.id,carton.id,{number:'GR-EXACT',qty:10,
    expiry:'2027-01-01',batch:'LOT-EXACT',key:'exact01'});
  const reservation=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-EXACT',
    lines:[{productId:p.id,quantityBase:'21'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-exact-21',now});
  assert.equal(reservation.allocations[0].quantityBase,'21');
  const balance=bigGet(db,'SELECT on_hand_base,reserved_base FROM inventory_balances WHERE branch_id=?',branchId);
  assert.equal(balance.on_hand_base,1000n);
  assert.equal(balance.reserved_base,21n);
  const view=listInventoryBalances(db,{branchId,productId:p.id,now});
  assert.equal(view[0].available_base,'979');
});

test('non-expiry-tracked batches use FIFO even when a newer batch has an earlier optional expiry',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','loc-fifo-policy-01');
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'INV-FIFO-001',
    name:'صنف يتبع FIFO',baseUnitId:'unit-tablet',trackingPolicy:'batch_required_only',now});
  const purchasableUnit=addProductUnitVersion(db,{actorUserId:userId,branchId,productId:p.id,unitId:'unit-strip',
    numerator:10,denominator:1,effectiveAt:'2026-05-01T00:00:00.000Z',now});
  receive(db,userId,branchId,saleable.id,p.id,purchasableUnit.id,{number:'GR-FIFO-OLD',qty:1,
    expiry:'2027-12-01',batch:'LOT-OLD',receiptAt:'2026-05-29T00:00:00.000Z',key:'fifo-old'});
  receive(db,userId,branchId,saleable.id,p.id,purchasableUnit.id,{number:'GR-FIFO-NEW',qty:1,
    expiry:'2027-01-01',batch:'LOT-NEW',receiptAt:'2026-05-30T00:00:00.000Z',key:'fifo-new'});
  const reservation=reserveStockFefo(db,{actorUserId:userId,branchId,sourceType:'order',sourceId:'ORDER-FIFO',
    lines:[{productId:p.id,quantityBase:'1'}],expiresAt:'2026-06-01T01:00:00.000Z',
    idempotencyKey:'reserve-fifo-policy-01',now});
  assert.equal(reservation.allocations[0].expiryDate,'2027-12-01');
});

test('M8 WAC values receipts and sale issues independently of FEFO batch cost',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'WAC-MAIN','saleable','m8-wac-location');
  const {product:p}=product(db,userId,branchId,'M8-WAC-001');
  const receiveAtCost=(number,batch,cost,key)=>{
    const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:number,sourceType:'opening',
      receivedAt:now,idempotencyKey:key+'-create',now});
    addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId:p.id,
      productUnitId:p.baseProductUnitId,quantityNumerator:10,batchNumber:batch,expiryDate:'2027-01-01',
      locationId:saleable.id,unitCostScaled:String(cost),idempotencyKey:key+'-line',now});
    postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,idempotencyKey:key+'-post',now});
  };
  receiveAtCost('M8-WAC-GR-1','M8-WAC-LOT-1','100000000','m8-wac-receipt-1');
  receiveAtCost('M8-WAC-GR-2','M8-WAC-LOT-2','200000000','m8-wac-receipt-2');
  let valuation=getInventoryValuation(db,{branchId,productId:p.id})[0];
  assert.equal(valuation.quantity_base,'20');
  assert.equal(valuation.inventory_value_scaled,'3000000000');
  assert.equal(valuation.wac_unit_cost_scaled,'150000000');
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'2500',effectiveAt:now,idempotencyKey:'m8-wac-price',now});
  const sale=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:5}],
    idempotencyKey:'m8-wac-sale-create',now});
  postSale(db,{actorUserId:userId,branchId,saleId:sale.id,idempotencyKey:'m8-wac-sale-post',now});
  valuation=getInventoryValuation(db,{branchId,productId:p.id})[0];
  assert.equal(valuation.quantity_base,'15');
  assert.equal(valuation.inventory_value_scaled,'2250000000');
  assert.equal(valuation.wac_unit_cost_scaled,'150000000');
  const issueCost=db.prepare('SELECT CAST(SUM(cogs_value_scaled) AS TEXT) AS value FROM inventory_issue_costs WHERE branch_id=? AND product_id=?').get(branchId,p.id);
  assert.equal(issueCost.value,'750000000');
  assert.equal(db.prepare("SELECT count(*) AS n FROM journal_entries WHERE source_type='sale_issue' AND posting_kind='cogs' AND status='posted'").get().n,1);
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,true);
});

test('M8 values a multi-batch sale at one pre-issue WAC snapshot per product',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'WAC-MULTI','saleable','m8-wac-multi-location');
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M8-WAC-MULTI-001',
    name:'دواء متوسط التكلفة',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  const receiveAtCost=(number,batch,quantity,cost,expiry,key)=>{
    const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:number,sourceType:'opening',
      receivedAt:now,idempotencyKey:key+'-create',now});
    addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId:p.id,
      productUnitId:p.baseProductUnitId,quantityNumerator:quantity,batchNumber:batch,expiryDate:expiry,
      locationId:saleable.id,unitCostScaled:String(cost),idempotencyKey:key+'-line',now});
    postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,idempotencyKey:key+'-post',now});
  };
  receiveAtCost('M8-WAC-MULTI-GR-1','M8-WAC-MULTI-LOT-1',1,'100000000','2027-01-01','m8-wac-multi-1');
  receiveAtCost('M8-WAC-MULTI-GR-2','M8-WAC-MULTI-LOT-2',2,'200000000','2027-02-01','m8-wac-multi-2');
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'1000',effectiveAt:now,idempotencyKey:'m8-wac-multi-price',now});
  const sale=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:2}],
    idempotencyKey:'m8-wac-multi-sale-create',now});
  const posted=postSale(db,{actorUserId:userId,branchId,saleId:sale.id,idempotencyKey:'m8-wac-multi-sale-post',now});
  const issueLines=db.prepare('SELECT id,batch_id FROM sale_issue_lines WHERE sale_issue_id=? ORDER BY id').all(posted.issueId);
  assert.equal(issueLines.length,2);
  const costs=db.prepare('SELECT CAST(wac_unit_cost_scaled AS TEXT) AS unit_cost,CAST(cogs_value_scaled AS TEXT) AS cogs FROM inventory_issue_costs WHERE branch_id=? AND sale_issue_line_id IN (?,?) ORDER BY sale_issue_line_id')
    .all(branchId,...issueLines.map(x=>x.id));
  assert.equal(costs.length,2);
  assert.equal(costs[0].unit_cost,'166666667');
  assert.equal(costs[1].unit_cost,'166666667');
  assert.equal(costs.reduce((sum,row)=>sum+BigInt(row.cogs),0n),333333334n);
  const event=db.prepare("SELECT CAST(quantity_delta_base AS TEXT) AS quantity_delta,CAST(balance_quantity_after AS TEXT) AS balance_quantity,CAST(balance_value_after AS TEXT) AS balance_value FROM inventory_cost_events WHERE branch_id=? AND product_id=? AND event_type='issue_out'")
    .get(branchId,p.id);
  assert.deepEqual({...event},{quantity_delta:'-2',balance_quantity:'1',balance_value:'166666666'});
  assert.equal(reconcileInventoryValuation(db,{branchId}).find(x=>x.productId===p.id).reconciles,true);
});

test('M8 migration values pre-existing saleable stock once per batch and posts opening inventory journal',t=>{
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m8-opening-'));
  const dbPath=join(dir,'opening.sqlite'),partial=join(dir,'migrations-before-m8');
  mkdirSync(partial,{recursive:true});
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const source=join(dirname(fileURLToPath(import.meta.url)),'../migrations');
  for(const name of readdirSync(source).filter(name=>/^000[1-9]_.*\.sql$/.test(name))) {
    copyFileSync(join(source,name),join(partial,name));
  }
  migrateDatabase({dbPath,migrationsDir:partial});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  let db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');
  const saleable=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'M8-OPENING',
    name:'مخزن افتتاحي',locationType:'saleable',idempotencyKey:'m8-opening-location',now});
  const p=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'M8-OPENING-001',
    name:'مخزون سابق للترحيل',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'M8-OPENING-GR',
    sourceType:'opening',receivedAt:now,idempotencyKey:'m8-opening-receipt',now});
  addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:p.id,
    productUnitId:p.baseProductUnitId,quantityNumerator:10,batchNumber:'M8-OPENING-LOT',expiryDate:'2027-01-01',
    locationId:saleable.id,unitCostScaled:'100000000',idempotencyKey:'m8-opening-line',now});
  const receiptLine=db.prepare('SELECT id FROM goods_receipt_lines WHERE receipt_id=?').get(receipt.id).id;
  const batchId='m8-opening-batch',movementId='m8-opening-movement';
  db.prepare("INSERT INTO stock_movements(id,branch_id,movement_type,source_type,source_id,status,occurred_at) VALUES(?,?,'receipt','goods_receipt',?,'draft',?)")
    .run(movementId,boot.branchId,receipt.id,now);
  db.prepare(`INSERT INTO batches(id,branch_id,product_id,receipt_line_id,batch_number,expiry_date,manufactured_date,status,
    original_unit_cost_scaled,received_at,created_at) VALUES(?,?,?,?,?,?,NULL,'active',?,?,?)`)
    .run(batchId,boot.branchId,p.id,receiptLine,'M8-OPENING-LOT','2027-01-01','100000000',now,now);
  db.prepare(`INSERT INTO stock_movement_lines(id,movement_id,branch_id,product_id,batch_id,from_location_id,to_location_id,
    quantity_base,unit_cost_scaled,line_value_scaled,receipt_line_id,created_at) VALUES(?,?,?,?,?,NULL,?,?,?,?,?,?)`)
    .run('m8-opening-stock-line',movementId,boot.branchId,p.id,batchId,saleable.id,10,'100000000','1000000000',receiptLine,now);
  db.prepare('INSERT INTO inventory_balances(branch_id,location_id,product_id,batch_id,on_hand_base,reserved_base,updated_at,last_movement_id) VALUES(?,?,?,?,?,0,?,?)')
    .run(boot.branchId,saleable.id,p.id,batchId,10,now,movementId);
  db.prepare("UPDATE stock_movements SET status='posted',posted_at=?,posted_by=? WHERE id=? AND status='draft'")
    .run(now,boot.userId,movementId);
  db.prepare("UPDATE goods_receipts SET status='posted',posted_at=?,posted_by=? WHERE id=? AND status='draft'")
    .run(now,boot.userId,receipt.id);
  db.close();db=null;
  migrateDatabase({dbPath});
  db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');
  const valuation=db.prepare('SELECT CAST(quantity_base AS TEXT) AS quantity,CAST(inventory_value_scaled AS TEXT) AS value,CAST(wac_unit_cost_scaled AS TEXT) AS wac FROM inventory_cost_balances WHERE branch_id=? AND product_id=?')
    .get(boot.branchId,p.id);
  assert.deepEqual({...valuation},{quantity:'10',value:'1000000000',wac:'100000000'});
  const event=db.prepare("SELECT COUNT(*) AS n,CAST(MAX(balance_quantity_after) AS TEXT) AS quantity FROM inventory_cost_events WHERE branch_id=? AND product_id=? AND event_type='opening_balance'")
    .get(boot.branchId,p.id);
  assert.equal(event.n,1);
  assert.equal(event.quantity,'10');
  const journal=db.prepare("SELECT id FROM journal_entries WHERE branch_id=? AND source_type='migration_opening' AND posting_kind='inventory_opening' AND status='posted'")
    .get(boot.branchId);
  assert.ok(journal);
  const totals=db.prepare('SELECT SUM(debit_base_minor) AS debit,SUM(credit_base_minor) AS credit FROM journal_lines WHERE journal_entry_id=?').get(journal.id);
  assert.equal(totals.debit,100000);
  assert.equal(totals.credit,100000);
  assert.equal(db.prepare("SELECT count(*) AS n FROM journal_sources WHERE journal_entry_id=?").get(journal.id).n,1);
  db.close();db=null;
});

test('M8 WAC projection can be reconstructed from ordered immutable events',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'WAC-REBUILD','saleable','m8-wac-rebuild-location');
  const p=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M8-WAC-REBUILD-001',
    name:'دواء إعادة بناء التكلفة',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  const receipt=createGoodsReceipt(db,{actorUserId:userId,branchId,receiptNumber:'M8-WAC-REBUILD-GR',
    sourceType:'opening',receivedAt:now,idempotencyKey:'m8-wac-rebuild-receipt',now});
  addGoodsReceiptLine(db,{actorUserId:userId,branchId,receiptId:receipt.id,productId:p.id,
    productUnitId:p.baseProductUnitId,quantityNumerator:4,batchNumber:'M8-WAC-REBUILD-LOT',
    expiryDate:'2027-01-01',locationId:saleable.id,unitCostScaled:'125000000',
    idempotencyKey:'m8-wac-rebuild-line',now});
  postGoodsReceipt(db,{actorUserId:userId,branchId,receiptId:receipt.id,idempotencyKey:'m8-wac-rebuild-post',now});
  const eventCount=db.prepare('SELECT COUNT(*) AS n FROM inventory_cost_events WHERE branch_id=? AND product_id=?').get(branchId,p.id).n;
  assert.equal(eventCount,1);
  db.exec('DROP TRIGGER inventory_cost_balance_no_delete');
  db.prepare('DELETE FROM inventory_cost_balances WHERE branch_id=? AND product_id=?').run(branchId,p.id);
  const preview=planInventoryValuationRebuild(db,{branchId,productId:p.id});
  assert.equal(preview[0].rebuildable,true);
  assert.equal(preview[0].reconciles,false);
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,false);
  assert.equal(applyInventoryValuationRebuild(db,{branchId,rows:preview,now}),1);
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,true);
});

test('M8 reverses a pre-invoice sale issue using its original WAC and COGS snapshots',t=>{
  const {db,userId,branchId}=setup(t);
  const saleable=location(db,userId,branchId,'MAIN','saleable','m8-sale-reversal-location');
  const {product:p,unit}=product(db,userId,branchId,'M8-SALE-REVERSAL');
  receive(db,userId,branchId,saleable.id,p.id,unit.id,{number:'M8-SALE-REVERSAL-GR',qty:10,
    expiry:'2027-01-01',batch:'M8-SALE-REVERSAL-LOT',key:'m8salerev'});
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId:p.id,productUnitId:p.baseProductUnitId,
    currencyCode:'YER',amountMinor:'100',effectiveAt:now,idempotencyKey:'m8-sale-reversal-price',now});
  const sale=createSale(db,{actorUserId:userId,branchId,currencyCode:'YER',
    lines:[{productId:p.id,productUnitId:p.baseProductUnitId,quantityNumerator:10}],
    idempotencyKey:'m8-sale-reversal-create',now});
  const posted=postSale(db,{actorUserId:userId,branchId,saleId:sale.id,idempotencyKey:'m8-sale-reversal-post',now});
  const before=getInventoryValuation(db,{branchId,productId:p.id})[0];
  assert.equal(before.quantity_base,'90');
  const reversed=reverseStockMovement(db,{actorUserId:userId,branchId,movementId:posted.movementId,
    reason:'إلغاء بيع قبل إصدار الفاتورة',idempotencyKey:'m8-sale-reversal-movement',now});
  assert.equal(reversed.productsReversed,1);
  assert.equal(reversed.journalReversed,true);
  assert.throws(()=>issueInvoiceForSale(db,{actorUserId:userId,branchId,saleId:sale.id,payments:[],
    idempotencyKey:'m8-invoice-after-sale-reversal',now}),/posted sale and stock issue/);
  const after=getInventoryValuation(db,{branchId,productId:p.id})[0];
  assert.equal(after.quantity_base,'100');
  assert.equal(after.inventory_value_scaled,'250000000');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_issue_cost_reversals WHERE branch_id=?').get(branchId).n,1);
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,true);
  assert.equal(reconcileAccounting(db,{branchId}).reconciles,true);
});
