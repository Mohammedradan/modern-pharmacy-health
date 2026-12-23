import { readDashboard } from '../src/platform/services/dashboard.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCatalogProduct } from '../src/platform/catalog/service.js';
import { createInventoryHttpHandlers } from '../src/platform/inventory/http-inventory.js';
import { reconcileInventoryValuation } from '../src/platform/accounting/wac.js';
import { reconcileAccounting } from '../src/platform/accounting/service.js';

const now='2026-06-01T00:00:00.000Z';
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'modern-pharmacy-m4-http-'));
  const dbPath=join(dir,'inventory-http.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  migrateDatabase({dbPath});
  const boot=bootstrapPlatform({dbPath,ownerName:'Owner',ownerPhone:'+967700000001'});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const session=createSession(db,{userId:boot.userId,now});
  const errors=[];
  const handler=createInventoryHttpHandlers(db,{
    allowedOrigins:['https://pharmacy.example.test'],
    clock:()=>new Date(now),
    onError:error=>errors.push(error),
    reservationSourcePolicy:({action,sourceType,sourceId,reservationId})=>{
      if(action==='create') return sourceType==='order' && typeof sourceId==='string' && sourceId.startsWith('ORDER-');
      const source=db.prepare('SELECT source_type,source_id FROM stock_reservations WHERE id=? AND branch_id=?')
        .get(reservationId,boot.branchId);
      return Boolean(source && source.source_type==='order' && source.source_id.startsWith('ORDER-'));
    }
  });
  const headers={origin:'https://pharmacy.example.test',cookie:`__Host-pharmacy_session=${session.token}`,
    'x-csrf-token':session.csrfToken,'idempotency-key':'inventory-http-test-001'};
  return {db,...boot,handler,headers,errors};
}

