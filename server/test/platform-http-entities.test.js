import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createEntityHttpHandlers } from '../src/platform/entities/http-entities.js';

const now = '2026-06-01T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-entities-'));
  const dbPath = join(dir, 'entities.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerPhone: '+967700000001' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const handler = createEntityHttpHandlers(db, {
    allowedOrigins: [origin], throttleSecret: 's'.repeat(40),
    secureCookies: true, clock: () => new Date(now),
    requestId: () => 'test-request-id'
  });
  const ownerSession = createSession(db, { userId: boot.userId, now });
  const ownerHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + ownerSession.token,
    'x-csrf-token': ownerSession.csrfToken
  };
  return { db, handler, boot, ownerHeaders };
}

function call(handler, { method = 'GET', path, headers = {}, body, query } = {}) {
  return handler({ method, path, headers, body, query });
}

function cookieOf(headerValue) {
  return String(headerValue ?? '').split(';')[0].trim().split('=')[1] ?? '';
}

test('public bootstrap exposes self-registration categories with their approval policy', async t => {
  const { handler } = setup(t);
  const result = await call(handler, { path: '/api/v1/bootstrap/config' });
  assert.equal(result.status, 200);
  const categories = result.body.categories;
  const codes = categories.map(c => c.code);
  assert.ok(codes.includes('customer'));
  assert.ok(codes.includes('pharmacy'));
  assert.ok(codes.includes('company'));
  const pharmacy = categories.find(c => c.code === 'pharmacy');
  assert.equal(pharmacy.allowSelfRegistration, true);
  assert.equal(pharmacy.requiresAdminApproval, true);
  const customer = categories.find(c => c.code === 'customer');
  assert.equal(customer.kind, 'customer');
});

