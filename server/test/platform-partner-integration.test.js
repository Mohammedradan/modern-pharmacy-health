import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createPartnerHttpHandlers } from '../src/platform/partner/http-partner.js';
import { createAdminHttpHandlers } from '../src/platform/admin/http-admin.js';
import { createPlatformApiHandler } from '../src/platform/services/dispatcher.js';
import { createCatalogProduct, setWholesaleProductPrice } from '../src/platform/catalog/service.js';
import { hashPartnerApiKey, PARTNER_API_KEY_SCOPES } from '../src/platform/partner/keys.js';
import { decryptWebhookSecret, signWebhookBody, verifyWebhookSignature } from '../src/platform/partner/webhook-crypto.js';
import { assertSafeWebhookUrl, isPublicIp } from '../src/platform/partner/ssrf.js';

const ORIGIN = 'https://pharmacy.example.test';
const NOW = '2026-01-15T10:00:00.000Z';
const WEBHOOK_SECRET_KEY = 'p3-test-master-secret-at-least-32-chars';
let seq = 0;
function key() { return 'partner-p3-key-' + (++seq) + '-' + randomUUID().slice(0, 8); }

function fixture(t, { fetcher = null, resolver = null, autoDrain = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-p3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'integration.sqlite');
  migrateDatabase({ dbPath });
  const platform = bootstrapPlatform({ dbPath, ownerName: 'مالك', ownerEmail: 'owner@example.test', now: NOW });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const { branchId, userId: ownerId } = platform;
  const owner = createSession(db, { userId: ownerId, now: new Date().toISOString() });
  const calls = [];
  const instrumentedFetcher = fetcher || (async (url, options) => {
    calls.push({ url, options });
    return { status: 200 };
  });

  const partnerHandler = createPartnerHttpHandlers(db, {
    allowedOrigins: [ORIGIN], secureCookies: false,
    clock: () => new Date(NOW), sessionClock: () => new Date(),
    webhookSecretKey: WEBHOOK_SECRET_KEY, webhookFetcher: autoDrain ? instrumentedFetcher : null,
    webhookResolver: resolver || (async () => [{ address: '93.184.216.34', family: 4 }]),
    onError: error => { if (process.env.P3_DEBUG) console.error('PARTNER ERROR', error); }
  });
  const adminHandler = createAdminHttpHandlers(db, { allowedOrigins: [ORIGIN], secureCookies: false,
    clock: () => new Date(), onError: () => {} });
  const catalogHandler = () => ({ status: 404, headers: {}, body: {} });
  const authHandler = () => ({ status: 404, headers: {}, body: {} });
  const inventoryHandler = () => ({ status: 404, headers: {}, body: {} });
  const identityHandler = () => ({ status: 404, headers: {}, body: {} });
  const apiHandler = createPlatformApiHandler({
    authHandler, catalogHandler, inventoryHandler, identityHandler, adminHandler,
    partnerHandler, entityHandler: () => ({ status: 404, headers: {}, body: {} })
  });

  function makePartner(name, status = 'approved') {
    const userId = randomUUID(), profileId = randomUUID();
    db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
      VALUES(?,?,?,?,1,?,?)`)
      .run(userId, name, '+96777' + randomUUID().replace(/\D/g, '').slice(0, 7),
        'p' + randomUUID().slice(0, 8) + '@example.test', NOW, NOW);
    db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,
      address_text,contact_phone,form_data,created_at,updated_at,reviewed_by,reviewed_at)
      VALUES(?,?,'partner_pharmacist',?,?,?,?,?,'{}',?,?,?,?)`)
      .run(profileId, userId, status, name, 'LIC-' + randomUUID().slice(0, 10),
        'الحي الأوسط', '+967777777777', NOW, NOW, status === 'approved' ? ownerId : null,
        status === 'approved' ? NOW : null);
    const session = createSession(db, { userId, now: new Date().toISOString() });
    return { userId, profileId, token: session.token, csrfToken: session.csrfToken };
  }

  const seeded = createCatalogProduct(db, { actorUserId: ownerId, branchId,
    sku: 'P3-MED-1', name: 'باراسيتامول 500 ملغ', baseUnitId: 'unit-tablet',
    trackingPolicy: 'not_tracked', now: NOW });
  setWholesaleProductPrice(db, { actorUserId: ownerId, branchId, productId: seeded.id,
    productUnitId: seeded.baseProductUnitId, currencyCode: 'YER', amountMinor: '3500',
    effectiveAt: NOW, now: NOW });
  const product = { id: seeded.id, baseUnitId: seeded.baseProductUnitId, sku: seeded.sku, name: seeded.name };
  dbBarcode(db, product.id, product.baseUnitId, 'SEED-BARCODE-1', ownerId);
  const partnerA = makePartner('صيدلية الشريك أ');
  const partnerB = makePartner('صيدلية الشريك ب');
  const pendingPartner = makePartner('شريك غير معتمد', 'pending');

  function sessionHeaders(actor, extra = {}) {
    return { cookie: 'pharmacy_session=' + actor.token, origin: ORIGIN,
      'x-csrf-token': actor.csrfToken, 'idempotency-key': key(), ...extra };
  }
  function bearer(plaintext, extra = {}) {
    return { authorization: 'Bearer ' + plaintext, 'idempotency-key': key(), ...extra };
  }
  async function createKey(actor, body) {
    return partnerHandler({ method: 'POST', path: '/api/v1/partner/api-keys',
      headers: sessionHeaders(actor), body, now: () => new Date(NOW) });
  }
  return {
    db, dir, owner, partnerA, partnerB, pendingPartner, product, calls,
    partnerHandler, adminHandler, apiHandler, sessionHeaders, bearer, createKey
  };
}

