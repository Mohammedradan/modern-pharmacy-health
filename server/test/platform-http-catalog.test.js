import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { createSession } from '../src/platform/authentication.js';
import { createCatalogHttpHandlers } from '../src/platform/catalog/http-catalog.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m3-http-'));
  const dbPath = join(dir, 'catalog-http.sqlite');
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName:'Owner', ownerPhone:'+967700000001' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId:boot.userId, now:'2026-06-01T00:00:00.000Z' });
  const errors = [];
  const handler = createCatalogHttpHandlers(db, {
    allowedOrigins:['https://pharmacy.example.test'],
    clock:() => new Date('2026-06-01T00:00:00.000Z'),
    onError:error => errors.push(error)
  });
  const headers = {
    origin:'https://pharmacy.example.test',
    cookie:`__Host-pharmacy_session=${session.token}`,
    'x-csrf-token':session.csrfToken,
    'idempotency-key':'catalog-test-key-0001'
  };
  return { db, ...boot, handler, headers, errors };
}

test('catalog HTTP API requires session, Origin and CSRF and creates audited products', async t => {
  const { db, handler, headers, errors } = setup(t);
  const anonymous = await handler({
    method:'POST', path:'/api/v1/catalog/products',
    headers:{ origin:headers.origin }, body:{ sku:'A1',name:'دواء',baseUnitId:'unit-tablet' }
  });
  assert.equal(anonymous.status,401);

  const invalidCsrf = await handler({
    method:'POST', path:'/api/v1/catalog/products',
    headers:{ ...headers,'x-csrf-token':'wrong' },
    body:{ sku:'A1',name:'دواء',baseUnitId:'unit-tablet' }
  });
  assert.equal(invalidCsrf.status,403);

  const created = await handler({
    method:'POST', path:'/api/v1/catalog/products', headers,
    body:{ sku:'A1',name:'دواء تجريبي',baseUnitId:'unit-tablet' }
  });
  assert.equal(created.status,201, errors.map(error => error.stack || error.message).join('\\n'));
  assert.equal(created.body.product.sku,'A1');
  const replay = await handler({
    method:'POST', path:'/api/v1/catalog/products', headers,
    body:{ sku:'A1',name:'دواء تجريبي',baseUnitId:'unit-tablet' }
  });
  assert.equal(replay.status,201);
  assert.equal(replay.body.product.id,created.body.product.id);
  const conflict = await handler({
    method:'POST', path:'/api/v1/catalog/products', headers,
    body:{ sku:'A1',name:'اسم مختلف',baseUnitId:'unit-tablet' }
  });
  assert.equal(conflict.status,409);
  assert.equal(conflict.body.error,'IDEMPOTENCY_CONFLICT');
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='catalog.product.created'").get().n,1);

  const listed = await handler({
    method:'GET', path:'/api/v1/catalog/products',
    query:{ search:'تجريبي',limit:'10' }, headers:{ cookie:headers.cookie }
  });
  assert.equal(listed.status,200);
  assert.equal(listed.body.products.length,1);
  assert.equal(listed.body.products[0].name,'دواء تجريبي');
});

test('catalog mutations reject an untrusted Origin', async t => {
  const { handler, headers } = setup(t);
  const result = await handler({
    method:'POST', path:'/api/v1/catalog/categories',
    headers:{ ...headers, origin:'https://attacker.example' },
    body:{ code:'C1',name:'تصنيف' }
  });
  assert.equal(result.status,403);
});