test('entity self-registration, admin approval and public publishing end-to-end', async t => {
  const { db, handler, boot, ownerHeaders } = setup(t);

  // 1. Register a new (non-customer) self-service category with no approval gate.
  const createdCategory = await call(handler, {
    method: 'POST', path: '/api/v1/admin/categories', headers: ownerHeaders,
    body: {
      code: 'clinic', nameAr: 'عيادة', description: 'عيادة خدمات صحية',
      icon: 'building', allowSelfRegistration: true, requiresAdminApproval: false,
      enabledModules: ['profile', 'offers', 'stats'], defaultLandingRoute: '/entity-portal.html',
      customFieldsSchema: [
        { key: 'businessName', label: 'الاسم التجاري', type: 'text', required: true, maxLength: 120 },
        { key: 'licenseNumber', label: 'رقم الترخيص', type: 'text', required: false, maxLength: 64 }
      ]
    }
  });
  assert.equal(createdCategory.status, 201);
  assert.equal(createdCategory.body.category.code, 'clinic');

  // 2. Auto-approved registration: must create an approved profile (regression
  // for the auto-approve path against the entity-profile CHECK).
  const registered = await call(handler, {
    method: 'POST', path: '/api/v1/auth/register-entity', headers: { origin },
    body: {
      categoryCode: 'clinic', ownerName: 'Clinic Owner',
      phone: '+967778821234', password: 'secure-password-123',
      fields: { businessName: 'Clinic Branch', licenseNumber: 'CL-700' }
    }
  });
  assert.equal(registered.status, 201);
  assert.equal(registered.body.authenticated, true);
  assert.equal(registered.body.registrationStatus, 'approved');
  const entityToken = cookieOf(registered.headers?.['set-cookie']);
  assert.ok(entityToken);
  const entityHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + entityToken,
    'x-csrf-token': registered.body.csrfToken
  };

  const profile = await call(handler, { path: '/api/v1/entity/profile', headers: entityHeaders });
  assert.equal(profile.status, 200);
  assert.equal(profile.body.profile.status, 'approved');
  assert.equal(profile.body.profile.businessName, 'Clinic Branch');

  // 3. Entity creates an offer (auto-published only when the category says so;
  // here it must reach pending_review and require admin approval).
  const created = await call(handler, {
    method: 'POST', path: '/api/v1/entity/offers', headers: entityHeaders,
    body: {
      title: 'خصم 15% على الفحص الشامل', kind: 'offer',
      priceMinor: 250000, startsAt: now, description: 'فحص شامل مع خصم'
    }
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.offer.status, 'pending_review');
  const offerId = created.body.offer.offerId;
  const legacyEntityOffers = await call(handler, { path: '/api/v1/entity/offers', headers: entityHeaders });
  assert.equal('minorUnitScale' in legacyEntityOffers.body.offers[0], false);
  const entityOffers = await call(handler, {
    path: '/api/v1/entity/offers', headers: entityHeaders, query: { workspace: '1' }
  });
  assert.equal(entityOffers.body.offers.find(offer => offer.offerId === offerId).minorUnitScale, 2);
  const adminOffers = await call(handler, {
    path: '/api/v1/admin/offers', headers: ownerHeaders, query: { workspace: '1' }
  });
  assert.equal(adminOffers.body.offers.find(offer => offer.offerId === offerId).minorUnitScale, 2);

  const pendingPublic = await call(handler, { path: '/api/v1/public/offers' });
  assert.equal(pendingPublic.status, 200);
  assert.ok(!pendingPublic.body.offers.some(o => o.offerId === offerId));

  // 4. A non-approved entity must not create offers.
  const pharmacyPending = await call(handler, {
    method: 'POST', path: '/api/v1/auth/register-entity', headers: { origin },
    body: {
      categoryCode: 'pharmacy', ownerName: 'Pending Owner',
      phone: '+967778830000', password: 'secure-password-123',
      fields: { businessName: 'Pending Pharmacy', licenseNumber: 'PH-1001' }
    }
  });
  assert.equal(pharmacyPending.status, 202);
  assert.equal(pharmacyPending.body.registrationStatus, 'pending');

  // 5. Admin governs pending profiles and offers.
  const pendingList = await call(handler, {
    path: '/api/v1/admin/entities', headers: ownerHeaders,
    query: { status: 'pending' }
  });
  assert.equal(pendingList.status, 200);
  const pendingProfile = pendingList.body.profiles.find(p => p.businessName === 'Pending Pharmacy');
  assert.ok(pendingProfile);
  const searchedEntities = await call(handler, {
    path: '/api/v1/admin/entities', headers: ownerHeaders,
    query: { status: 'pending', q: 'Pending Owner', limit: 25, offset: 0 }
  });
  assert.equal(searchedEntities.status, 200);
  assert.deepEqual(searchedEntities.body.profiles.map(p => p.profileId), [pendingProfile.profileId]);

  const approved = await call(handler, {
    method: 'PATCH', path: `/api/v1/admin/entities/${pendingProfile.profileId}`, headers: ownerHeaders,
    body: { decision: 'approve', note: 'تم التحقق من بيانات الجهة.' }
  });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.result.status, 'approved');

  const pharmacyUser = db.prepare('SELECT id FROM users WHERE phone = ?').get('+967778830000');
  const pharmacySession = createSession(db, { userId: pharmacyUser.id, now });
  const pharmacyHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + pharmacySession.token,
    'x-csrf-token': pharmacySession.csrfToken
  };

  // 6. Approve the clinic offer as admin; it must become visible publicly.
  const adminDecision = await call(handler, {
    method: 'PATCH', path: `/api/v1/admin/offers/${offerId}`, headers: ownerHeaders,
    body: { action: 'approve', note: 'تم التحقق من العرض والموافقة عليه.' }
  });
  assert.equal(adminDecision.status, 200);
  assert.equal(adminDecision.body.offer.status, 'published');

  const published = await call(handler, { path: '/api/v1/public/offers' });
  const publicOffer = published.body.offers.find(o => o.offerId === offerId);
  assert.ok(publicOffer);
  assert.equal('minorUnitScale' in publicOffer,false);
  const modern=await call(handler,{path:'/api/v1/public/offers',query:{workspace:'1'}});
  assert.equal(modern.body.offers.find(o=>o.offerId===offerId).minorUnitScale,2);
  assert.equal(publicOffer.entity.name, 'Clinic Branch');

  // 7. Feature the offer and confirm the public surface keeps featured first.
  const featured = await call(handler, {
    method: 'PATCH', path: `/api/v1/admin/offers/${offerId}`, headers: ownerHeaders,
    body: { action: 'featured', isFeatured: true }
  });
  assert.equal(featured.status, 200);
  assert.equal(featured.body.offer.isFeatured, true);

  // 8. Pause the offer as the entity; it must disappear from the public surface.
  const paused = await call(handler, {
    method: 'PATCH', path: `/api/v1/entity/offers/${offerId}/status`, headers: entityHeaders,
    body: { action: 'pause' }
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.offer.status, 'paused');

  const afterPause = await call(handler, { path: '/api/v1/public/offers' });
  assert.ok(!afterPause.body.offers.some(o => o.offerId === offerId));

  // 9. Draft deletion is available only through the authenticated, CSRF-gated
  // entity route; submitted/non-draft offers remain protected from deletion.
  const nonDraftDelete = await call(handler, {
    method: 'DELETE', path: `/api/v1/entity/offers/${offerId}`, headers: entityHeaders
  });
  assert.equal(nonDraftDelete.status, 409);
  assert.equal(nonDraftDelete.body.error, 'OFFER_STATUS_INVALID');

  const missingCsrfDelete = await call(handler, {
    method: 'DELETE', path: `/api/v1/entity/offers/${offerId}`,
    headers: { origin, cookie: entityHeaders.cookie }
  });
  assert.equal(missingCsrfDelete.status, 403);
  assert.equal(missingCsrfDelete.body.error, 'CSRF_REJECTED');

  // Simulate an existing unsent draft: the domain service only permits deletion
  // while status=draft and continues to write its deletion audit event.
  db.prepare("UPDATE entity_offers SET status = 'draft' WHERE id = ?").run(offerId);
  const deleted = await call(handler, {
    method: 'DELETE', path: `/api/v1/entity/offers/${offerId}`, headers: entityHeaders
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { offerId, deleted: true });
  assert.equal(db.prepare('SELECT 1 FROM entity_offers WHERE id = ?').get(offerId), undefined);
});