test('P3 migration creates integration tables with strict scopes and append-only deliveries', async t => {
  const f = fixture(t);
  const { db } = f;
  const version = db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get().version;
  assert.equal(version, '0038_manual_journal_drafts.sql');
  for (const table of ['partner_api_keys', 'partner_webhooks', 'partner_webhook_deliveries', 'partner_item_map']) {
    assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?').get('table', table), table);
  }
  assert.deepEqual(PARTNER_API_KEY_SCOPES, ['inbound:read', 'inbound:decide', 'catalog:read']);
  assert.equal(db.prepare('SELECT 1 FROM roles WHERE code=?').get('partner_pharmacist'), undefined);
  assert.equal(db.prepare('SELECT 1 FROM branch_users WHERE user_id=?').get(f.partnerA.userId), undefined);
  assert.equal(db.prepare('SELECT 1 FROM user_roles WHERE user_id=?').get(f.partnerA.userId), undefined);
  assert.ok(db.prepare("SELECT 1 FROM permissions WHERE code='partner_item_map.manage'").get());
  assert.throws(() => db.prepare(`INSERT INTO partner_api_keys
    (id,partner_profile_id,label,key_prefix,key_hash,scopes,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(randomUUID(), f.partnerA.profileId, 'bad', 'prefix1234', 'a'.repeat(64),
      JSON.stringify(['admin:all']), NOW), /invalid partner api key scope/);
  assert.throws(() => db.prepare(`INSERT INTO partner_webhooks
    (id,partner_profile_id,url,secret_encrypted,secret_hash,events,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run(randomUUID(), f.partnerB.profileId, 'https://b.example.test', 'enc', 'b'.repeat(64),
      JSON.stringify(['order.paid']), NOW, NOW), /invalid webhook event/);
});

test('API key creation stores only SHA-256, displays plaintext once, revokes instantly without killing sessions', async t => {
  const f = fixture(t);
  const created = await f.createKey(f.partnerA, {
    label: 'نظام المخزون', scopes: ['inbound:read', 'catalog:read'], allowedIps: null
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { plaintext } = created.body;
  assert.match(plaintext, /^p3_live_/);
  assert.equal(created.body.key.keyPrefix, plaintext.slice(0, 16));
  assert.equal(created.body.key.scopes.length, 2);
  const stored = f.db.prepare('SELECT * FROM partner_api_keys WHERE id=?').get(created.body.key.id);
  assert.equal(stored.key_hash, hashPartnerApiKey(plaintext));
  assert.equal(stored.key_hash.length, 64);
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM partner_api_keys').all()).includes(plaintext), false);
  const listed = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/api-keys',
    headers: f.sessionHeaders(f.partnerA) });
  assert.equal('plaintext' in listed.body.keys[0], false);

  const read = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.bearer(plaintext) });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(f.db.prepare('SELECT last_used_at FROM partner_api_keys WHERE id=?').get(stored.id).last_used_at, NOW);

  const revoked = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/api-keys/' + stored.id + '/revoke',
    headers: f.sessionHeaders(f.partnerA), now: () => new Date(NOW) });
  assert.equal(revoked.status, 200);
  const denied = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.bearer(plaintext) });
  assert.equal(denied.status, 401);
  assert.equal(denied.body.error, 'API_KEY_REVOKED');

  // Human session remains fully usable.
  const stillLoggedIn = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.sessionHeaders(f.partnerA) });
  assert.equal(stillLoggedIn.status, 200);
  // Revoking another partner's key is impossible.
  const crossRevoke = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/api-keys/' + stored.id + '/revoke',
    headers: f.sessionHeaders(f.partnerB) });
  assert.equal(crossRevoke.status, 404);
});