test('catalog HTTP API updates and deactivates products through audited PATCH routes', async t => {
  const { handler, headers, db } = setup(t);
  const created = await handler({
    method:'POST', path:'/api/v1/catalog/products',
    headers:{ ...headers, 'idempotency-key':'catalog-create-0001' },
    body:{ sku:'PATCH-1', name:'اسم قبل التعديل', baseUnitId:'unit-tablet' }
  });
  assert.equal(created.status,201);
  const productId = created.body.product.id;
  const updated = await handler({
    method:'PATCH', path:`/api/v1/catalog/products/${productId}`,
    headers:{ ...headers, 'idempotency-key':'catalog-update-0001' },
    body:{ name:'اسم بعد التعديل', manufacturer:'مصنع محلي' }
  });
  assert.equal(updated.status,200);
  assert.equal(updated.body.product.name,'اسم بعد التعديل');
  const deactivated = await handler({
    method:'PATCH', path:`/api/v1/catalog/products/${productId}/status`,
    headers:{ ...headers, 'idempotency-key':'catalog-disable-0001' },
    body:{ isActive:false }
  });
  assert.equal(deactivated.status,200);
  assert.equal(deactivated.body.result.isActive,false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE entity_id=? AND action IN ('catalog.product.updated','catalog.product.deactivated')").get(productId).n,2);
});


test('catalog HTTP API updates category and unit metadata with idempotency protection', async t => {
  const { handler, headers } = setup(t);
  const created = await handler({
    method:'POST', path:'/api/v1/catalog/categories',
    headers:{ ...headers, 'idempotency-key':'category-create-001' },
    body:{ code:'HTTP-CAT', name:'تصنيف HTTP' }
  });
  assert.equal(created.status,201);
  const categoryId = created.body.category.id;
  const category = await handler({
    method:'PATCH', path:`/api/v1/catalog/categories/${categoryId}`,
    headers:{ ...headers, 'idempotency-key':'category-update-001' },
    body:{ name:'تصنيف HTTP معدل' }
  });
  assert.equal(category.status,200);
  assert.equal(category.body.category.name,'تصنيف HTTP معدل');
  const unit = await handler({
    method:'PATCH', path:'/api/v1/catalog/units/unit-tablet',
    headers:{ ...headers, 'idempotency-key':'unit-update-001' },
    body:{ name:'حبة', symbol:'pc' }
  });
  assert.equal(unit.status,200);
  assert.equal(unit.body.unit.name,'حبة');
});


test('catalog taxonomy can create, edit and safely deactivate unused categories and units',async t=>{
  const {handler,headers}=setup(t);
  const category=await handler({method:'POST',path:'/api/v1/catalog/categories',
    headers:{...headers,'idempotency-key':'taxonomy-category-001'},
    body:{code:'TAXONOMY-TEST',name:'تصنيف تجريبي',trackingPolicy:'batch_expiry_required'}});
  assert.equal(category.status,201);
  const categoryId=category.body.category.id;
  const categoryUpdate=await handler({method:'PATCH',path:`/api/v1/catalog/categories/${categoryId}`,
    headers:{...headers,'idempotency-key':'taxonomy-category-edit'},
    body:{name:'تصنيف معدل',trackingPolicy:'batch_expiry_required'}});
  assert.equal(categoryUpdate.status,200);
  const unit=await handler({method:'POST',path:'/api/v1/catalog/units',
    headers:{...headers,'idempotency-key':'taxonomy-unit-create'},
    body:{code:'TST-UNIT',name:'وحدة تجريبية',symbol:'tu',precisionPolicy:'integer'}});
  assert.equal(unit.status,201);
  const unitId=unit.body.unit.id;
  const unitUpdate=await handler({method:'PATCH',path:`/api/v1/catalog/units/${unitId}`,
    headers:{...headers,'idempotency-key':'taxonomy-unit-edit'},
    body:{name:'وحدة معدلة',symbol:'tux'}});
  assert.equal(unitUpdate.status,200);
  const categoryOff=await handler({method:'PATCH',path:`/api/v1/catalog/categories/${categoryId}/status`,
    headers:{...headers,'idempotency-key':'taxonomy-category-off'},body:{isActive:false}});
  assert.equal(categoryOff.status,200);
  const unitOff=await handler({method:'PATCH',path:`/api/v1/catalog/units/${unitId}/status`,
    headers:{...headers,'idempotency-key':'taxonomy-unit-off'},body:{isActive:false}});
  assert.equal(unitOff.status,200);
  const categories=await handler({method:'GET',path:'/api/v1/catalog/categories',headers:{cookie:headers.cookie}});
  const units=await handler({method:'GET',path:'/api/v1/catalog/units',headers:{cookie:headers.cookie}});
  assert.equal(categories.body.categories.some(x=>x.id===categoryId),false);
  assert.equal(units.body.units.some(x=>x.id===unitId),false);
});

test('barcode lookup is authenticated and returns the effective product-unit mapping', async t => {
  const { handler, headers } = setup(t);
  const created = await handler({
    method:'POST', path:'/api/v1/catalog/products',
    headers:{ ...headers, 'idempotency-key':'barcode-product-0001' },
    body:{ sku:'BAR-HTTP', name:'دواء باركود', baseUnitId:'unit-tablet' }
  });
  assert.equal(created.status,201);
  const product = created.body.product;
  const mapped = await handler({
    method:'POST', path:`/api/v1/catalog/products/${product.id}/barcodes`,
    headers:{ ...headers, 'idempotency-key':'barcode-map-000001' },
    body:{ productUnitId:product.baseProductUnitId, code:'1234567890123' }
  });
  assert.equal(mapped.status,201);
  const found = await handler({
    method:'GET', path:'/api/v1/catalog/barcodes/1234567890123',
    headers:{ cookie:headers.cookie }
  });
  assert.equal(found.status,200);
  assert.equal(found.body.barcode.product.sku,'BAR-HTTP');
  const anonymous = await handler({
    method:'GET', path:'/api/v1/catalog/barcodes/1234567890123', headers:{}
  });
  assert.equal(anonymous.status,401);
});


test('catalog HTTP API versions product-unit conversions without rewriting history',async t=>{
  const {handler,headers}=setup(t);
  const created=await handler({method:'POST',path:'/api/v1/catalog/products',
    headers:{...headers,'idempotency-key':'unit-version-product'},
    body:{sku:'UNIT-VERSION-001',name:'دواء بوحدة متعددة',baseUnitId:'unit-tablet'}});
  assert.equal(created.status,201);
  const product=created.body.product;
  const first=await handler({method:'POST',path:`/api/v1/catalog/products/${product.id}/units`,
    headers:{...headers,'idempotency-key':'unit-version-first'},
    body:{unitId:'unit-strip',numerator:'10',denominator:'1',canPurchase:true,canSell:true,effectiveAt:'2026-06-01T00:00:00.000Z'}});
  assert.equal(first.status,201);
  const second=await handler({method:'POST',path:`/api/v1/catalog/products/${product.id}/units`,
    headers:{...headers,'idempotency-key':'unit-version-second'},
    body:{unitId:'unit-strip',numerator:'12',denominator:'1',canPurchase:true,canSell:false,effectiveAt:'2026-07-01T00:00:00.000Z'}});
  assert.equal(second.status,201);
  const detail=await handler({method:'GET',path:`/api/v1/catalog/products/${product.id}`,headers:{cookie:headers.cookie}});
  const versions=detail.body.units.filter(x=>x.unitId==='unit-strip');
  assert.equal(versions.length,2);
  assert.equal(versions[0].toBaseNumerator,'12');
  assert.equal(versions[0].canSell,0);
  assert.equal(versions[1].toBaseNumerator,'10');
  assert.equal(versions[1].validTo,'2026-07-01T00:00:00.000Z');
  const invalidBase=await handler({method:'POST',path:`/api/v1/catalog/products/${product.id}/units`,
    headers:{...headers,'idempotency-key':'unit-version-invalid-base'},
    body:{unitId:'unit-tablet',numerator:'2',denominator:'1',effectiveAt:'2026-08-01T00:00:00.000Z'}});
  assert.equal(invalidBase.status,409);
});

test('catalog product detail returns effective barcodes and branch-over-global active prices',async t=>{
  const {handler,headers,branchId}=setup(t);
  const created=await handler({method:'POST',path:'/api/v1/catalog/products',
    headers:{...headers,'idempotency-key':'detail-product-001'},
    body:{sku:'DETAIL-001',name:'دواء التفاصيل',baseUnitId:'unit-tablet'}});
  assert.equal(created.status,201);
  const product=created.body.product;
  const barcode=await handler({method:'POST',path:`/api/v1/catalog/products/${product.id}/barcodes`,
    headers:{...headers,'idempotency-key':'detail-barcode-001'},
    body:{productUnitId:product.baseProductUnitId,code:'6281234567890',isPrimary:true}});
  assert.equal(barcode.status,201);
  const globalPrice=await handler({method:'POST',path:`/api/v1/catalog/products/${product.id}/prices`,
    headers:{...headers,'idempotency-key':'detail-price-global'},
    body:{productUnitId:product.baseProductUnitId,currencyCode:'YER',amountMinor:'12000',effectiveAt:'2026-06-01T00:00:00.000Z'}});
  assert.equal(globalPrice.status,201);
  const branchPrice=await handler({method:'POST',path:`/api/v1/branches/${branchId}/catalog/products/${product.id}/prices`,
    headers:{...headers,'idempotency-key':'detail-price-branch'},
    body:{productUnitId:product.baseProductUnitId,currencyCode:'YER',amountMinor:'13500',effectiveAt:'2026-06-01T00:00:00.000Z'}});
  assert.equal(branchPrice.status,201);
  const detail=await handler({method:'GET',path:`/api/v1/catalog/products/${product.id}`,
    headers:{cookie:headers.cookie}});
  assert.equal(detail.status,200);
  assert.equal(detail.body.branchId,branchId);
  assert.ok(detail.body.currencies.some(c=>c.code==='YER'));
  assert.equal(detail.body.product.sku,'DETAIL-001');
  assert.equal(detail.body.barcodes.length,1);
  assert.equal(detail.body.barcodes[0].code,'6281234567890');
  const price=detail.body.prices.find(p=>p.currencyCode==='YER');
  assert.equal(price.amountMinor,'13500');
  assert.equal(price.source,'branch');
  const anonymous=await handler({method:'GET',path:`/api/v1/catalog/products/${product.id}`,headers:{}});
  assert.equal(anonymous.status,401);
  const missing=await handler({method:'GET',path:'/api/v1/catalog/products/missing-product',headers:{cookie:headers.cookie}});
  assert.equal(missing.status,404);
});

test('cashier can read the catalog but cannot mutate product master data', async t => {
  const { db, branchId, handler } = setup(t);
  db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run('cashier-user','Cashier','+967700000099','2026-06-01T00:00:00.000Z','2026-06-01T00:00:00.000Z');
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run(branchId,'cashier-user','2026-06-01T00:00:00.000Z');
  db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)')
    .run('cashier-role','cashier-user','role-cashier',branchId,'2026-06-01T00:00:00.000Z');
  const session = createSession(db, { userId:'cashier-user', now:'2026-06-01T00:00:00.000Z' });
  const headers = {
    origin:'https://pharmacy.example.test',
    cookie:`__Host-pharmacy_session=${session.token}`,
    'x-csrf-token':session.csrfToken,
    'idempotency-key':'cashier-create-0001'
  };
  const read = await handler({ method:'GET', path:'/api/v1/catalog/products', headers:{cookie:headers.cookie} });
  assert.equal(read.status,200);
  const write = await handler({
    method:'POST', path:'/api/v1/catalog/products', headers,
    body:{sku:'CASHIER-1',name:'ممنوع',baseUnitId:'unit-tablet'}
  });
  assert.equal(write.status,403);
});

