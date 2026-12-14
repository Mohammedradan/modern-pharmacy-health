import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCatalogHttpHandlers } from '../src/platform/catalog/http-catalog.js';
import { createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt } from '../src/platform/inventory/service.js';
import { createFinanceHttpHandlers } from '../src/platform/finance/http-finance.js';
import { createEntityHttpHandlers } from '../src/platform/entities/http-entities.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-edit-'));
  const dbPath = join(dir, 'edit.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000001' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId: boot.userId, now });
  const baseHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + session.token,
    'x-csrf-token': session.csrfToken,
    'idempotency-key': 'edit-flow-key-0001'
  };
  const catalogHandler = createCatalogHttpHandlers(db, {
    allowedOrigins: [origin], secureCookies: true, clock: () => new Date(now)
  });
  const financeHandler = createFinanceHttpHandlers(db, {
    allowedOrigins: [origin], secureCookies: true, clock: () => new Date(now)
  });
  const entityHandler = createEntityHttpHandlers(db, {
    allowedOrigins: [origin], throttleSecret: 's'.repeat(40), secureCookies: true,
    clock: () => new Date(now), requestId: () => 'test-request-id'
  });
  return { db, boot, baseHeaders, catalogHandler, financeHandler, entityHandler, session };
}

test('product SKU/tracking changes are locked once the product has inventory history', async t => {
  const { db, boot, baseHeaders, catalogHandler } = setup(t);
  const created = await catalogHandler({
    method: 'POST', path: '/api/v1/catalog/products', headers: baseHeaders,
    body: { sku: 'EDIT-1', name: 'صنف تعديل', baseUnitId: 'unit-tablet' }
  });
  assert.equal(created.status, 201);
  const productId = created.body.product.id;

  // Without history the SKU may change.
  const renamed = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/products/${productId}`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-sku-0002' },
    body: { sku: 'EDIT-1B' }
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.product.sku, 'EDIT-1B');

  // Give the product real inventory history.
  const location = createStockLocation(db, { actorUserId: boot.userId, branchId: boot.branchId, code: 'EDIT-MAIN', name: 'مخزن تعديل', locationType: 'saleable', idempotencyKey: 'edit-location-001', now });
  const receipt = createGoodsReceipt(db, { actorUserId: boot.userId, branchId: boot.branchId, receiptNumber: 'EDIT-GR-001', sourceType: 'supplier', receivedAt: now, idempotencyKey: 'edit-receipt-001', now });
  addGoodsReceiptLine(db, { actorUserId: boot.userId, branchId: boot.branchId, receiptId: receipt.id, productId, productUnitId: created.body.product.baseProductUnitId, quantityNumerator: 10, batchNumber: 'EDIT-LOT-1', expiryDate: '2027-01-01', locationId: location.id, unitCostScaled: '1000000', idempotencyKey: 'edit-line-001', now });
  postGoodsReceipt(db, { actorUserId: boot.userId, branchId: boot.branchId, receiptId: receipt.id, idempotencyKey: 'edit-post-001', now });

  const skuLocked = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/products/${productId}`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-sku-0003' },
    body: { sku: 'EDIT-1C' }
  });
  assert.equal(skuLocked.status, 409);
  assert.match(String(skuLocked.body.message), /حركات مخزنية/);

  const trackingLocked = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/products/${productId}`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-track-0004' },
    body: { trackingPolicy: 'not_tracked' }
  });
  assert.equal(trackingLocked.status, 409);

  const unitLocked = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/products/${productId}`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-unit-0004' },
    body: { baseUnitId: 'unit-tablet' }
  });
  assert.equal(unitLocked.status, 200); // unchanged unit must still be accepted
  const differentUnit = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/products/${productId}`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-unit-0005' },
    body: { baseUnitId: 'unit-box' }
  });
  assert.equal(differentUnit.status, 409);
  assert.match(String(differentUnit.body.message), /الوحدة الأساسية/);

  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs WHERE entity_id=? AND action=?').get(productId, 'catalog.product.updated').n, 1);
});

test('categories and units can be reactivated after deactivation', async t => {
  const { db, baseHeaders, catalogHandler } = setup(t);
  const category = await catalogHandler({
    method: 'POST', path: '/api/v1/catalog/categories', headers: baseHeaders,
    body: { code: 'EDIT-CAT', name: 'تصنيف تعديل', trackingPolicy: 'not_tracked' }
  });
  assert.equal(category.status, 201);
  const categoryId = category.body.category.id;
  const unit = await catalogHandler({
    method: 'POST', path: '/api/v1/catalog/units', headers: baseHeaders,
    body: { code: 'EDIT-UNIT', name: 'وحدة تعديل', symbol: 'U', precisionPolicy: 'integer' }
  });
  assert.equal(unit.status, 201);
  const unitId = unit.body.unit.id;

  const deactivate = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/categories/${categoryId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-cat-0006' },
    body: { isActive: false }
  });
  assert.equal(deactivate.status, 200);
  assert.equal(deactivate.body.result.isActive, false);
  assert.equal(deactivate.body.result.changed, true);

  const unitDeactivate = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/units/${unitId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-unit-0006' },
    body: { isActive: false }
  });
  assert.equal(unitDeactivate.status, 200);

  const reactivateCategory = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/categories/${categoryId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-cat-0007' },
    body: { isActive: true }
  });
  assert.equal(reactivateCategory.status, 200);
  assert.equal(reactivateCategory.body.result.isActive, true);
  assert.equal(reactivateCategory.body.result.changed, true);

  const reactivateUnit = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/units/${unitId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-unit-0007' },
    body: { isActive: true }
  });
  assert.equal(reactivateUnit.status, 200);
  assert.equal(reactivateUnit.body.result.isActive, true);

  const noop = await catalogHandler({
    method: 'PATCH', path: `/api/v1/catalog/categories/${categoryId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-cat-0008' },
    body: { isActive: true }
  });
  assert.equal(noop.status, 200);
  assert.equal(noop.body.result.changed, false);

  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE entity_id=? AND action='catalog.category.reactivated'").get(categoryId).n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE entity_id=? AND action='catalog.unit.reactivated'").get(unitId).n, 1);
});