test('scopes, two-partner isolation and admin-route denial are strictly enforced', async t => {
  const f = fixture(t);
  const readOnly = await f.createKey(f.partnerA, { label: 'قراءة فقط', scopes: ['inbound:read'] });
  const fullA = await f.createKey(f.partnerA, { label: 'صلاحيات كاملة',
    scopes: ['inbound:read', 'inbound:decide', 'catalog:read'] });
  const fullB = await f.createKey(f.partnerB, { label: 'شريك ب', scopes: ['inbound:read', 'inbound:decide'] });
  const pendingKey = await f.createKey(f.pendingPartner, { label: 'غير معتمد', scopes: ['inbound:read'] });
  assert.equal(pendingKey.status, 403);

  // catalog:read required for catalog.
  const catalogDenied = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/catalog',
    headers: f.bearer(readOnly.body.plaintext) });
  assert.equal(catalogDenied.status, 403);
  assert.equal(catalogDenied.body.error, 'API_KEY_SCOPE_DENIED');
  const catalogAllowed = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/catalog',
    headers: f.bearer(fullA.body.plaintext) });
  assert.equal(catalogAllowed.status, 200);
  assert.ok(catalogAllowed.body.items.length > 0);

  // Create one inbound request for partner A via external_api, then ensure B's key cannot see or decide it.
  const created = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(fullA.body.plaintext), body: {
      externalRef: 'EXT-A-1', lines: [{ externalCode: 'SEED-BARCODE-1', quantity: '1' }]
    }, now: () => new Date(NOW) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.request.partnerProfileId, f.partnerA.profileId);
  assert.equal(created.body.request.sourceType, 'external_api');
  assert.equal('senderBusinessName' in created.body.request, false);

  const aInbox = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.bearer(readOnly.body.plaintext) });
  assert.equal(aInbox.body.rows.length, 1);
  const bInbox = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.bearer(fullB.body.plaintext) });
  assert.equal(bInbox.body.rows.length, 0);

  const bDecision = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/inbox/' + created.body.request.id + '/decision',
    headers: f.bearer(fullB.body.plaintext), body: { decision: 'accept' }, now: () => new Date(NOW) });
  assert.equal(bDecision.status, 404);
  assert.equal(bDecision.body.error, 'INBOX_NOT_FOUND');

  // Scope denial on decision (inbound:decide missing).
  const noDecide = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/inbox/' + created.body.request.id + '/decision',
    headers: f.bearer(readOnly.body.plaintext), body: { decision: 'accept' }, now: () => new Date(NOW) });
  assert.equal(noDecide.status, 403);
  assert.equal(noDecide.body.error, 'API_KEY_SCOPE_DENIED');

  // API keys grant no session, no user_roles, no admin routes, no human portal endpoints.
  for (const path of ['/api/v1/admin/staff', '/api/v1/admin/partner-item-map',
    '/api/v1/admin/branch-context', '/api/v1/partner/api-keys', '/api/v1/partner/webhook']) {
    const res = await f.apiHandler({ method: 'GET', path, headers: f.bearer(fullA.body.plaintext) });
    assert.ok([401, 403, 404].includes(res.status), path + ' -> ' + res.status);
  }
  const invalid = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: { authorization: 'Bearer invalid-key' } });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.body.error, 'API_KEY_INVALID');
});

