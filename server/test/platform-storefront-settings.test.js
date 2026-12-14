import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCustomer } from '../src/platform/orders/service.js';
import { linkCustomerAccount } from '../src/platform/customers/accounts.js';
import { createCatalogProduct, setBranchProductPrice } from '../src/platform/catalog/service.js';
import { createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt } from '../src/platform/inventory/service.js';
import { createStorefrontHttpHandlers } from '../src/platform/storefront/http-storefront.js';
import { createAdminHttpHandlers } from '../src/platform/admin/http-admin.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-store-settings-'));
  const dbPath = join(dir, 'store-settings.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());

  const customer = createCustomer(db, {
    actorUserId: boot.userId, branchId: boot.branchId,
    displayName: 'Store Customer', phone: '777123001',
    idempotencyKey: 'store-settings-customer', now
  });
  db.prepare(`INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at)
    VALUES(?,?,?,1,?,?)`).run('store-settings-user', 'Store Customer', '+967777123001', now, now);
  linkCustomerAccount(db, {
    actorUserId: boot.userId, branchId: boot.branchId, customerId: customer.id,
    userId: 'store-settings-user', verificationNote: 'Verified at counter.', now
  });
  const customerSession = createSession(db, { userId: 'store-settings-user', now });
  const ownerSession = createSession(db, { userId: boot.userId, now });
  const headersFor = session => ({
    origin, cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken
  });

  const storefrontHandler = createStorefrontHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  const adminHandler = createAdminHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return {
    db, ...boot, storefrontHandler, adminHandler,
    customerHeaders: headersFor(customerSession),
    ownerHeaders: headersFor(ownerSession)
  };
}

test('quote exposes delivery fee, tax, minimum order and intake flags from settings', async t => {
  const { db, storefrontHandler, adminHandler, ownerHeaders, customerHeaders, branchId, userId } = setup(t);
  // Publish the storefront and one product (session handled through the admin API).
  const ownerSession = createSession(db, { userId, now });
  const owner = {
    origin, cookie: `__Host-pharmacy_session=${ownerSession.token}`,
    'x-csrf-token': ownerSession.csrfToken
  };
  await adminHandler({
    method: 'PATCH', path: '/api/v1/settings', headers: owner,
    body: { deliveryFeeMinor: 700, taxRateBp: 150, minimumOrderMinor: 0, ordersEnabled: true }
  });
  const published = await storefrontHandler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: owner,
    body: { isEnabled: true, defaultCurrencyCode: 'YER', allowPickup: true, allowDelivery: true }
  });
  assert.equal(published.status, 200);

  const product = createCatalogProduct(db, {
    actorUserId: userId, branchId, sku: 'SET-001', name: 'صنف الإعدادات',
    baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required', now
  });
  setBranchProductPrice(db, {
    actorUserId: userId, branchId, productId: product.id,
    productUnitId: product.baseProductUnitId, currencyCode: 'YER',
    amountMinor: 550, effectiveAt: now, idempotencyKey: 'price-set-001', now
  });
  await storefrontHandler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront/products/${product.id}`,
    headers: owner, body: { isVisible: true }
  });

  const quote = await storefrontHandler({
    method: 'POST', path: '/api/v1/storefront/quote',
    headers: customerHeaders,
    body: {
      branchId,
      lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 1 }]
    }
  });
  assert.equal(quote.status, 200);
  assert.equal(Number(quote.body.quote.deliveryFeeMinor), 700);
  assert.equal(Number(quote.body.quote.taxRateBp), 150);
  assert.equal(quote.body.quote.ordersEnabled, true);
  assert.equal(quote.body.quote.maintenanceMode, false);
  // Base totals stay price × quantity; fee/tax are separate fields.
  assert.equal(quote.body.quote.totalMinor, '550');
  assert.ok(Number(quote.body.quote.taxMinor) >= 0);
});

test('turning off intake rejects new storefront orders with a clear Arabic message', async t => {
  const { db, storefrontHandler, adminHandler, ownerHeaders, customerHeaders, branchId, userId } = setup(t);
  const ownerSession = createSession(db, { userId, now });
  const owner = {
    origin, cookie: `__Host-pharmacy_session=${ownerSession.token}`,
    'x-csrf-token': ownerSession.csrfToken
  };
  await storefrontHandler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: owner,
    body: { isEnabled: true, defaultCurrencyCode: 'YER', allowPickup: true, allowDelivery: true }
  });
  const product = createCatalogProduct(db, {
    actorUserId: userId, branchId, sku: 'SET-002', name: 'صنف مغلق',
    baseUnitId: 'unit-tablet', trackingPolicy: 'batch_expiry_required', now
  });
  setBranchProductPrice(db, {
    actorUserId: userId, branchId, productId: product.id,
    productUnitId: product.baseProductUnitId, currencyCode: 'YER',
    amountMinor: 300, effectiveAt: now, idempotencyKey: 'price-set-002', now
  });
  await storefrontHandler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront/products/${product.id}`,
    headers: owner, body: { isVisible: true }
  });

  await adminHandler({
    method: 'PATCH', path: '/api/v1/settings', headers: owner,
    body: { ordersEnabled: false, maintenanceMode: false, minimumOrderMinor: 0 }
  });

  const rejected = await storefrontHandler({
    method: 'POST', path: '/api/v1/storefront/orders',
    headers: { ...customerHeaders, 'idempotency-key': 'store-settings-order-01' },
    body: {
      branchId, deliveryMethod: 'pickup',
      lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 1 }]
    }
  });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error, 'ORDER_CONFLICT');
  assert.match(rejected.body.message, /توقف مؤقتاً|متوقف/);

  // Maintenance mode is enforced the same way.
  await adminHandler({
    method: 'PATCH', path: '/api/v1/settings', headers: owner,
    body: { ordersEnabled: true, maintenanceMode: true }
  });
  const maintenance = await storefrontHandler({
    method: 'POST', path: '/api/v1/storefront/orders',
    headers: { ...customerHeaders, 'idempotency-key': 'store-settings-order-01' },
    body: {
      branchId, deliveryMethod: 'pickup',
      lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 1 }]
    }
  });
  assert.equal(maintenance.status, 409);
  assert.match(maintenance.body.message, /صيانة/);
});