test('supplier update, deactivate and reactivate are audited and permission-gated', async t => {
  const { db, boot, baseHeaders, financeHandler, entityHandler } = setup(t);
  const created = await financeHandler({
    method: 'POST', path: '/api/v1/suppliers', headers: baseHeaders,
    body: { code: 'EDIT-SUP', name: 'مورد تعديل', phone: '+967700000002' }
  });
  assert.equal(created.status, 201);
  const supplierId = created.body.supplier.id;

  const updated = await financeHandler({
    method: 'PATCH', path: `/api/v1/suppliers/${supplierId}`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-sup-0001' },
    body: { name: 'مورد تعديل محدث', email: 'edit@example.test' }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.supplier.name, 'مورد تعديل محدث');
  assert.equal(updated.body.supplier.email, 'edit@example.test');
  assert.equal(updated.body.supplier.phone, '+967700000002');

  const deactivated = await financeHandler({
    method: 'PATCH', path: `/api/v1/suppliers/${supplierId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-sup-0002' },
    body: { isActive: false }
  });
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.body.result.isActive, false);
  const directory=await financeHandler({method:'GET',path:'/api/v1/suppliers',headers:baseHeaders,query:{directory:'1'}});
  assert.equal(directory.body.branchId,boot.branchId);
  assert.equal(directory.body.canManage,true);
  assert.equal(directory.body.canReadInvoices,true);
  assert.equal(directory.body.suppliers.find(s=>s.id===supplierId).isActive,false);
  for (const suffix of ['',`/${supplierId}`,`/${supplierId}/status`]) {
    const stale=await financeHandler({method:suffix?'PATCH':'POST',path:'/api/v1/suppliers'+suffix,
      headers:baseHeaders,body:{expectedBranchId:'changed'}});
    assert.equal(stale.status,409);
    assert.equal(stale.body.error,'BRANCH_CHANGED');
  }

  const reactivated = await financeHandler({
    method: 'PATCH', path: `/api/v1/suppliers/${supplierId}/status`,
    headers: { ...baseHeaders, 'idempotency-key': 'edit-flow-sup-0003' },
    body: { isActive: true }
  });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.body.result.isActive, true);

  // A non-managing entity user must not update the supplier.
  const registered = await entityHandler({
    method: 'POST', path: '/api/v1/auth/register-entity',
    headers: { origin },
    body: { categoryCode: 'company', ownerName: 'Company Owner', phone: '+967778840000', password: 'secure-password-123', fields: { businessName: 'Company B', licenseNumber: 'C-B-001' } }
  });
  assert.ok(registered.status === 201 || registered.status === 202);
  const user = db.prepare('SELECT id FROM users WHERE phone = ?').get('+967778840000');
  // Approve the pending company so the session is valid (agents with approvals wait in the queue).
  const pendingList = await entityHandler({
    method: 'GET', path: '/api/v1/admin/entities', headers: baseHeaders, query: { status: 'pending' }
  });
  const profile = pendingList.body.profiles.find(p => p.phone === '+967778840000');
  assert.ok(profile);
  const approved = await entityHandler({
    method: 'PATCH', path: `/api/v1/admin/entities/${profile.profileId}`, headers: baseHeaders,
    body: { decision: 'approve', note: 'تم التحقق من بيانات المورد.' }
  });
  assert.equal(approved.status, 200);
  const session = createSession(db, { userId: user.id, now });
  const entityHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + session.token,
    'x-csrf-token': session.csrfToken,
    'idempotency-key': 'edit-flow-sup-0004'
  };
  const forbidden = await financeHandler({
    method: 'PATCH', path: `/api/v1/suppliers/${supplierId}`, headers: entityHeaders,
    body: { name: 'تغيير غير مصرح' }
  });
  assert.equal(forbidden.status, 403);

  const logs = db.prepare('SELECT action FROM audit_logs WHERE entity_id=? AND action LIKE ?').all(supplierId, 'purchasing.supplier.%').map(r => r.action);
  assert.ok(logs.includes('purchasing.supplier.updated'));
  assert.ok(logs.includes('purchasing.supplier.deactivated'));
  assert.ok(logs.includes('purchasing.supplier.reactivated'));
});

test('administrator can edit pending offers (with audit), but never published ones', async t => {
  const { db, boot, baseHeaders, entityHandler } = setup(t);

  const createdCategory = await entityHandler({
    method: 'POST', path: '/api/v1/admin/categories', headers: baseHeaders,
    body: { code: 'review-clinic', nameAr: 'عيادة مراجعة', description: 'عيادة مراجعة', icon: 'building', allowSelfRegistration: true, requiresAdminApproval: false, enabledModules: ['profile', 'offers'], defaultLandingRoute: '/entity-portal.html' }
  });
  assert.equal(createdCategory.status, 201);

  const registered = await entityHandler({
    method: 'POST', path: '/api/v1/auth/register-entity',
    headers: { origin },
    body: { categoryCode: 'review-clinic', ownerName: 'Clinic Owner', phone: '+967778850000', password: 'secure-password-123', fields: { businessName: 'Review Clinic' } }
  });
  assert.equal(registered.status, 201);
  const cookieOf = value => String(value ?? '').split(';')[0].trim().split('=')[1] ?? '';
  const entityToken = cookieOf(registered.headers?.['set-cookie']);
  const entityHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + entityToken,
    'x-csrf-token': registered.body.csrfToken
  };

  const created = await entityHandler({
    method: 'POST', path: '/api/v1/entity/offers', headers: entityHeaders,
    body: { title: 'عرض بانتظار المراجعة', kind: 'offer', priceMinor: 150000, startsAt: now }
  });
  assert.equal(created.status, 201);
  const offerId = created.body.offer.offerId;

  // Admin edit of a pending offer.
  const edited = await entityHandler({
    method: 'PATCH', path: `/api/v1/admin/offers/${offerId}`, headers: baseHeaders,
    body: { action: 'edit', title: 'عرض تم تعديله', discountPercent: 20, priceMinor: null }
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.offer.title, 'عرض تم تعديله');
  assert.equal(edited.body.offer.discountPercent, 20);
  assert.equal(edited.body.offer.priceMinor, null);

  // Publish with a note, then editing the published offer must fail.
  const published = await entityHandler({
    method: 'PATCH', path: `/api/v1/admin/offers/${offerId}`, headers: baseHeaders,
    body: { action: 'approve', note: 'تم التحقق من العرض والموافقة عليه.' }
  });
  assert.equal(published.status, 200);

  const publishedEdit = await entityHandler({
    method: 'PATCH', path: `/api/v1/admin/offers/${offerId}`, headers: baseHeaders,
    body: { action: 'edit', title: 'محاولة تعديل منشور' }
  });
  assert.equal(publishedEdit.status, 409);

  // A non-reviewer entity user cannot edit offers via the admin surface.
  const entityUser = db.prepare('SELECT id FROM users WHERE phone = ?').get('+967778850000');
  const entitySession = createSession(db, { userId: entityUser.id, now });
  const forbidden = await entityHandler({
    method: 'PATCH', path: `/api/v1/admin/offers/${offerId}`,
    headers: {
      origin,
      cookie: '__Host-pharmacy_session=' + entitySession.token,
      'x-csrf-token': entitySession.csrfToken,
      'idempotency-key': 'edit-flow-offer-0001'
    },
    body: { action: 'edit', title: 'محاولة خارجية' }
  });
  assert.equal(forbidden.status, 403);

  const audit = db.prepare('SELECT count(*) AS n FROM audit_logs WHERE entity_id=? AND action=?').get(offerId, 'entity.offer.updated');
  assert.equal(audit.n, 1);
});