test('Bearer decision enforces Idempotency-Key and rejects conflicting decision under same key', async t => {
  const f = fixture(t);
  const createdKey = await f.createKey(f.partnerA,
    { label: 'قرار', scopes: ['inbound:read', 'inbound:decide'] });
  const plaintext = createdKey.body.plaintext;
  const inbound = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(plaintext), body: {
      externalRef: 'EXT-IDEM-1', lines: [{ externalCode: 'SEED-BARCODE-1', quantity: '1' }]
    }, now: () => new Date(NOW) });
  const requestId = inbound.body.request.id;

  const missing = await f.partnerHandler({ method: 'POST',
    path: `/api/v1/partner/inbox/${requestId}/decision`,
    headers: { authorization: 'Bearer ' + plaintext }, body: { decision: 'accept' }, now: () => new Date(NOW) });
  assert.equal(missing.status, 400);

  const idem = 'idem-api-key-stable-0001';
  const first = await f.partnerHandler({ method: 'POST',
    path: `/api/v1/partner/inbox/${requestId}/decision`,
    headers: f.bearer(plaintext, { 'idempotency-key': idem }),
    body: { decision: 'accept' }, now: () => new Date(NOW) });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.request.status, 'accepted');
  const replay = await f.partnerHandler({ method: 'POST',
    path: `/api/v1/partner/inbox/${requestId}/decision`,
    headers: f.bearer(plaintext, { 'idempotency-key': idem }),
    body: { decision: 'accept' }, now: () => new Date(NOW) });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, first.body);
  const conflict = await f.partnerHandler({ method: 'POST',
    path: `/api/v1/partner/inbox/${requestId}/decision`,
    headers: f.bearer(plaintext, { 'idempotency-key': idem }),
    body: { decision: 'reject', reason: 'مخزون غير كافٍ حالياً' }, now: () => new Date(NOW) });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, 'IDEMPOTENCY_CONFLICT');
  assert.equal(f.db.prepare('SELECT status FROM partner_inbound_requests WHERE id=?').get(requestId).status, 'accepted');
});

test('external code matching uses exact barcode or admin item_map only and returns ITEM_UNMAPPED with raw code', async t => {
  const f = fixture(t);
  const keyResult = await f.createKey(f.partnerA,
    { label: 'أصناف', scopes: ['inbound:read', 'inbound:decide'] });
  const plaintext = keyResult.body.plaintext;
  const barcode = 'SEED-BARCODE-1';

  const byBarcode = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(plaintext), body: {
      externalRef: 'EXT-BARCODE', lines: [{ externalCode: barcode, quantity: '2' }]
    }, now: () => new Date(NOW) });
  assert.equal(byBarcode.status, 201, JSON.stringify(byBarcode.body));
  assert.equal(byBarcode.body.request.items[0].matchedBy, 'barcode');
  assert.equal(byBarcode.body.request.items[0].productId, f.product.id);

  // Name guessing is forbidden: a known product name never resolves.
  const byName = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(plaintext), body: {
      externalRef: 'EXT-NAME', lines: [{ externalCode: f.product.name, quantity: '1' }]
    }, now: () => new Date(NOW) });
  assert.equal(byName.status, 404);
  assert.equal(byName.body.error, 'ITEM_UNMAPPED');
  assert.equal(byName.body.rawCode, f.product.name);

  // Admin-only item map.
  const adminMap = await f.adminHandler({ method: 'POST', path: '/api/v1/admin/partner-item-map',
    headers: f.sessionHeaders(f.owner), body: {
      partnerProfileId: f.partnerA.profileId, externalCode: 'EXT-SKU-A-1',
      productId: f.product.id, productUnitId: f.product.baseUnitId
    } });
  assert.equal(adminMap.status, 201, JSON.stringify(adminMap.body));
  const byMap = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(plaintext), body: {
      externalRef: 'EXT-MAP', lines: [{ externalCode: 'ext-sku-a-1', quantity: '3' }]
    }, now: () => new Date(NOW) });
  assert.equal(byMap.status, 201, JSON.stringify(byMap.body));
  assert.equal(byMap.body.request.items[0].matchedBy, 'partner_item_map');
  assert.equal(byMap.body.request.items[0].productUnitId, f.product.baseUnitId);

  // Partner B cannot use A's mapping and cannot self-edit the map.
  const keyB = await f.createKey(f.partnerB, { label: 'شريك ب', scopes: ['inbound:decide'] });
  const crossMap = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(keyB.body.plaintext), body: {
      externalRef: 'EXT-B', lines: [{ externalCode: 'EXT-SKU-A-1', quantity: '1' }]
    }, now: () => new Date(NOW) });
  assert.equal(crossMap.status, 404);
  assert.equal(crossMap.body.error, 'ITEM_UNMAPPED');
  const selfMap = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/item-map-options',
    headers: f.sessionHeaders(f.partnerA) });
  assert.equal(selfMap.status, 404);
  const adminList = await f.adminHandler({ method: 'GET', path: '/api/v1/admin/partner-item-map',
    headers: f.sessionHeaders(f.owner) });
  assert.equal(adminList.status, 200);
  assert.equal(adminList.body.mappings.length, 1);
});