test('inventory HTTP API posts receipts and exposes balances without direct balance writes',async t=>{
  const {db,userId,branchId,handler,headers,errors}=setup(t);
  const anonymous=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{}});
  assert.equal(anonymous.status,401);
  const directBalanceWrite=await handler({method:'PUT',path:'/api/v1/inventory/balances',headers,body:{onHandBase:999}});
  assert.equal(directBalanceWrite.status,404);
  const unconfiguredReservations=createInventoryHttpHandlers(db,{allowedOrigins:['https://pharmacy.example.test'],clock:()=>new Date(now)});
  const reservationWithoutSourcePolicy=await unconfiguredReservations({method:'POST',path:'/api/v1/inventory/reservations',
    headers:{...headers,'idempotency-key':'reservation-policy-missing'},body:{sourceType:'order',sourceId:'ORDER-UNVERIFIED',lines:[],expiresAt:'2026-06-01T01:00:00.000Z'}});
  assert.equal(reservationWithoutSourcePolicy.status,503);
  assert.equal(reservationWithoutSourcePolicy.body.error,'RESERVATION_SOURCE_POLICY_NOT_CONFIGURED');
  const noCsrf=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{origin:headers.origin,cookie:headers.cookie},body:{code:'MAIN',name:'المخزن'}});
  assert.equal(noCsrf.status,403);
  const product=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M4-HTTP-1',
    name:'دواء المخزون',baseUnitId:'unit-tablet',now});
  const location=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':'http-location-001'},
    body:{code:'MAIN',name:'المخزن الرئيسي',locationType:'saleable'}});
  assert.equal(location.status,201,errors.map(e=>e.stack||e.message).join('\n'));
  const replay=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':'http-location-001'},
    body:{code:'MAIN',name:'المخزن الرئيسي',locationType:'saleable'}});
  assert.equal(replay.status,201);
  assert.equal(replay.body.location.id,location.body.location.id);
  const conflict=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':'http-location-001'},
    body:{code:'MAIN',name:'اسم مختلف',locationType:'saleable'}});
  assert.equal(conflict.status,409);
  const receipt=await handler({method:'POST',path:'/api/v1/inventory/receipts',
    headers:{...headers,'idempotency-key':'http-receipt-001'},
    body:{receiptNumber:'HTTP-GR-1',sourceType:'opening',receivedAt:now}});
  assert.equal(receipt.status,201);
  const line=await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/lines`,
    headers:{...headers,'idempotency-key':'http-receipt-line-1'},
    body:{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:10,
      batchNumber:'HTTP-LOT-1',expiryDate:'2026-06-05',locationId:location.body.location.id,unitCostScaled:'1500000'}});
  assert.equal(line.status,201);
  const drafts=await handler({method:'GET',path:'/api/v1/inventory/receiving-context',headers,query:{workspace:'1'}});
  assert.equal(drafts.body.receipts[0].lines[0].cost,'1500000');
  assert.equal(drafts.body.receipts[0].status,'draft');
  assert.equal(drafts.body.expiryAlertDays,90);
  const stale=await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/post`,
    headers,body:{expectedLineIds:[]}});
  assert.equal(stale.status,409);
  assert.equal(stale.body.error,'RECEIPT_CHANGED');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get().n,0);
  const posted=await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/post`,
    headers:{...headers,'idempotency-key':'http-receipt-post-1'},body:{expectedLineIds:[line.body.line.id]}});
  assert.equal(posted.status,200);
  const movement=await handler({method:'GET',path:`/api/v1/inventory/movements/${posted.body.result.movementId}`,headers:{cookie:headers.cookie}});
  assert.equal(movement.status,200);
  assert.equal(movement.body.lines[0].quantity_base,'10');
  assert.equal(movement.body.lines[0].unit_cost_scaled,'1500000');
  const balances=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{cookie:headers.cookie}});
  assert.equal(balances.status,200);
  assert.equal(balances.body.balances[0].on_hand_base,'10');
  const batches=await handler({method:'GET',path:'/api/v1/inventory/batches',headers:{cookie:headers.cookie}});
  assert.equal(batches.status,200);
  assert.equal(batches.body.batches[0].batch_number,'HTTP-LOT-1');
  assert.equal(batches.body.batches[0].on_hand_base,'10');
  const overview=await handler({method:'GET',path:'/api/v1/inventory/overview',headers});
  assert.equal(overview.status,200);
  assert.equal(overview.body.branchId,branchId);
  assert.equal(overview.body.alerts.lowStock,1);
  assert.equal(overview.body.alerts.nearExpiry,1);
  assert.equal(overview.body.alerts.alerts.find(a=>a.kind==='nearExpiry').batchId,batches.body.batches[0].id);
  const alerts=overview.body.alerts.alerts.map(({batchId,...item})=>item);
  assert.deepEqual({...overview.body.alerts,alerts},readDashboard(db,{userId,now}).inventory);
  assert.equal('original_unit_cost_scaled' in overview.body.batches[0],false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_movements').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM inventory_balances').get().n,1);
});

test('inventory HTTP transfer and adjustment commands enforce idempotency and preserve ledger balances',async t=>{
  const {db,userId,branchId,handler,headers,errors}=setup(t);
  const product=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M9-19-HTTP',
    name:'دواء التحويل والتسوية',baseUnitId:'unit-tablet',now});
  const createLocation=async(code,key)=>handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':key},body:{code,name:code,locationType:'saleable'}});
  const source=(await createLocation('M919-A','m919-location-a')).body.location;
  const target=(await createLocation('M919-B','m919-location-b')).body.location;
  const receipt=await handler({method:'POST',path:'/api/v1/inventory/receipts',
    headers:{...headers,'idempotency-key':'m919-receipt-01'},
    body:{receiptNumber:'M9-19-HTTP-GR',sourceType:'opening',receivedAt:now}});
  await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/lines`,
    headers:{...headers,'idempotency-key':'m919-receipt-line'},
    body:{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:20,
      batchNumber:'M9-19-LOT',expiryDate:'2027-01-01',locationId:source.id,unitCostScaled:'2500000'}});
  const posted=await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/post`,
    headers:{...headers,'idempotency-key':'m919-receipt-post'},body:{}});
  assert.equal(posted.status,200);
  const batch=db.prepare('SELECT id FROM batches WHERE branch_id=? AND product_id=?').get(branchId,product.id);
  const transferBody={expectedBranchId:branchId,batchId:batch.id,productId:product.id,fromLocationId:source.id,toLocationId:target.id,
    quantityBase:'8',reason:'نقل إلى رف البيع'};
  for(const endpoint of ['transfers','adjustments',`batches/${batch.id}/status`]) {
    const stale=await handler({method:'POST',path:`/api/v1/inventory/${endpoint}`,headers,
      body:{...transferBody,expectedBranchId:'other'}});
    assert.equal(stale.status,409);
    assert.equal(stale.body.error,'BRANCH_CHANGED');
  }
  const transfer=await handler({method:'POST',path:'/api/v1/inventory/transfers',
    headers:{...headers,'idempotency-key':'m919-transfer-01'},body:transferBody});
  assert.equal(transfer.status,201,errors.map(e=>e.message).join('; '));
  const replay=await handler({method:'POST',path:'/api/v1/inventory/transfers',
    headers:{...headers,'idempotency-key':'m919-transfer-01'},body:transferBody});
  assert.equal(replay.status,201);
  assert.equal(replay.body.movement.id,transfer.body.movement.id);
  const transferConflict=await handler({method:'POST',path:'/api/v1/inventory/transfers',
    headers:{...headers,'idempotency-key':'m919-transfer-01'},body:{...transferBody,quantityBase:'7'}});
  assert.equal(transferConflict.status,409);
  const adjustment=await handler({method:'POST',path:'/api/v1/inventory/adjustments',
    headers:{...headers,'idempotency-key':'m919-adjustment-01'},
    body:{batchId:batch.id,productId:product.id,locationId:target.id,direction:'loss',
      quantityBase:'2',reason:'عجز بعد الجرد'}});
  assert.equal(adjustment.status,201,errors.map(e=>e.message).join('; '));
  const noCsrf=await handler({method:'POST',path:'/api/v1/inventory/adjustments',
    headers:{origin:headers.origin,cookie:headers.cookie,'idempotency-key':'m919-no-csrf'},
    body:{batchId:batch.id,productId:product.id,locationId:target.id,direction:'gain',
      quantityBase:'1',reason:'must reject'}});
  assert.equal(noCsrf.status,403);
  const balances=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{cookie:headers.cookie}});
  const sourceBalance=balances.body.balances.find(x=>x.location_id===source.id);
  const targetBalance=balances.body.balances.find(x=>x.location_id===target.id);
  assert.equal(sourceBalance.on_hand_base,'12');
  assert.equal(targetBalance.on_hand_base,'6');
  const log=query=>handler({method:'GET',path:'/api/v1/inventory/movements',headers,query});
  const overview=await handler({method:'GET',path:'/api/v1/inventory/overview',headers});
  assert.equal(overview.body.batches[0].available_base,'18');
  assert.equal(overview.body.alerts.lowStock,0);
  const filtered=await log({search:'m9-19-lot',type:'transfer',location:target.id});
  assert.equal(filtered.body.rows.length,1);
  assert.equal(filtered.body.rows[0].quantity,'8');
  assert.equal(filtered.body.rows[0].movementId,transfer.body.movement.id);
  assert.equal(filtered.body.rows[0].unit,overview.body.batches[0].unit);
  assert.equal((await log({search:'M9-19-HTTP',offset:'1'})).body.rows.length,2);
  assert.equal((await log({search:'غير موجود'})).body.rows.length,0);
  assert.equal((await log({offset:-1})).status,400);
  assert.equal(balances.body.balances.reduce((sum,x)=>sum+BigInt(x.on_hand_base),0n),18n);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stock_movements WHERE branch_id=? AND status='posted'").get(branchId).n,3);
  assert.equal(reconcileInventoryValuation(db,{branchId})[0].reconciles,true);
  assert.equal(reconcileAccounting(db,{branchId}).reconciles,true);
});

test('inventory HTTP reservation endpoints use FEFO and do not change on-hand quantity',async t=>{
  const {db,userId,branchId,handler,headers}=setup(t);
  const product=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M4-HTTP-2',
    name:'دواء الحجز',baseUnitId:'unit-tablet',now});
  const location=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':'http-location-002'},
    body:{code:'MAIN',name:'المخزن الرئيسي',locationType:'saleable'}});
  const receipt=await handler({method:'POST',path:'/api/v1/inventory/receipts',
    headers:{...headers,'idempotency-key':'http-receipt-002'},
    body:{receiptNumber:'HTTP-GR-2',sourceType:'opening',receivedAt:now}});
  await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/lines`,
    headers:{...headers,'idempotency-key':'http-receipt-line-2'},
    body:{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:20,
      batchNumber:'HTTP-LOT-2',expiryDate:'2027-01-01',locationId:location.body.location.id,unitCostScaled:'100'}});
  const posted=await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/post`,
    headers:{...headers,'idempotency-key':'http-receipt-post-2'},body:{}});
  assert.equal(posted.status,200);
  const unownedReservation=await handler({method:'POST',path:'/api/v1/inventory/reservations',
    headers:{...headers,'idempotency-key':'http-reserve-unowned'},
    body:{sourceType:'order',sourceId:'UNOWNED-ORDER',lines:[{productId:product.id,quantityBase:'1'}],
      expiresAt:'2026-06-01T01:00:00.000Z'}});
  assert.equal(unownedReservation.status,404);
  const reservation=await handler({method:'POST',path:'/api/v1/inventory/reservations',
    headers:{...headers,'idempotency-key':'http-reserve-0001'},
    body:{sourceType:'order',sourceId:'ORDER-HTTP-1',lines:[{productId:product.id,quantityBase:'8'}],
      expiresAt:'2026-06-01T01:00:00.000Z'}});
  assert.equal(reservation.status,201);
  const snapshot=await handler({method:'GET',path:'/api/v1/inventory/overview',headers});
  for(const row of [snapshot.body.balances[0],snapshot.body.batches[0]]) {
    assert.equal(row.reserved_base,'8');
    assert.equal(row.available_base,'12');
  }
  const beforeRelease=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{cookie:headers.cookie}});
  assert.equal(beforeRelease.body.balances[0].on_hand_base,'20');
  assert.equal(beforeRelease.body.balances[0].reserved_base,'8');
  const released=await handler({method:'POST',path:`/api/v1/inventory/reservations/${reservation.body.reservation.id}/release`,
    headers:{...headers,'idempotency-key':'http-release-0001'},body:{}});
  assert.equal(released.status,200);
  const afterRelease=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{cookie:headers.cookie}});
  assert.equal(afterRelease.body.balances[0].on_hand_base,'20');
  assert.equal(afterRelease.body.balances[0].reserved_base,'0');
});


test('inventory API requires explicit quarantine inspection and supports audited movement reversal',async t=>{
  const {db,userId,branchId,handler,headers}=setup(t);
  const product=createCatalogProduct(db,{actorUserId:userId,branchId,sku:'M4-QUAR-HTTP',
    name:'دواء حجر',baseUnitId:'unit-tablet',now});
  const saleable=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':'http-saleable-001'},
    body:{code:'MAIN',name:'المخزن',locationType:'saleable'}});
  const quarantine=await handler({method:'POST',path:'/api/v1/inventory/locations',
    headers:{...headers,'idempotency-key':'http-quarantine-01'},
    body:{code:'QUARANTINE',name:'الحجر',locationType:'quarantine'}});
  const receipt=await handler({method:'POST',path:'/api/v1/inventory/receipts',
    headers:{...headers,'idempotency-key':'http-quar-receipt'},
    body:{receiptNumber:'HTTP-QUAR-1',sourceType:'opening',receivedAt:now}});
  await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/lines`,
    headers:{...headers,'idempotency-key':'http-quar-line-01'},
    body:{productId:product.id,productUnitId:product.baseProductUnitId,quantityNumerator:10,
      batchNumber:'HTTP-QUAR-LOT',expiryDate:'2027-01-01',locationId:saleable.body.location.id,
      rejectedQuantityBase:4,unitCostScaled:'100'}});
  const posted=await handler({method:'POST',path:`/api/v1/inventory/receipts/${receipt.body.receipt.id}/post`,
    headers:{...headers,'idempotency-key':'http-quar-post-01'},body:{}});
  assert.equal(posted.status,200);
  const released=await handler({method:'POST',path:'/api/v1/inventory/quarantine/release',
    headers:{...headers,'idempotency-key':'http-quar-release'},
    body:{batchId:db.prepare('SELECT id FROM batches WHERE product_id=?').get(product.id).id,
      productId:product.id,fromLocationId:quarantine.body.location.id,toLocationId:saleable.body.location.id,
      quantityBase:2,inspectionDecision:'saleable',reason:'فحص جودة ناجح'}});
  assert.equal(released.status,201);
  const reversal=await handler({method:'POST',path:`/api/v1/inventory/movements/${released.body.movement.id}/reverse`,
    headers:{...headers,'idempotency-key':'http-quar-reverse'},
    body:{reason:'إعادة الحجر بعد المراجعة'}});
  assert.equal(reversal.status,201);
  const balances=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{cookie:headers.cookie}});
  assert.equal(balances.status,200);
  assert.equal(balances.body.balances.find(x=>x.location_id===saleable.body.location.id).on_hand_base,'6');
  assert.equal(balances.body.balances.find(x=>x.location_id===quarantine.body.location.id).on_hand_base,'4');
});


