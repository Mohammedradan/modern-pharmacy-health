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

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-storefront-'));
  const dbPath = join(dir, 'storefront.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const ownerSession = createSession(db, { userId: boot.userId, now });
  const ownerHeaders = {
    origin, cookie: '__Host-pharmacy_session=' + ownerSession.token,
    'x-csrf-token': ownerSession.csrfToken
  };
  const customer = createCustomer(db, {
    actorUserId: boot.userId, branchId: boot.branchId,
    displayName: 'Storefront Customer', phone: '777123456',
    idempotencyKey: 'storefront-customer-01', now
  });
  db.prepare(`INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at)
    VALUES(?,?,?,1,?,?)`).run('storefront-customer-user','Storefront Customer','+967777123456',now,now);
  linkCustomerAccount(db, {
    actorUserId: boot.userId, branchId: boot.branchId, customerId: customer.id,
    userId: 'storefront-customer-user', verificationNote: 'Identity verified in person at pharmacy.', now
  });
  const customerSession = createSession(db, { userId: 'storefront-customer-user', now });
  const customerHeaders = {
    origin, cookie: '__Host-pharmacy_session=' + customerSession.token,
    'x-csrf-token': customerSession.csrfToken
  };
  const handler = createStorefrontHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now)
  });
  return { db, ...boot, customer, handler, ownerHeaders, customerHeaders };
}

function addStock(db, actorUserId, branchId, product, prefix) {
  const location = createStockLocation(db, {
    actorUserId, branchId, code: prefix + '-MAIN', name: 'المخزن',
    locationType: 'saleable', idempotencyKey: prefix + '-location-01', now
  });
  const receipt = createGoodsReceipt(db, {
    actorUserId, branchId, receiptNumber: prefix + '-GR', sourceType: 'opening',
    receivedAt: now, idempotencyKey: prefix + '-receipt-01', now
  });
  addGoodsReceiptLine(db, {
    actorUserId, branchId, receiptId: receipt.id, productId: product.id,
    productUnitId: product.baseProductUnitId, quantityNumerator: 20,
    batchNumber: prefix + '-LOT', expiryDate: '2027-01-01',
    locationId: location.id, unitCostScaled: '1000000',
    idempotencyKey: prefix + '-line-01', now
  });
  postGoodsReceipt(db, {
    actorUserId, branchId, receiptId: receipt.id,
    idempotencyKey: prefix + '-post-01', now
  });
}

function addProduct(db, actorUserId, branchId, sku, name, price = 150) {
  const product = createCatalogProduct(db, {
    actorUserId, branchId, sku, name, baseUnitId: 'unit-tablet',
    trackingPolicy: 'batch_expiry_required', now
  });
  if (price !== null) {
    setBranchProductPrice(db, {
      actorUserId, branchId, productId: product.id,
      productUnitId: product.baseProductUnitId, currencyCode: 'YER',
      amountMinor: price, effectiveAt: now,
      idempotencyKey: 'storefront-price-' + sku, now
    });
  }
  return product;
}

