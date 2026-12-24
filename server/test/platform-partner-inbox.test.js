import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createPartnerHttpHandlers } from '../src/platform/partner/http-partner.js';
import { createCatalogProduct, setWholesaleProductPrice, setGlobalProductPrice } from '../src/platform/catalog/service.js';
import { acceptOrder, canDecideOrder } from '../src/platform/orders/service.js';
import { orderQueue } from '../src/platform/orders/workspace.js';
import { createStockLocation, createGoodsReceipt, addGoodsReceiptLine, postGoodsReceipt } from '../src/platform/inventory/service.js';

const ORIGIN = 'https://pharmacy.example.test';
const NOW = '2026-12-23T10:00:00.000Z';
let seq = 0;
function key() { return 'partner-test-key-' + (++seq) + '-' + randomUUID().slice(0, 8); }

function setup(dir) {
  const dbPath = dir + '/partner.sqlite';
  migrateDatabase({ dbPath });
  const platform = bootstrapPlatform({ dbPath, ownerName: 'مالك', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  const branchId = platform.branchId;
  const ownerId = platform.userId;
  const baseUnitId = 'unit-tablet';
  const currency = db.prepare("SELECT code FROM currencies WHERE is_base=1 AND is_active=1").get().code;
  // Grant the owner every catalog permission for test setup without extra bootstrap machinery.
  const roleId = platform.roleId;
  function product(sku, name, wholesaleMinor = null, retailMinor = null) {
    const created = createCatalogProduct(db, { actorUserId: ownerId, branchId, sku, name,
      baseUnitId, trackingPolicy: 'not_tracked', now: NOW });
    if (retailMinor !== null) setGlobalProductPrice(db, { actorUserId: ownerId, branchId,
      productId: created.id, productUnitId: created.baseProductUnitId, currencyCode: currency,
      amountMinor: retailMinor, effectiveAt: NOW, now: NOW });
    if (wholesaleMinor !== null) setWholesaleProductPrice(db, { actorUserId: ownerId, branchId,
      productId: created.id, productUnitId: created.baseProductUnitId, currencyCode: currency,
      amountMinor: wholesaleMinor, effectiveAt: NOW, now: NOW });
    return created;
  }
  return { db, branchId, currency, baseUnitId, ownerId, product };
}

function createPartner(db, { ownerId, businessName, area, status = 'approved', modules = null }) {
  const userId = randomUUID(), profileId = randomUUID();
  db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
    VALUES(?,?,?,?,1,?,?)`)
    .run(userId, businessName, '+9677' + randomUUID().replace(/\D/g, '').slice(0, 7),
      'p' + randomUUID().slice(0, 8) + '@example.test', NOW, NOW);
  db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,
    address_text,contact_phone,form_data,created_at,updated_at,reviewed_by,reviewed_at)
    VALUES(?,?,'partner_pharmacist',?,?,?,?,?,'{}',?,?,?,?)`)
    .run(profileId, userId, status, businessName, 'LIC-' + randomUUID().slice(0, 10), area,
      '+967777777777', NOW, NOW, status === 'approved' ? ownerId : null, status === 'approved' ? NOW : null);
  const { token, csrfToken } = createSession(db, { userId, now: new Date().toISOString() });
  return { userId, profileId, token, csrfToken };
}

function makeHandler(db, clock, sessionClock = () => new Date()) {
  return createPartnerHttpHandlers(db, {
    allowedOrigins: [ORIGIN], secureCookies: false, clock, sessionClock,
    onError: () => {}
  });
}
function req(partner, method, path, body, options = {}) {
  const { at, query, ...headers } = options;
  return { method, path: '/api/v1' + path, headers: { cookie: 'pharmacy_session=' + partner.token, origin: ORIGIN,
    'x-csrf-token': partner.csrfToken, 'idempotency-key': key(), ...headers },
    body: body ?? {}, ...(at ? { now: () => new Date(at) } : {}), ...(query ? { query } : {}) };
}

test('partner category requires admin approval and partner modules only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-cat-'));
  const { db } = setup(dir);
  try {
    const cat = db.prepare("SELECT * FROM entity_categories WHERE code='partner_pharmacist'").get();
    assert.equal(cat.allow_self_registration, 1);
    assert.equal(cat.requires_admin_approval, 1);
    assert.equal(cat.default_landing_route, '/entity-portal.html');
    assert.deepEqual(JSON.parse(cat.enabled_modules), ['profile', 'partner_inbound', 'partner_purchasing']);
    const schema = JSON.parse(cat.custom_fields_schema);
    assert.deepEqual(schema.filter(field => field.required).map(field => field.key), ['businessName', 'licenseNumber']);
    assert.equal(db.prepare("SELECT 1 FROM roles WHERE code='partner_pharmacist'").get(), undefined);
    assert.equal(db.prepare("SELECT 1 FROM branch_users WHERE user_id IN (SELECT user_id FROM entity_profiles WHERE category_code='partner_pharmacist')").get(), undefined);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('wholesale purchase freezes wholesale price in an ordinary order without touching retail prices', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-buy-'));
  const { db, branchId, currency, baseUnitId, ownerId, product } = setup(dir);
  try {
    const item = product('WS-1', 'دواء جملة', '3200', '5000');
    const partner = createPartner(db, { ownerId, businessName: 'صيدلية الشريك أ', area: 'الحي الأوسط' });
    const handler = makeHandler(db, () => new Date(NOW));

    const catalog = await handler(req(partner, 'GET', '/partner/catalog', {}, { at: NOW }));
    assert.equal(catalog.status, 200, JSON.stringify(catalog.body));
    assert.equal(catalog.body.items.length, 1);
    assert.equal(catalog.body.items[0].amountMinor, '3200');

    const res = await handler(req(partner, 'POST', '/partner/purchases', {
      lines: [{ productUnitId: item.baseProductUnitId, quantityNumerator: '2', quantityDenominator: '1' }]
    }, { at: NOW }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const order = res.body.order;
    assert.equal(order.status, 'under_review');
    assert.equal(order.approvalRequired, true);
    assert.equal(order.partnerProfileId, partner.profileId);
    assert.equal(order.lines[0].quotedUnitPriceMinor, '3200');
    assert.equal(db.prepare('SELECT price_source FROM order_lines WHERE order_id=?').get(order.id).price_source, 'global');
    const stored = db.prepare('SELECT partner_profile_id,customer_id FROM orders WHERE id=?').get(order.id);
    assert.equal(stored.partner_profile_id, partner.profileId);
    assert.ok(stored.customer_id);
    assert.equal(db.prepare('SELECT customer_id FROM partner_customers WHERE partner_profile_id=?').get(partner.profileId).customer_id,
      stored.customer_id);
    assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n, 0);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('directory exposes only approved partners business name and area', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-dir-'));
  const { db, ownerId } = setup(dir);
  try {
    const a = createPartner(db, { ownerId, businessName: 'صيدلية أ', area: 'الحي الأول' });
    const b = createPartner(db, { ownerId, businessName: 'صيدلية ب', area: 'الحي الثاني' });
    createPartner(db, { ownerId, businessName: 'صيدلية مرفوضة', area: 'الحي الثالث', status: 'pending' });
    const handler = makeHandler(db, () => new Date(NOW));
    const res = await handler(req(a, 'GET', '/partner/directory'));
    assert.equal(res.status, 200);
    assert.equal(res.body.partners.length, 1);
    assert.deepEqual(Object.keys(res.body.partners[0]).sort(), ['areaText', 'businessName', 'profileId']);
    assert.equal(res.body.partners[0].profileId, b.profileId);
    assert.equal(res.body.partners[0].businessName, 'صيدلية ب');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('exchange decision is unified, lazily expires, rejects late accept, and never touches our warehouse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-exchange-'));
  const { db, ownerId, product } = setup(dir);
  try {
    const item = product('EX-1', 'صنف تبادل', '4100');
    const a = createPartner(db, { ownerId, businessName: 'صيدلية أ', area: 'الحي الأول' });
    const b = createPartner(db, { ownerId, businessName: 'صيدلية ب', area: 'الحي الثاني' });
    const body = qty => ({
      targetProfileId: b.profileId,
      lines: [{ productUnitId: item.baseProductUnitId, quantityNumerator: String(qty),
        quantityDenominator: '1', unitPriceMinor: '4100' }]
    });

    const t0 = Date.now();
    const createdAt = new Date(t0 + 1000).toISOString();
    const handler = makeHandler(db, () => new Date(createdAt));
    const created = await handler(req(a, 'POST', '/partner/exchanges', body(3), { at: createdAt }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const requestId = created.body.request.id;
    assert.equal(created.body.request.status, 'pending');
    assert.equal(created.body.request.sourceType, 'wholesale_exchange');
    assert.equal(created.body.request.items[0].lineTotalMinor, '12300');

    // Expiry is lazy: no worker; a GET past expires_at transitions pending -> expired.
    const later = new Date(Date.now() + 24 * 3600 * 1000 + 2000).toISOString();
    const handlerAt = makeHandler(db, () => new Date(later));
    const inbox = await handlerAt(req(b, 'GET', '/partner/inbox', {}, { at: later }));
    assert.equal(inbox.status, 200);
    assert.equal(inbox.body.counts.expired, 1);
    const expiredInbox = await handlerAt(req(b, 'GET', '/partner/inbox', {}, { at: later, query: { status: 'expired' } }));
    assert.equal(expiredInbox.status, 200);
    assert.equal(expiredInbox.body.rows[0].id, requestId);
    assert.equal(expiredInbox.body.rows[0].status, 'expired');
    const lateAccept = await handlerAt(req(b, 'POST', `/partner/inbox/${requestId}/decision`, { decision: 'accept' }, { at: later }));
    assert.equal(lateAccept.status, 409);
    assert.equal(lateAccept.body.error, 'REQUEST_EXPIRED');

    // A fresh request can be accepted once, with a source badge and a frozen agreement price.
    const freshHandler = makeHandler(db, () => new Date(createdAt));
    const fresh = await freshHandler(req(a, 'POST', '/partner/exchanges', body(2), { at: createdAt }));
    const freshId = fresh.body.request.id;
    const accepted = await freshHandler(req(b, 'POST', `/partner/inbox/${freshId}/decision`, { decision: 'accept' }, { at: createdAt }));
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.request.status, 'accepted');
    assert.equal(accepted.body.request.sourceLabel, 'تبادل مع صيدلية شريكة');
    assert.equal(accepted.body.request.items[0].unitPriceMinor, '4100');
    const second = await freshHandler(req(b, 'POST', `/partner/inbox/${freshId}/decision`, { decision: 'reject', reason: 'سبب تجريبي مقبول' }, { at: createdAt }));
    assert.equal(second.status, 409);
    // No order was created and our warehouse stock never changed.
    assert.equal(db.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM stock_reservations').get().n, 0);
    assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action='partner.inbound.accepted' AND entity_id=?").get(freshId));

    // Reject requires an 8-500 character reason and writes it to the single inbox row.
    const third = await freshHandler(req(a, 'POST', '/partner/exchanges', body(1), { at: createdAt }));
    const badReason = await freshHandler(req(b, 'POST', `/partner/inbox/${third.body.request.id}/decision`, { decision: 'reject', reason: 'لا' }, { at: createdAt }));
    assert.equal(badReason.status, 400);
    const rejected = await freshHandler(req(b, 'POST', `/partner/inbox/${third.body.request.id}/decision`, { decision: 'reject', reason: 'الكمية غير مناسبة حالياً' }, { at: createdAt }));
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.request.status, 'rejected');
    assert.equal(rejected.body.request.decisionReason, 'الكمية غير مناسبة حالياً');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('decision POST alone lazily expires a stale pending request without any inbox GET', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-lazy-'));
  const { db, ownerId, product } = setup(dir);
  try {
    const item = product('EX-2', 'صنف تبادل', '4100');
    const a = createPartner(db, { ownerId, businessName: 'صيدلية أ', area: 'الحي الأول' });
    const b = createPartner(db, { ownerId, businessName: 'صيدلية ب', area: 'الحي الثاني' });
    const createdAt = new Date(Date.now() + 1000).toISOString();
    const freshHandler = makeHandler(db, () => new Date(createdAt));
    const created = await freshHandler(req(a, 'POST', '/partner/exchanges', {
      targetProfileId: b.profileId,
      lines: [{ productUnitId: item.baseProductUnitId, quantityNumerator: '1',
        quantityDenominator: '1', unitPriceMinor: '4100' }]
    }, { at: createdAt }));
    assert.equal(created.status, 201);
    const requestId = created.body.request.id;
    assert.equal(db.prepare('SELECT status FROM partner_inbound_requests WHERE id=?').get(requestId).status, 'pending');
    const later = new Date(Date.now() + 24 * 3600 * 1000 + 2000).toISOString();
    const lateHandler = makeHandler(db, () => new Date(later));
    const decision = await lateHandler(req(b, 'POST', `/partner/inbox/${requestId}/decision`, { decision: 'accept' }, { at: later }));
    assert.equal(decision.status, 409);
    assert.equal(decision.body.error, 'REQUEST_EXPIRED');
    assert.equal(db.prepare('SELECT status FROM partner_inbound_requests WHERE id=?').get(requestId).status, 'expired');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('non-partner approved entity cannot reach partner endpoints', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-guard-'));
  const { db } = setup(dir);
  try {
    const userId = randomUUID();
    db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
      VALUES(?,?,'+967733333333','other@example.test',1,?,?)`)
      .run(userId, 'جهة أخرى', NOW, NOW);
    db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,form_data,created_at,updated_at,reviewed_by,reviewed_at)
      VALUES(?,?,'company','approved','جهة خدمات','LIC-OTHER','{}',?,?,?,?)`)
      .run(randomUUID(), userId, NOW, NOW, db.prepare('SELECT id FROM users WHERE display_name=?').get('مالك').id, NOW);
    const session = createSession(db, { userId, now: new Date().toISOString() });
    const handler = makeHandler(db, () => new Date(NOW));
    for (const path of ['/partner/directory', '/partner/inbox', '/partner/catalog', '/partner/purchases']) {
      assert.equal((await handler(req(session, 'GET', path))).status, 403);
    }
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('partner wholesale order with a prescription line is accepted without any patient prescription', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-wholesale-rx-'));
  const { db, branchId, currency, baseUnitId, ownerId } = setup(dir);
  try {
    const handler = makeHandler(db, () => new Date(NOW));
    const partner = createPartner(db, { ownerId, businessName: 'صيدلية الجملة', area: 'صنعاء' });
    const rx = createCatalogProduct(db, { actorUserId: ownerId, branchId, sku: 'RX-WHOLE-01',
      name: 'أموكسيسيلين 500 ملغ', baseUnitId, requiresPrescription: true,
      trackingPolicy: 'batch_expiry_required', now: NOW });
    setWholesaleProductPrice(db, { actorUserId: ownerId, branchId, productId: rx.id,
      productUnitId: rx.baseProductUnitId, currencyCode: currency, amountMinor: '4500',
      effectiveAt: NOW, now: NOW });
    // Stock for the acceptance reservation (the partner buys from our warehouse).
    const location = createStockLocation(db, { actorUserId: ownerId, branchId, code: 'MAIN-RX',
      name: 'المخزن', locationType: 'saleable', idempotencyKey: 'ws-rx-location-1', now: NOW });
    const receipt = createGoodsReceipt(db, { actorUserId: ownerId, branchId, receiptNumber: 'WS-RX-GR-1',
      sourceType: 'opening', receivedAt: NOW, idempotencyKey: 'ws-rx-receipt-1', now: NOW });
    addGoodsReceiptLine(db, { actorUserId: ownerId, branchId, receiptId: receipt.id, productId: rx.id,
      productUnitId: rx.baseProductUnitId, quantityNumerator: 10, batchNumber: 'WS-RX-LOT-1',
      expiryDate: '2027-06-01', locationId: location.id, unitCostScaled: '1000000',
      idempotencyKey: 'ws-rx-line-1', now: NOW });
    postGoodsReceipt(db, { actorUserId: ownerId, branchId, receiptId: receipt.id,
      idempotencyKey: 'ws-rx-post-1', now: NOW });

    const purchase = await handler(req(partner, 'POST', '/partner/purchases', {
      lines: [{ productUnitId: rx.baseProductUnitId, quantityNumerator: '3', quantityDenominator: '1' }]
    }, { at: NOW }));
    assert.equal(purchase.status, 201, JSON.stringify(purchase.body));
    const orderId = purchase.body.order.id;
    assert.equal(purchase.body.order.status, 'under_review');
    assert.equal(purchase.body.order.approvalRequired, true);
    assert.equal(db.prepare('SELECT count(*) n FROM prescriptions WHERE order_id=?').get(orderId).n, 0);

    // Queue view: no prescription gate, the approval step owns the next action.
    const queue = orderQueue(db, { branchId, userId: ownerId, courier: false, query: {} });
    const row = queue.rows.find(r => r.id === orderId);
    assert.ok(row, 'wholesale order appears in the staff queue');
    assert.equal(row.rxPending, false, 'no «وصفة بانتظار الاعتماد» badge on partner orders');
    assert.equal(row.partnerWholesale, true);
    assert.equal(row.canDecide, true);
    assert.equal(row.responsibility.next.stepCode, 'order_approval');
    assert.equal(canDecideOrder(db, { userId: ownerId, branchId,
      order: { id: orderId, approval_required: 1, partner_profile_id: partner.profileId } }), true);

    // The approval gate alone authorizes acceptance: the missing patient
    // prescription no longer blocks the partner wholesale flow.
    const accepted = acceptOrder(db, { actorUserId: ownerId, branchId, orderId,
      idempotencyKey: 'ws-rx-accept-01', now: NOW });
    assert.equal(accepted.status, 'accepted');
    const hold = db.prepare("SELECT status FROM stock_reservations WHERE source_type='order' AND source_id=?")
      .get(orderId);
    assert.equal(hold.status, 'active');
    assert.equal(db.prepare('SELECT requires_prescription FROM order_lines WHERE order_id=?')
      .get(orderId).requires_prescription, 1, 'the Rx line itself is preserved');
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
