import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import {
  createCatalogCategory, createCatalogProduct, addProductUnitVersion,
  addProductBarcode, setGlobalProductPrice, setBranchProductPrice,
  resolveProductPrice, updateCatalogProduct, deactivateCatalogProduct,
  deactivateCatalogCategory, deactivateCatalogUnit, updateCatalogCategory, updateCatalogUnit, listCatalogProducts, lookupCatalogBarcode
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

test('starts a new product unit at the open receipt time without backdating the product row', t => {
  const { db, userId, branchId } = setup(t);
  const received = '2026-05-31T10:00:00.000Z';
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-BACK', name:'صنف بسند مفتوح',
    baseUnitId:'unit-tablet', now, effectiveAt:received
  });
  const unit = db.prepare('SELECT valid_from FROM product_units WHERE product_id=?').get(product.id);
  const row = db.prepare('SELECT created_at FROM products WHERE id=?').get(product.id);
  assert.equal(unit.valid_from, received);
  assert.equal(row.created_at, now);
  assert.throws(() => createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'MED-FUTURE', name:'صنف مستقبلي',
    baseUnitId:'unit-tablet', now, effectiveAt:'2026-06-02T00:00:00.000Z'
  }), /future/);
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


test('updates product descriptive fields with policy checks and immutable SKU/base unit', t => {
  const { db, userId, branchId } = setup(t);
  const category = createCatalogCategory(db, {
    actorUserId:userId, branchId, code:'RX', name:'أدوية بوصفة',
    trackingPolicy:'batch_expiry_required', now
  });
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'RX-001', name:'اسم قديم',
    categoryId:category.id, baseUnitId:'unit-tablet', now
  });
  const updated = updateCatalogProduct(db, {
    actorUserId:userId, branchId, productId:product.id,
    name:'اسم جديد', genericName:'مادة فعالة', manufacturer:'مصنع',
    now:'2026-06-02T00:00:00.000Z'
  });
  assert.equal(updated.name,'اسم جديد');
  assert.equal(updated.genericName,'مادة فعالة');
  const stored = db.prepare('SELECT sku,name,search_name,base_unit_id FROM products WHERE id=?').get(product.id);
  assert.equal(stored.sku,'RX-001');
  assert.equal(stored.name,'اسم جديد');
  assert.equal(stored.search_name,'اسم جديد');
  assert.equal(stored.base_unit_id,'unit-tablet');
  assert.throws(() => updateCatalogProduct(db, {
    actorUserId:userId, branchId, productId:product.id,
    trackingPolicy:'not_tracked', now:'2026-06-03T00:00:00.000Z'
  }), /cannot weaken/);
});

test('prevents deactivating referenced categories and units, then permits safe deactivation', t => {
  const { db, userId, branchId } = setup(t);
  const category = createCatalogCategory(db, {
    actorUserId:userId, branchId, code:'CAT-1', name:'تصنيف',
    trackingPolicy:'batch_expiry_required', now
  });
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'CAT-001', name:'منتج',
    categoryId:category.id, baseUnitId:'unit-tablet', now
  });
  assert.throws(() => deactivateCatalogCategory(db, {
    actorUserId:userId, branchId, categoryId:category.id, now
  }), /still assigned/);
  assert.throws(() => deactivateCatalogUnit(db, {
    actorUserId:userId, branchId, unitId:'unit-tablet', now
  }), /still used/);
  deactivateCatalogProduct(db, {
    actorUserId:userId, branchId, productId:product.id,
    now:'2026-06-02T00:00:00.000Z'
  });
  assert.equal(deactivateCatalogCategory(db, {
    actorUserId:userId, branchId, categoryId:category.id,
    now:'2026-06-03T00:00:00.000Z'
  }).changed,true);
  assert.equal(deactivateCatalogUnit(db, {
    actorUserId:userId, branchId, unitId:'unit-tablet',
    now:'2026-06-04T00:00:00.000Z'
  }).changed,true);
});


test('updates category and unit metadata while preserving stable codes and precision policy', t => {
  const { db, userId, branchId } = setup(t);
  const category = createCatalogCategory(db, {
    actorUserId:userId, branchId, code:'META-CAT', name:'اسم تصنيف',
    trackingPolicy:'batch_required_only', now
  });
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'META-001', name:'منتج',
    categoryId:category.id, baseUnitId:'unit-tablet', trackingPolicy:'batch_required_only', now
  });
  const updatedCategory = updateCatalogCategory(db, {
    actorUserId:userId, branchId, categoryId:category.id,
    name:'اسم تصنيف جديد', now:'2026-06-02T00:00:00.000Z'
  });
  assert.equal(updatedCategory.name,'اسم تصنيف جديد');
  assert.throws(() => updateCatalogCategory(db, {
    actorUserId:userId, branchId, categoryId:category.id,
    trackingPolicy:'batch_expiry_required', now:'2026-06-03T00:00:00.000Z'
  }), /cannot be strengthened/);
  const updatedUnit = updateCatalogUnit(db, {
    actorUserId:userId, branchId, unitId:'unit-tablet',
    name:'حبة', symbol:'pc', now:'2026-06-04T00:00:00.000Z'
  });
  assert.equal(updatedUnit.name,'حبة');
  assert.equal(db.prepare('SELECT code,precision_policy FROM units WHERE id=?').get('unit-tablet').precision_policy,'integer');
  assert.equal(db.prepare('SELECT count(*) AS n FROM products WHERE id=?').get(product.id).n,1);
});


test('searches catalog by Arabic generic name as well as display name and SKU', t => {
  const { db, userId, branchId } = setup(t);
  createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'GEN-001', name:'اسم تجاري',
    genericName:'باراسيتامول', baseUnitId:'unit-tablet', now
  });
  const results = listCatalogProducts(db, { search:'باراسيتامول' });
  assert.equal(results.length,1);
  assert.equal(results[0].sku,'GEN-001');
});


test('resolves only the effective active barcode mapping with product-unit version details', t => {
  const { db, userId, branchId } = setup(t);
  const product = createCatalogProduct(db, {
    actorUserId:userId, branchId, sku:'BAR-001', name:'دواء باركود',
    baseUnitId:'unit-tablet', now
  });
  addProductBarcode(db, {
    actorUserId:userId, branchId, productId:product.id,
    productUnitId:product.baseProductUnitId, code:' 0012345678905 ', now
  });
  const found = lookupCatalogBarcode(db, { code:'0012345678905', at:now });
  assert.equal(found.product.sku,'BAR-001');
  assert.equal(found.productUnit.numerator,'1');
  assert.equal(lookupCatalogBarcode(db, { code:'0012345678905', at:'2025-01-01T00:00:00.000Z' }),null);
});