function dbBarcode(db, productId, productUnitId, code, createdBy = null) {
  const id = randomUUID();
  db.prepare(`INSERT INTO barcodes(id,product_id,product_unit_id,code,normalized_code,is_primary,
    is_active,valid_from,created_by,created_at) VALUES(?,?,?,?,?,1,1,?,?,?)`)
    .run(id, productId, productUnitId, code, code.normalize('NFKC').trim().toLocaleLowerCase('und'), NOW, createdBy, NOW);
  return code;
}

test('SSRF guard blocks private, loopback and non-HTTPS URLs before save and on delivery', async t => {
  const cases = [
    ['http://hooks.example.test/in', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://localhost/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://127.0.0.1/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://2130706433/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://10.1.2.3/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://172.16.5.4/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://192.168.1.10/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://169.254.169.254/latest/meta-data', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://[::1]/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://[::ffff:127.0.0.1]/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://[fc00::1]/hook', 'WEBHOOK_SSRF_BLOCKED'],
    ['https://internal.local/hook', 'WEBHOOK_SSRF_BLOCKED'],
  ];
  const resolvePublic = async () => [{ address: '93.184.216.34', family: 4 }];
  for (const [url, code] of cases) {
    await assert.rejects(() => assertSafeWebhookUrl(url, { resolver: resolvePublic }),
      error => error.code === code, url);
  }
  assert.equal(isPublicIp('93.184.216.34'), true);
  assert.equal(isPublicIp('127.0.0.1'), false);
  assert.equal(isPublicIp('::ffff:10.0.0.1'), false);
  assert.equal(isPublicIp('fe80::1'), false);
  assert.equal(await assertSafeWebhookUrl('https://hooks.example.test/in', { resolver: resolvePublic }),
    'https://hooks.example.test/in');

  // DNS resolving to a private address is also blocked before save.
  const f = fixture(t, { resolver: async () => [{ address: '10.0.0.7', family: 4 }] });
  const saved = await f.partnerHandler({ method: 'PATCH', path: '/api/v1/partner/webhook',
    headers: f.sessionHeaders(f.partnerA), body: { url: 'https://hooks.example.test/in',
      events: ['inbound.requested'], isActive: true }, now: () => new Date(NOW) });
  assert.equal(saved.status, 400);
  assert.equal(saved.body.error, 'WEBHOOK_SSRF_BLOCKED');
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM partner_webhooks').get().n, 0);
});

test('webhook HMAC signature, replay window, attempt logging, backoff and origin isolation', async t => {
  const calls = [];
  let attempt = 0;
  const fetcher = async (url, options) => {
    attempt++;
    calls.push({ url, options });
    if (attempt === 1) return { status: 503 };
    if (attempt === 2) throw new Error('network down');
    return { status: 200 };
  };
  const f = fixture(t, { fetcher, autoDrain: false });
  const configured = await f.partnerHandler({ method: 'PATCH', path: '/api/v1/partner/webhook',
    headers: f.sessionHeaders(f.partnerA), body: {
      url: 'https://hooks.example.test/partner-a', events: ['inbound.requested', 'inbound.expired'], isActive: true
    }, now: () => new Date(NOW) });
  assert.equal(configured.status, 200, JSON.stringify(configured.body));
  const { plaintextSecret, webhook } = configured.body;
  const encrypted = f.db.prepare('SELECT secret_encrypted,secret_hash FROM partner_webhooks WHERE id=?').get(webhook.id);
  assert.equal(decryptWebhookSecret(encrypted.secret_encrypted, WEBHOOK_SECRET_KEY), plaintextSecret);
  assert.notEqual(encrypted.secret_encrypted.includes(plaintextSecret), true);

  const keyResult = await f.createKey(f.partnerA,
    { label: 'طلبات', scopes: ['inbound:read', 'inbound:decide'] });
  const created = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(keyResult.body.plaintext), body: {
      externalRef: 'EXT-HOOK-1', lines: [{ externalCode: 'SEED-BARCODE-1', quantity: '1' }]
    }, now: () => new Date(NOW) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { drainPartnerWebhookDeliveries } = await import('../src/platform/partner/webhooks.js');
  const drainOpts = { secretKey: WEBHOOK_SECRET_KEY, fetcher,
    resolver: async () => [{ address: '93.184.216.34', family: 4 }], maxAttempts: 5 };
  // Deterministic bounded backoff: one attempt per due drain, then advance to next_retry_at.
  const first = await drainPartnerWebhookDeliveries(f.db, { ...drainOpts, now: NOW });
  assert.equal(first[0].status, 'pending');
  assert.equal(first[0].attemptCount, 1);
  assert.equal(first[0].httpStatus, 503);
  const retry1 = first[0].nextRetryAt;
  assert.equal(retry1, new Date(Date.parse(NOW) + 60000).toISOString());
  const second = await drainPartnerWebhookDeliveries(f.db, { ...drainOpts, now: retry1 });
  assert.equal(second[0].status, 'pending');
  assert.equal(second[0].attemptCount, 2);
  assert.match(second[0].error, /network down/);
  const retry2 = second[0].nextRetryAt;
  assert.equal(retry2, new Date(Date.parse(retry1) + 120000).toISOString());
  const third = await drainPartnerWebhookDeliveries(f.db, { ...drainOpts, now: retry2 });
  assert.equal(third[0].status, 'delivered');
  assert.equal(third[0].attemptCount, 3);
  assert.equal(third[0].httpStatus, 200);

  const deliveries = f.db.prepare('SELECT * FROM partner_webhook_deliveries WHERE webhook_id=? ORDER BY rowid')
    .all(webhook.id);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].event_type, 'inbound.requested');
  assert.equal(deliveries[0].status, 'delivered');
  assert.equal(deliveries[0].attempt_count, 3);
  assert.equal(deliveries[0].last_http_status, 200);
  assert.equal(deliveries[0].delivered_at, retry2);
  assert.equal(deliveries[0].next_retry_at, null);
  assert.equal(calls.length, 3);
  const signature = calls[0].options.headers['x-partner-signature'];
  assert.equal(verifyWebhookSignature({ secret: plaintextSecret, signature, body: calls[0].options.body,
    nowSeconds: Math.floor(Date.parse(NOW) / 1000) }), true);
  assert.equal(verifyWebhookSignature({ secret: plaintextSecret, signature, body: calls[0].options.body,
    nowSeconds: Math.floor(Date.parse(NOW) / 1000) + 400 }), false);
  assert.equal(signWebhookBody({ secret: 'wrong', timestamp: Math.floor(Date.parse(NOW) / 1000),
    body: calls[0].options.body }) !== signature, true);
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.event, 'inbound.requested');
  assert.equal(body.data.requestId, created.body.request.id);

  // Derived HMAC matches expected sha256(t + '.' + rawBody).
  const parts = Object.fromEntries(signature.split(',').map(pair => pair.split('=')));
  const expected = createHmac('sha256', plaintextSecret)
    .update(parts.t + '.' + calls[0].options.body).digest('hex');
  assert.equal(parts.v1, expected);

  // SSRF on every delivery blocks the network call yet never affects the original request.
  const { enqueuePartnerWebhookEvent } = await import('../src/platform/partner/webhooks.js');
  enqueuePartnerWebhookEvent(f.db, { partnerProfileId: f.partnerA.profileId,
    eventType: 'inbound.expired', payload: { requestId: created.body.request.id }, now: retry2 });
  let networkCalls = 0;
  const blocked = await drainPartnerWebhookDeliveries(f.db, {
    now: retry2, secretKey: WEBHOOK_SECRET_KEY,
    resolver: async () => [{ address: '192.168.0.9', family: 4 }],
    fetcher: async () => { networkCalls++; return { status: 200 }; }, maxAttempts: 5
  });
  assert.equal(networkCalls, 0);
  assert.equal(String(blocked[0].error).includes('WEBHOOK_SSRF_BLOCKED'), true);
  assert.equal(f.db.prepare('SELECT status FROM partner_inbound_requests WHERE id=?')
    .get(created.body.request.id).status, 'pending');
  assert.throws(() => f.db.prepare('DELETE FROM partner_webhook_deliveries WHERE id=?').run(deliveries[0].id),
    /cannot be deleted/);

  const status = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/webhook',
    headers: f.sessionHeaders(f.partnerA) });
  assert.equal(status.status, 200);
  assert.equal(status.body.deliveries.length, 2);
  assert.equal(status.body.deliveries.find(d => d.eventType === 'inbound.requested').attemptCount, 3);
  assert.equal(status.body.deliveries.find(d => d.eventType === 'inbound.expired').attemptCount, 1);
  const bStatus = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/webhook',
    headers: f.sessionHeaders(f.partnerB) });
  assert.equal(bStatus.body.webhook, null);
  assert.equal(bStatus.body.deliveries.length, 0);
});

