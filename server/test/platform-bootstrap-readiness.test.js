import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { checkDatabaseReadiness } from '../src/platform/runtime/readiness.js';
import { createVerifiedBackup } from '../src/platform/data/backup.js';
import { createCatalogProduct } from '../src/platform/catalog/service.js';
import { createStockLocation,createGoodsReceipt,addGoodsReceiptLine,postGoodsReceipt } from '../src/platform/inventory/service.js';
import { reconcileAccounting } from '../src/platform/accounting/service.js';
import { reconcileInventoryValuation } from '../src/platform/accounting/wac.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m1-extra-'));
  const dbPath = join(dir, 'source.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  return { dir, dbPath };
}

test('readiness reports a migrated database as ready', t => {
  const { dbPath } = fixture(t);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  const result = checkDatabaseReadiness(db);
  assert.equal(result.ready, true, JSON.stringify(result.checks));
});

test('bootstrap creates one default branch and both scoped owner assignments atomically', t => {
  const { dbPath } = fixture(t);
  const result = bootstrapPlatform({ dbPath, ownerName: 'Initial Owner', ownerPhone: '+967700000000' });
  assert.equal(result.defaultBranchCreated, true);
  assert.equal(result.credentialCreated, false);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS n FROM branches WHERE is_default = 1 AND is_active = 1').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM branch_users').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles WHERE branch_id IS NULL').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs WHERE action = ?').get('platform.bootstrap').n, 1);
});

test('bootstrap refuses a second run without changing the database', t => {
  const { dbPath } = fixture(t);
  bootstrapPlatform({ dbPath, ownerName: 'Initial Owner', ownerEmail: 'owner@example.test' });
  assert.throws(() => bootstrapPlatform({ dbPath, ownerName: 'Second Owner', ownerEmail: 'second@example.test' }), /already contains/);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
});

test('verified backup opens cleanly and preserves migration metadata', async t => {
  const { dir, dbPath } = fixture(t);
  const backupPath = join(dir, 'verified-backup.sqlite');
  const result = await createVerifiedBackup({ dbPath, backupPath });
  assert.equal(result.integrity, 'ok');
  assert.equal(result.foreignKeyErrors, 0);
  assert.equal(result.migrationCount, 34);
});

test('verified backup preserves balanced journals and replayable WAC cost events',async t=>{
  const {dir,dbPath}=fixture(t);
  const boot=bootstrapPlatform({dbPath,ownerName:'Backup Owner',ownerPhone:'+967700000888'});
  const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON;');
  const now='2026-06-01T00:00:00.000Z';
  const location=createStockLocation(db,{actorUserId:boot.userId,branchId:boot.branchId,code:'BACKUP-MAIN',
    name:'مخزن النسخ الاحتياطي',locationType:'saleable',idempotencyKey:'m8-backup-location',now});
  const product=createCatalogProduct(db,{actorUserId:boot.userId,branchId:boot.branchId,sku:'M8-BACKUP-001',
    name:'دواء اختبار النسخ',baseUnitId:'unit-tablet',trackingPolicy:'batch_expiry_required',now});
  const receipt=createGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptNumber:'M8-BACKUP-GR',
    sourceType:'opening',receivedAt:now,idempotencyKey:'m8-backup-receipt',now});
  addGoodsReceiptLine(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,productId:product.id,
    productUnitId:product.baseProductUnitId,quantityNumerator:5,batchNumber:'M8-BACKUP-LOT',expiryDate:'2027-01-01',
    locationId:location.id,unitCostScaled:'100000000',idempotencyKey:'m8-backup-line',now});
  postGoodsReceipt(db,{actorUserId:boot.userId,branchId:boot.branchId,receiptId:receipt.id,
    idempotencyKey:'m8-backup-post',now});
  assert.equal(reconcileAccounting(db,{branchId:boot.branchId}).reconciles,true);
  assert.equal(reconcileInventoryValuation(db,{branchId:boot.branchId})[0].reconciles,true);
  const backupPath=join(dir,'m8-financial-backup.sqlite');
  const result=await createVerifiedBackup({dbPath,backupPath});
  assert.equal(result.integrity,'ok');
  assert.equal(result.foreignKeyErrors,0);
  const backup=new DatabaseSync(backupPath);backup.exec('PRAGMA foreign_keys=ON;');
  try {
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE branch_id=? AND status=?').get(boot.branchId,'posted').n,1);
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM inventory_cost_events WHERE branch_id=?').get(boot.branchId).n,1);
    assert.equal(reconcileAccounting(backup,{branchId:boot.branchId}).reconciles,true);
    assert.equal(reconcileInventoryValuation(backup,{branchId:boot.branchId})[0].reconciles,true);
  } finally { backup.close();db.close(); }
});