test('cashier can read inventory but cannot create locations or post receipts',async t=>{
  const {db,branchId,handler}=setup(t);
  db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('m4-cashier','Cashier','+967700000099',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run(branchId,'m4-cashier',now);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)')
    .run('m4-cashier-role','m4-cashier','role-cashier',branchId,now);
  const session=createSession(db,{userId:'m4-cashier',now});
  const headers={origin:'https://pharmacy.example.test',cookie:`__Host-pharmacy_session=${session.token}`,
    'x-csrf-token':session.csrfToken,'idempotency-key':'cashier-inventory-01'};
  const read=await handler({method:'GET',path:'/api/v1/inventory/balances',headers:{cookie:headers.cookie}});
  assert.equal(read.status,200);
  for(const endpoint of ['overview','movements']) {
    const path='/api/v1/inventory/'+endpoint;
    assert.equal((await handler({method:'GET',path,headers})).status,200);
    assert.equal((await handler({method:'GET',path})).status,401);
  }
  for(const endpoint of ['transfers','adjustments','batches/example/status']) {
    assert.equal((await handler({method:'POST',path:'/api/v1/inventory/'+endpoint,headers})).status,403);
  }
  const location=await handler({method:'POST',path:'/api/v1/inventory/locations',headers,
    body:{code:'CASHIER',name:'ممنوع'}});
  assert.equal(location.status,403);
  const receipt=await handler({method:'POST',path:'/api/v1/inventory/receipts',headers,
    body:{receiptNumber:'CASHIER-RECEIPT',sourceType:'opening',receivedAt:now}});
  assert.equal(receipt.status,403);
});


