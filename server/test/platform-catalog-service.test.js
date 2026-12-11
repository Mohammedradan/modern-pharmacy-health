import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import {
  createCatalogCategory, createCatalogProduct, addProductUnitVersion,
  addProductBarcode, setGlobalProductPrice, setBranchProductPrice,
  resolveProductPrice
} from '../src/platform/catalog/service.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m3-catalog-'));
  const dbPath = join(dir, 'catalog.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000001' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  return { db, ...boot };
}

const now = '2026-06-01T00:00:00.000Z';

test('creates product with exactly one immutable 1:1 base unit', t => {
  const { db, userId, branchId } = setup(t);
  const category = createCatalogCategory(db, {
    actorUserId:userId, branchId, code:'MEDICINE', name:'أدوية',
    trackingPolicy:'batch_expiry_required', now
  });
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-001', name:'باراسيتامول',
    categoryId:category.id, baseUnitId:'unit-tablet', now
  });
  const rows = db.prepare('SELECT unit_id,to_base_numerator,to_base_denominator,is_base,valid_to FROM product_units WHERE product_id=?')
    .all(product.id);
  assert.equal(rows.length,1);
  assert.equal(rows[0].unit_id, 'unit-tablet');
  assert.equal(rows[0].to_base_numerator, 1);
  assert.equal(rows[0].to_base_denominator, 1);
  assert.equal(rows[0].is_base, 1);
  assert.equal(rows[0].valid_to, null);
  assert.throws(() => createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-002', name:'منتج مخالف',
    categoryId:category.id, baseUnitId:'unit-tablet', trackingPolicy:'not_tracked', now
  }), /cannot weaken/);
});

test('creates and versions exact product-unit conversions without rewriting history', t => {
  const { db, userId, branchId } = setup(t);
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-002', name:'دواء تجريبي',
    baseUnitId:'unit-tablet', now
  });
  const first = addProductUnitVersion(db, {
    actorUserId:userId, branchId, productId:product.id, unitId:'unit-strip',
    numerator:10, denominator:1, effectiveAt:now, now
  });
  const second = addProductUnitVersion(db, {
    actorUserId:userId, branchId, productId:product.id, unitId:'unit-strip',
    numerator:12, denominator:1, effectiveAt:'2026-07-01T00:00:00.000Z',
    now:'2026-06-02T00:00:00.000Z'
  });
  assert.equal(second.versionNo,2);
  assert.equal(second.numerator,'12');
  assert.equal(db.prepare('SELECT to_base_numerator,valid_to FROM product_units WHERE id=?').get(first.id).to_base_numerator,10);
  assert.equal(db.prepare('SELECT valid_to FROM product_units WHERE id=?').get(first.id).valid_to,'2026-07-01T00:00:00.000Z');
  assert.throws(() => db.prepare('UPDATE product_units SET to_base_numerator=99 WHERE id=?').run(first.id), /immutable/);
});

test('barcode remapping creates a new effective version without rewriting history', t => {
  const { db, userId, branchId } = setup(t);
  const firstProduct = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-010', name:'منتج أول',
    baseUnitId:'unit-tablet', now
  });
  const secondProduct = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-011', name:'منتج ثان',
    baseUnitId:'unit-capsule', now
  });
  const first = addProductBarcode(db, {
    actorUserId:userId, branchId, productId:firstProduct.id,
    productUnitId:firstProduct.baseProductUnitId, code:'0099911122233', now
  });
  const second = addProductBarcode(db, {
    actorUserId:userId, branchId, productId:secondProduct.id,
    productUnitId:secondProduct.baseProductUnitId, code:'0099911122233',
    effectiveAt:'2026-07-01T00:00:00.000Z', now:'2026-06-02T00:00:00.000Z'
  });
  assert.equal(db.prepare('SELECT valid_to FROM barcodes WHERE id=?').get(first.id).valid_to,
    '2026-07-01T00:00:00.000Z');
  assert.equal(db.prepare('SELECT supersedes_id FROM barcodes WHERE id=?').get(second.id).supersedes_id,first.id);
});

test('barcodes map to one active product unit and price resolution prefers branch override', t => {
  const { db, userId, branchId } = setup(t);
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-003', name:'دواء سعر',
    baseUnitId:'unit-tablet', now
  });
  const barcode = addProductBarcode(db, {
    actorUserId:userId, branchId, productId:product.id,
    productUnitId:product.baseProductUnitId, code:'0001234567890',
    isPrimary:true, now
  });
  assert.equal(barcode.code,'0001234567890');
  setGlobalProductPrice(db, {
    actorUserId:userId, branchId, productId:product.id,
    productUnitId:product.baseProductUnitId, currencyCode:'YER',
    amountMinor:'1200', effectiveAt:now, now
  });
  setBranchProductPrice(db, {
    actorUserId:userId, branchId, productId:product.id,
    productUnitId:product.baseProductUnitId, currencyCode:'YER',
    amountMinor:'1250', effectiveAt:now, now
  });
  assert.deepEqual(resolveProductPrice(db, {
    branchId, productId:product.id, productUnitId:product.baseProductUnitId,
    currencyCode:'YER', at:now
  }), { amountMinor:'1250', source:'branch' });
  assert.deepEqual(resolveProductPrice(db, {
    branchId:'another-branch', productId:product.id, productUnitId:product.baseProductUnitId,
    currencyCode:'YER', at:now
  }), { amountMinor:'1200', source:'global' });
  assert.throws(() => addProductBarcode(db, {
    actorUserId:userId, branchId, productId:product.id,
    productUnitId:product.baseProductUnitId, code:'0001234567890', now
  }), /already assigned/);
});