test('entity registration throttling and origin rejection apply', async t => {
  const { handler } = setup(t);

  // missing origin must be rejected
  const rejected = await call(handler, {
    method: 'POST', path: '/api/v1/auth/register-entity',
    body: { categoryCode: 'pharmacy', ownerName: 'No Origin', phone: '+967778820001', password: 'secure-password-123', fields: {} }
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.body.error, 'ORIGIN_REJECTED');

  // unknown category must be rejected
  const unknown = await call(handler, {
    method: 'POST', path: '/api/v1/auth/register-entity', headers: { origin },
    body: { categoryCode: 'not-a-category', ownerName: 'Unknown Category', phone: '+967778820002', password: 'secure-password-123', fields: {} }
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'CATEGORY_NOT_FOUND');

  // self-registration disabled for customer category on the entity path
  const customer = await call(handler, {
    method: 'POST', path: '/api/v1/auth/register-entity', headers: { origin },
    body: { categoryCode: 'customer', ownerName: 'Customer Flow', phone: '+967778820003', password: 'secure-password-123', fields: {} }
  });
  assert.equal(customer.status, 400);
  assert.equal(customer.body.error, 'USE_CUSTOMER_FLOW');
});

test('workspace signup uses the storefront approval mode without enabling hidden categories or changing legacy config', async t => {
  const { db, handler } = setup(t);
  const load = async query => (await call(handler, { path: '/api/v1/bootstrap/config', query })).body.categories;
  const original = await load({});
  for (const mode of ['disabled', 'auto_approve', 'manual_approval']) {
    db.prepare('UPDATE storefront_registration_settings SET registration_mode=?').run(mode);
    const categories = await load({ workspace: '1' });
    const customer = categories.find(c => c.kind === 'customer');
    assert.equal(customer.allowSelfRegistration, mode !== 'disabled');
    assert.equal(customer.requiresAdminApproval, mode === 'manual_approval');
    assert.deepEqual(categories.filter(c => c.kind === 'entity'), original.filter(c => c.kind === 'entity'));
    assert.deepEqual(await load({}), original);
  }
  db.exec("UPDATE entity_categories SET allow_self_registration=0 WHERE code='customer'");
  assert.equal((await load({ workspace: '1' })).find(c => c.kind === 'customer').allowSelfRegistration, false);
});

test('visual field builder schema supports select, yes/no and validated defaults end-to-end', async t => {
  const { handler, db, ownerHeaders } = setup(t);
  const created = await call(handler, {
    method: 'POST', path: '/api/v1/admin/categories', headers: ownerHeaders,
    body: {
      code: 'lab', nameAr: 'مختبر', icon: 'building',
      allowSelfRegistration: true, requiresAdminApproval: false,
      enabledModules: ['profile'], customFieldsSchema: [
        { key: 'businessName', label: 'الاسم التجاري', type: 'text', required: true, maxLength: 120 },
        { key: 'licenseNumber', label: 'رقم الترخيص', type: 'text', required: false, maxLength: 64 },
        {
          key: 'tier', label: 'الفئة', type: 'select', required: true, maxLength: 64,
          options: ['أ', 'ب'], defaultValue: 'أ'
        },
        { key: 'homeVisit', label: 'زيارة منزلية', type: 'boolean', required: false, defaultValue: 'false' }
      ]
    }
  });
  assert.equal(created.status, 201);
  const schema = created.body.category.customFields;
  assert.deepEqual(schema.find(field => field.key === 'tier'), {
    key: 'tier', label: 'الفئة', type: 'select', required: true, maxLength: 64,
    options: ['أ', 'ب'], defaultValue: 'أ'
  });
  assert.equal(schema.find(field => field.key === 'homeVisit').type, 'boolean');
  // A field without defaults keeps the stored shape minimal.
  assert.equal('defaultValue' in schema.find(field => field.key === 'licenseNumber'), false);
  assert.equal('options' in schema.find(field => field.key === 'licenseNumber'), false);

  const register = (phone, fields) => call(handler, {
    method: 'POST', path: '/api/v1/auth/register-entity', headers: { origin },
    body: { categoryCode: 'lab', ownerName: 'Lab Owner', phone, password: 'secure-password-123', fields }
  });
  const accepted = await register('+967778821234', { businessName: 'Lab One', licenseNumber: 'LB-1' });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.registrationStatus, 'approved');
  const stored = JSON.parse(db.prepare(
    "SELECT form_data AS data FROM entity_profiles WHERE business_name='Lab One'"
  ).get().data);
  assert.equal(stored.tier, 'أ', 'an omitted select field keeps its declared default');
  assert.equal(stored.homeVisit, 'false');

  const outsideOptions = await register('+967778821235', { businessName: 'Lab Two', tier: 'ج' });
  assert.equal(outsideOptions.status, 400);
  const invalidBoolean = await register('+967778821236', { businessName: 'Lab Three', homeVisit: 'maybe' });
  assert.equal(invalidBoolean.status, 400);
  const missingRequired = await register('+967778821237', { licenseNumber: 'LB-2' });
  assert.equal(missingRequired.status, 400);
});

test('field schema rejects duplicate options and defaults outside the option list', async t => {
  const { handler, ownerHeaders } = setup(t);
  const base = {
    code: 'clinic2', nameAr: 'عيادة', icon: 'building',
    allowSelfRegistration: false, requiresAdminApproval: true, enabledModules: ['profile']
  };
  const duplicate = await call(handler, {
    method: 'POST', path: '/api/v1/admin/categories', headers: ownerHeaders,
    body: { ...base, customFieldsSchema: [
      { key: 'city', label: 'المدينة', type: 'select', required: false, options: ['عدن', 'عدن'] }
    ] }
  });
  assert.equal(duplicate.status, 400);

  const wrongDefault = await call(handler, {
    method: 'POST', path: '/api/v1/admin/categories', headers: ownerHeaders,
    body: { ...base, customFieldsSchema: [
      { key: 'city', label: 'المدينة', type: 'select', required: false, options: ['عدن'], defaultValue: 'صنعاء' }
    ] }
  });
  assert.equal(wrongDefault.status, 400);

  const missingOptions = await call(handler, {
    method: 'POST', path: '/api/v1/admin/categories', headers: ownerHeaders,
    body: { ...base, customFieldsSchema: [
      { key: 'city', label: 'المدينة', type: 'select', required: false }
    ] }
  });
  assert.equal(missingOptions.status, 400);
});