test('inventory reads are denied when the authenticated user is not a member of the default branch',async t=>{
  const {db,handler}=setup(t);
  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run('m4-other-branch','OTHER','Other branch',0,1,now,now);
  db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('other-branch-user','Other branch user','+967700000098',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run('m4-other-branch','other-branch-user',now);
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)')
    .run('other-branch-manager','other-branch-user','role-branch-manager','m4-other-branch',now);
  const session=createSession(db,{userId:'other-branch-user',now});
  const result=await handler({method:'GET',path:'/api/v1/inventory/balances',
    headers:{cookie:`__Host-pharmacy_session=${session.token}`}});
  assert.equal(result.status,403);
  for(const endpoint of ['overview','movements']) {
    assert.equal((await handler({method:'GET',path:'/api/v1/inventory/'+endpoint,
      headers:{cookie:`__Host-pharmacy_session=${session.token}`}})).status,403);
  }
});

test('all receiving commands refuse a changed branch before writing a draft or inventory',async t=>{
  const {db,handler,headers}=setup(t);
  for(const suffix of ['', '/unknown/lines', '/unknown/post']) {
    const response=await handler({method:'POST',path:'/api/v1/inventory/receipts'+suffix,headers,
      body:{expectedBranchId:'different',receiptNumber:'WRONG',receivedAt:now}});
    assert.equal(response.status,409);
    assert.equal(response.body.error,'BRANCH_CHANGED');
  }
  assert.equal(db.prepare('SELECT count(*) n FROM goods_receipts').get().n,0);
});