test('allowed IPs, lazy expiry of external_api and admin permission gate', async t => {
  const f = fixture(t, { autoDrain: false });
  const restricted = await f.createKey(f.partnerA, {
    label: 'مفتاح مقيّد', scopes: ['inbound:read'], allowedIps: ['203.0.113.10', '198.51.100.0/24']
  });
  assert.equal(restricted.status, 201);
  const plaintext = restricted.body.plaintext;
  const denied = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.bearer(plaintext, { 'x-partner-client-ip': '192.168.1.5' }) });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'API_KEY_IP_DENIED');
  const allowed = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: f.bearer(plaintext, { 'x-partner-client-ip': '198.51.100.7' }) });
  assert.equal(allowed.status, 200);

  // Admin mapping requires partner_item_map.manage; partner session cannot use it.
  const partnerAdminAttempt = await f.adminHandler({ method: 'GET', path: '/api/v1/admin/partner-item-map',
    headers: f.sessionHeaders(f.partnerA) });
  assert.equal(partnerAdminAttempt.status, 403);

  // Webhook configured for expired events only.
  const configured = await f.partnerHandler({ method: 'PATCH', path: '/api/v1/partner/webhook',
    headers: f.sessionHeaders(f.partnerA), body: {
      url: 'https://hooks.example.test/expired', events: ['inbound.expired'], isActive: true
    }, now: () => new Date(NOW) });
  assert.equal(configured.status, 200);

  const fullKey = await f.createKey(f.partnerA,
    { label: 'طلبات كاملة', scopes: ['inbound:read', 'inbound:decide'] });
  const created = await f.partnerHandler({ method: 'POST', path: '/api/v1/partner/external-inbox',
    headers: f.bearer(fullKey.body.plaintext), body: {
      externalRef: 'EXT-EXPIRE', lines: [{ externalCode: 'SEED-BARCODE-1', quantity: '1' }]
    }, now: () => new Date(NOW) });
  assert.equal(created.status, 201);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM partner_webhook_deliveries WHERE event_type='inbound.requested'").get().n, 0);

  const afterExpiry = new Date(Date.parse(NOW) + 25 * 3600 * 1000).toISOString();
  const late = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/inbox/' + created.body.request.id + '/decision',
    headers: f.bearer(fullKey.body.plaintext, { 'idempotency-key': 'late-expiry-key-12345' }),
    body: { decision: 'accept' }, now: () => new Date(afterExpiry) });
  assert.equal(late.status, 409);
  assert.equal(late.body.error, 'REQUEST_EXPIRED');
  assert.equal(f.db.prepare('SELECT status FROM partner_inbound_requests WHERE id=?')
    .get(created.body.request.id).status, 'expired');
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM partner_webhook_deliveries WHERE event_type='inbound.expired'").get().n, 1);
});