test('branch storefront publication is explicit and customer catalog returns only visible priced products', async t => {
  const { db, userId, branchId, handler, ownerHeaders, customerHeaders } = setup(t);
  const availableProduct = addProduct(db, userId, branchId, 'SHOP-001', 'دواء متاح', 150);
  const unavailableProduct = addProduct(db, userId, branchId, 'SHOP-002', 'دواء غير متاح', 250);
  const hiddenProduct = addProduct(db, userId, branchId, 'SHOP-003', 'دواء مخفي', 300);
  addStock(db, userId, branchId, availableProduct, 'SHOP-STOCK');

  const enabled = await handler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: ownerHeaders,
    body: { isEnabled: true, defaultCurrencyCode: 'YER', allowPickup: true, allowDelivery: true }
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.settings.isEnabled, true);

  for (const product of [availableProduct, unavailableProduct]) {
    const published = await handler({
      method: 'PATCH',
      path: `/api/v1/branches/${branchId}/storefront/products/${product.id}`,
      headers: ownerHeaders, body: { isVisible: true }
    });
    assert.equal(published.status, 200);
  }

  const branches = await handler({
    method: 'GET', path: '/api/v1/storefront/branches', headers: {}
  });
  assert.equal(branches.status, 200);
  assert.equal(branches.body.branches.length, 1);
  assert.equal(branches.body.branches[0].currencyCode, 'YER');
  assert.equal(branches.body.branches[0].minorUnitScale, 2);

  const catalog = await handler({
    method: 'GET', path: `/api/v1/storefront/branches/${branchId}/products`,
    headers: {}
  });
  assert.equal(catalog.status, 200);
  const serializedCatalog = JSON.stringify(catalog.body);
  for (const forbidden of ['availableBase','unitCost','supplier','stockQuantity','customerPhone']) {
    assert.equal(serializedCatalog.includes(forbidden), false, `public catalog leaked ${forbidden}`);
  }
  assert.deepEqual(catalog.body.products.map(p => p.id), [availableProduct.id, unavailableProduct.id]);
  assert.equal(catalog.body.products[0].units[0].isAvailable, true);
  assert.equal(catalog.body.products[1].units[0].isAvailable, false);
  assert.equal('availableBase' in catalog.body.products[0].units[0], false);
  assert.equal(catalog.body.branch.allowDelivery, true);

  const read=query=>handler({method:'GET',path:`/api/v1/storefront/branches/${branchId}/products`,query:{workspace:'1',limit:'1',...query}});
  const first=(await read({})).body;
  assert.ok(first.nextCursor);
  assert.equal(first.products.length,1);
  const second=(await read({afterSku:first.nextCursor})).body;
  assert.equal(second.nextCursor,null);
  assert.equal(second.products[0].id,unavailableProduct.id);
  assert.deepEqual((await read({categoryId:'other'})).body.products,[]);
  assert.equal('categories' in catalog.body,false);
  const hidden = await handler({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/storefront/products/${hiddenProduct.id}`,
    headers: ownerHeaders, body: { isVisible: false }
  });
  assert.equal(hidden.status, 200);
  const hiddenQuote = await handler({
    method: 'POST', path: '/api/v1/storefront/quote',
    headers: customerHeaders,
    body: { branchId, lines: [{ productId: hiddenProduct.id, productUnitId: hiddenProduct.baseProductUnitId, quantityNumerator: 1 }] }
  });
  assert.equal(hiddenQuote.status, 404);
});

test('server quote resolves authoritative prices and availability without reserving stock', async t => {
  const { db, userId, branchId, handler, ownerHeaders, customerHeaders } = setup(t);
  const availableProduct = addProduct(db, userId, branchId, 'QUOTE-001', 'دواء متوفر', 125);
  const unavailableProduct = addProduct(db, userId, branchId, 'QUOTE-002', 'دواء نفد', 300);
  addStock(db, userId, branchId, availableProduct, 'QUOTE-STOCK');
  await handler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: ownerHeaders, body: { isEnabled: true }
  });
  for (const product of [availableProduct, unavailableProduct]) {
    await handler({
      method: 'PATCH',
      path: `/api/v1/branches/${branchId}/storefront/products/${product.id}`,
      headers: ownerHeaders, body: { isVisible: true }
    });
  }

  const noCsrf = await handler({
    method: 'POST', path: '/api/v1/storefront/quote',
    headers: { origin, cookie: customerHeaders.cookie },
    body: { branchId, lines: [] }
  });
  assert.equal(noCsrf.status, 403);

  const before = db.prepare("SELECT count(*) AS n FROM stock_reservations WHERE status='active'").get().n;
  const quote = await handler({
    method: 'POST', path: '/api/v1/storefront/quote',
    headers: customerHeaders,
    body: {
      branchId,
      lines: [
        { productId: availableProduct.id, productUnitId: availableProduct.baseProductUnitId, quantityNumerator: 2 },
        { productId: unavailableProduct.id, productUnitId: unavailableProduct.baseProductUnitId, quantityNumerator: 1 }
      ]
    }
  });
  assert.equal(quote.status, 200);
  assert.equal(quote.body.quote.currencyCode, 'YER');
  assert.equal(quote.body.quote.minorUnitScale, 2);
  assert.equal(quote.body.quote.lines[0].unitPriceMinor, '125');
  assert.equal(quote.body.quote.lines[0].lineTotalMinor, '250');
  assert.equal(quote.body.quote.lines[0].available, true);
  assert.equal(quote.body.quote.lines[1].available, false);
  assert.equal(quote.body.quote.allAvailable, false);
  assert.equal(quote.body.quote.totalMinor, '550');
  assert.equal(db.prepare("SELECT count(*) AS n FROM stock_reservations WHERE status='active'").get().n, before);
});

test('storefront publication requires an effective price and customer cannot manage storefront settings', async t => {
  const { db, userId, branchId, handler, ownerHeaders, customerHeaders } = setup(t);
  const noPrice = addProduct(db, userId, branchId, 'SHOP-NOPRICE', 'منتج بلا سعر', null);
  const enabled = await handler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: ownerHeaders, body: { isEnabled: true }
  });
  assert.equal(enabled.status, 200);
  const publish = await handler({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/storefront/products/${noPrice.id}`,
    headers: ownerHeaders, body: { isVisible: true }
  });
  assert.equal(publish.status, 409);
  assert.equal(publish.body.error, 'STOREFRONT_PRICE_REQUIRED');

  const denied = await handler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: customerHeaders, body: { isEnabled: false }
  });
  assert.equal(denied.status, 403);
});