test('branch price mutation rejects a branch without active user membership', async t => {
  const { db, handler, headers } = setup(t);
  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run('other-branch','OTHER','Other',0,1,
      '2026-06-01T00:00:00.000Z','2026-06-01T00:00:00.000Z');
  const result = await handler({
    method:'POST',
    path:'/api/v1/branches/other-branch/catalog/products/unknown-product/prices',
    headers:{...headers,'idempotency-key':'cross-branch-price-01'},
    body:{productUnitId:'unknown-unit',currencyCode:'YER',amountMinor:'100',effectiveAt:'2026-06-01T00:00:00.000Z'}
  });
  assert.equal(result.status,403);
});

test('catalog API persists, exposes and audits prescription-required product policy',async t=>{
 const {handler,headers,db}=setup(t);
 const created=await handler({method:'POST',path:'/api/v1/catalog/products',
  headers:{...headers,'idempotency-key':'catalog-rx-create-01'},
  body:{sku:'RX-REQ-1',name:'دواء يتطلب وصفة',baseUnitId:'unit-tablet',requiresPrescription:true}});
 assert.equal(created.status,201);
 assert.equal(created.body.product.requiresPrescription,true);
 const id=created.body.product.id;
 const detail=await handler({method:'GET',path:'/api/v1/catalog/products/'+id,headers:{cookie:headers.cookie}});
 assert.equal(detail.body.product.requiresPrescription,true);
 const list=await handler({method:'GET',path:'/api/v1/catalog/products',headers:{cookie:headers.cookie}});
 assert.equal(list.body.products.find(p=>p.id===id).requiresPrescription,true);
 const updated=await handler({method:'PATCH',path:'/api/v1/catalog/products/'+id,
  headers:{...headers,'idempotency-key':'catalog-rx-update-01'},body:{requiresPrescription:false}});
 assert.equal(updated.status,200);assert.equal(updated.body.product.requiresPrescription,false);
 assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE entity_id=? AND action='catalog.product.updated'").get(id).n,1);
 const invalid=await handler({method:'PATCH',path:'/api/v1/catalog/products/'+id,
  headers:{...headers,'idempotency-key':'catalog-rx-update-02'},body:{requiresPrescription:'yes'}});
 assert.equal(invalid.status,400);
});