test('customer checkout derives owner, currency and prices from session and remains non-posting', async t => {
  const { db, userId, branchId, customer, handler, ownerHeaders, customerHeaders } = setup(t);
  const product = addProduct(db, userId, branchId, 'CHECKOUT-001', 'دواء الطلب', 175);
  addStock(db, userId, branchId, product, 'CHECKOUT-STOCK');
  await handler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: ownerHeaders, body: { isEnabled: true, defaultCurrencyCode: 'YER', allowPickup: true, allowDelivery: true }
  });
  await handler({
    method: 'PATCH',
    path: `/api/v1/branches/${branchId}/storefront/products/${product.id}`,
    headers: ownerHeaders, body: { isVisible: true }
  });

  const request = {
    method: 'POST', path: '/api/v1/storefront/orders',
    headers: { ...customerHeaders, 'idempotency-key': 'customer-checkout-0001' },
    body: {
      branchId, customerId: 'forged-customer-id', currencyCode: 'USD',
      contactName: 'Forged Name', contactPhone: '+12025550123', totalMinor: '1',
      deliveryMethod: 'pickup',
      lines: [{ productId: product.id, productUnitId: product.baseProductUnitId, quantityNumerator: 2 }]
    }
  };
  const submitted = await handler(request);
  assert.equal(submitted.status, 201);
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(submitted.body.order.id);
  assert.equal(order.customer_id, customer.id);
  assert.equal(order.channel, 'storefront');
  assert.equal(order.currency_code, 'YER');
  assert.equal(order.contact_name, 'Storefront Customer');
  assert.equal(order.contact_phone, '777123456');
  assert.equal(order.status, 'under_review');
  assert.equal(order.approval_required, 1);
  assert.equal(db.prepare('SELECT CAST(quoted_unit_price_minor AS TEXT) AS amount FROM order_lines WHERE order_id=?')
    .get(order.id).amount, '175');
  assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations WHERE status=\'active\'').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sales').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM invoices').get().n, 0);

  const replay = await handler(request);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.order.id, submitted.body.order.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders WHERE id=?').get(order.id).n, 1);
});

test('customer checkout rejects hidden or unavailable stock and disabled fulfillment without creating an order', async t => {
  const { db, userId, branchId, handler, ownerHeaders, customerHeaders } = setup(t);
  const availableProduct = addProduct(db, userId, branchId, 'CHECKOUT-002', 'دواء متاح', 100);
  const unavailableProduct = addProduct(db, userId, branchId, 'CHECKOUT-003', 'دواء بلا مخزون', 200);
  addStock(db, userId, branchId, availableProduct, 'CHECKOUT-AVAILABLE');
  await handler({
    method: 'PATCH', path: `/api/v1/branches/${branchId}/storefront`,
    headers: ownerHeaders, body: { isEnabled: true, allowPickup: true, allowDelivery: false }
  });
  for (const product of [availableProduct, unavailableProduct]) {
    await handler({
      method: 'PATCH',
      path: `/api/v1/branches/${branchId}/storefront/products/${product.id}`,
      headers: ownerHeaders, body: { isVisible: true }
    });
  }

  const delivery = await handler({
    method: 'POST', path: '/api/v1/storefront/orders',
    headers: { ...customerHeaders, 'idempotency-key': 'customer-checkout-delivery-01' },
    body: {
      branchId, deliveryMethod: 'delivery', deliveryAddress: 'صنعاء',
      lines: [{ productId: availableProduct.id, productUnitId: availableProduct.baseProductUnitId, quantityNumerator: 1 }]
    }
  });
  assert.equal(delivery.status, 409);

  const outOfStock = await handler({
    method: 'POST', path: '/api/v1/storefront/orders',
    headers: { ...customerHeaders, 'idempotency-key': 'customer-checkout-stock-01' },
    body: {
      branchId, deliveryMethod: 'pickup',
      lines: [{ productId: unavailableProduct.id, productUnitId: unavailableProduct.baseProductUnitId, quantityNumerator: 1 }]
    }
  });
  assert.equal(outOfStock.status, 409);

  const aggregateOverstock = await handler({
    method: 'POST', path: '/api/v1/storefront/orders',
    headers: { ...customerHeaders, 'idempotency-key': 'customer-checkout-aggregate-01' },
    body: {
      branchId, deliveryMethod: 'pickup',
      lines: [
        { productId: availableProduct.id, productUnitId: availableProduct.baseProductUnitId, quantityNumerator: 12 },
        { productId: availableProduct.id, productUnitId: availableProduct.baseProductUnitId, quantityNumerator: 12 }
      ]
    }
  });
  assert.equal(aggregateOverstock.status, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
});


test('storefront branding settings are staff-only and expose safe public details',async t=>{
 const {branchId,handler,ownerHeaders,customerHeaders}=setup(t);
 const denied=await handler({method:'PATCH',path:`/api/v1/branches/${branchId}/storefront`,headers:customerHeaders,body:{isEnabled:true,pharmacyDisplayName:'غير مصرح'}});assert.equal(denied.status,403);
 const saved=await handler({method:'PATCH',path:`/api/v1/branches/${branchId}/storefront`,headers:ownerHeaders,body:{isEnabled:true,allowPickup:true,allowDelivery:true,pharmacyDisplayName:'صيدلية الاختبار',pharmacyPhone:'777123456',whatsappPhone:'967777123456',whatsappUrl:'https://wa.me/967777123456',showDemoBanner:false}});assert.equal(saved.status,200);assert.equal(saved.body.settings.whatsappUrl,'https://wa.me/967777123456');
 const publicBranches=await handler({method:'GET',path:'/api/v1/storefront/branches'});assert.equal(publicBranches.status,200);assert.equal(publicBranches.body.branches[0].pharmacyDisplayName,'صيدلية الاختبار');assert.equal(publicBranches.body.branches[0].showDemoBanner,false);
 const raw=JSON.stringify(publicBranches.body);for(const forbidden of ['passwordHash','sessionToken','availableBase','unitCost','supplier'])assert.equal(raw.includes(forbidden),false);
 const invalid=await handler({method:'PATCH',path:`/api/v1/branches/${branchId}/storefront`,headers:ownerHeaders,body:{isEnabled:true,whatsappUrl:'javascript:alert(1)'}});assert.equal(invalid.status,400);
});

test('reviewed checkout rolls back stale prices, fees, ownership and prescription flags; replay stays non-posting',async t=>{
  const {db,userId,branchId,customer,handler,ownerHeaders,customerHeaders}=setup(t);
  const product=addProduct(db,userId,branchId,'REVIEW-1','صنف للمراجعة',175);
  const productId=product.id,productUnitId=product.baseProductUnitId;
  addStock(db,userId,branchId,product,'REVIEW-STOCK');
  const path=`/api/v1/branches/${branchId}/storefront`;
  await handler({method:'PATCH',path,headers:ownerHeaders,body:{isEnabled:true,defaultCurrencyCode:'YER',allowDelivery:true}});
  await handler({method:'PATCH',path:path+'/products/'+productId,headers:ownerHeaders,body:{isVisible:true}});
  const lines=[{productId,productUnitId,quantityNumerator:'2'}];
  const result=await handler({method:'POST',path:'/api/v1/storefront/quote',headers:customerHeaders,query:{workspace:'1'},body:{branchId,lines}});
  assert.equal(result.body.viewerId,'storefront-customer-user');
  const [quoted]=result.body.quote.lines;
  assert.ok(quoted.unitName);
  assert.equal(quoted.requiresPrescription,false);
  const line={productId,productUnitId,baseQuantity:'2',quotedUnitPriceMinor:quoted.unitPriceMinor,requiresPrescription:false};
  const review={customerId:customer.id,currencyCode:'YER',minorUnitScale:2,taxMinor:'0',deliveryFeeMinor:'0',lines:[line]};
  const later='2026-06-01T00:01:00.000Z';
  const checkout=createStorefrontHttpHandlers(db,{allowedOrigins:[origin],clock:()=>new Date(later)});
  const submit=(expectedReview,key='checkout-reviewed')=>checkout({method:'POST',path:'/api/v1/storefront/orders',
    headers:{...customerHeaders,'idempotency-key':key},body:{branchId,lines,deliveryMethod:'delivery',deliveryAddress:'عنوان اختبار',expectedReview}});
  for(const patch of [{customerId:'other'},{deliveryFeeMinor:'1'},{taxMinor:'1'},{minorUnitScale:3},{lines:[{...line,requiresPrescription:true}]}]) {
    assert.equal((await submit({...review,...patch})).status,409);
  }
  setBranchProductPrice(db,{actorUserId:userId,branchId,productId,productUnitId,currencyCode:'YER',amountMinor:'199',effectiveAt:later,idempotencyKey:'updated-checkout-price',now:later});
  assert.equal((await submit(review)).status,409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM order_lines').get().n,0);
  const current={...review,lines:[{...line,quotedUnitPriceMinor:'199'}]};
  const order=await submit(current);
  assert.equal(order.status,201);
  assert.equal((await submit(current)).body.order.id,order.body.order.id);
  assert.equal((await submit(review)).body.error,'IDEMPOTENCY_CONFLICT');
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='order.submitted'").get().n,1);
  for(const table of ['sales','invoices','stock_reservations'])assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,0);
});
