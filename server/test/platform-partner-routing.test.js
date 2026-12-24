import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createPartnerHttpHandlers } from '../src/platform/partner/http-partner.js';
import { createTreatmentRequestsHttpHandlers } from '../src/platform/treatment-requests/http-treatment-requests.js';
import { createOrder, createCustomer, acceptOrder, rejectOrder } from '../src/platform/orders/service.js';
import { linkCustomerAccount } from '../src/platform/customers/accounts.js';
import { createCatalogProduct, setGlobalProductPrice } from '../src/platform/catalog/service.js';
import { createTreatmentRequest } from '../src/platform/treatment-requests/service.js';
import { PARTNER_RETURN_BADGES } from '../src/platform/partner/badges.js';

const ORIGIN = 'https://pharmacy.example.test';
const NOW = '2026-12-23T10:00:00.000Z';
let seq = 0;
function key() { return 'partner-p2-key-' + (++seq) + '-' + randomUUID().slice(0, 8); }

function session(db, userId) {
  return createSession(db, { userId, now: new Date().toISOString() });
}

function headers(token, csrfToken, extra = {}) {
  return { cookie: 'pharmacy_session=' + token, origin: ORIGIN,
    'x-csrf-token': csrfToken, 'idempotency-key': key(), ...extra };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mph-partner-p2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'routing.sqlite');
  migrateDatabase({ dbPath });
  const platform = bootstrapPlatform({ dbPath, ownerName: 'مالك', ownerEmail: 'owner@example.test', now: NOW });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const { branchId, userId: ownerId } = platform;
  const ownerSession = session(db, ownerId);

  const product = createCatalogProduct(db, { actorUserId: ownerId, branchId,
    sku: 'P2-MED-1', name: 'باراسيتامول 500 ملغ', baseUnitId: 'unit-tablet',
    trackingPolicy: 'not_tracked', now: NOW });
  setGlobalProductPrice(db, { actorUserId: ownerId, branchId, productId: product.id,
    productUnitId: product.baseProductUnitId, currencyCode: 'YER', amountMinor: '3500',
    effectiveAt: NOW, now: NOW });

  const customer = createCustomer(db, { actorUserId: ownerId, branchId,
    displayName: 'مريض سرّي', phone: '777123456', idempotencyKey: 'p2-customer', now: NOW });
  const patientId = 'p2-patient-' + randomUUID().slice(0, 8);
  db.prepare('INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at) VALUES(?,?,?,1,?,?)')
    .run(patientId, 'مريض سرّي', '+967777123456', NOW, NOW);
  linkCustomerAccount(db, { actorUserId: ownerId, branchId, customerId: customer.id,
    userId: patientId, verificationNote: 'تحقق شخصي', now: NOW });
  const patientSession = session(db, patientId);

  // Support agent with no partner_requests.route permission.
  const agentId = 'p2-agent-' + randomUUID().slice(0, 8);
  db.prepare('INSERT INTO users(id,display_name,is_active,created_at,updated_at) VALUES(?,?,1,?,?)')
    .run(agentId, 'موظف دعم', NOW, NOW);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at,assigned_by) VALUES(?,?,?,?)')
    .run(branchId, agentId, NOW, ownerId);
  db.prepare(`INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by)
    VALUES(?,?,'role-support-agent',?,?,?)`)
    .run(randomUUID(), agentId, branchId, NOW, ownerId);
  const agentSession = session(db, agentId);

  const partnerUserId = randomUUID(), partnerProfileId = randomUUID();
  db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
    VALUES(?,?,?,?,1,?,?)`)
    .run(partnerUserId, 'صيدلية الشريك ب', '+967777777777', 'partner-p2@example.test', NOW, NOW);
  db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,
    address_text,contact_phone,form_data,created_at,updated_at,reviewed_by,reviewed_at)
    VALUES(?,?,'partner_pharmacist','approved','صيدلية الشريك ب','LIC-P2','الحي الشمالي',
      '+967777777777','{}',?,?,?,?)`)
    .run(partnerProfileId, partnerUserId, NOW, NOW, ownerId, NOW);
  const partnerSession = session(db, partnerUserId);

  const pendingUserId = randomUUID(), pendingProfileId = randomUUID();
  db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
    VALUES(?,?,?,?,1,?,?)`)
    .run(pendingUserId, 'شريك غير معتمد', '+967777777778', 'pending-p2@example.test', NOW, NOW);
  db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,
    address_text,contact_phone,form_data,created_at,updated_at)
    VALUES(?,?,'partner_pharmacist','pending','شريك غير معتمد','LIC-P3','الحي الجنوبي',
      '+967777777778','{}',?,?)`)
    .run(pendingProfileId, pendingUserId, NOW, NOW);

  const partnerHandler = createPartnerHttpHandlers(db, {
    allowedOrigins: [ORIGIN], secureCookies: false,
    clock: () => new Date(NOW), sessionClock: () => new Date(),
    onError: () => {}
  });
  const treatmentHandler = createTreatmentRequestsHttpHandlers(db, {
    allowedOrigins: [ORIGIN], secureCookies: false,
    clock: () => new Date(), storageDir: dir + '/private', publicDir: dir + '/public',
    onError: () => {}
  });

  function order(overrides = {}) {
    return createOrder(db, {
      actorUserId: ownerId, branchId, channel: 'phone', deliveryMethod: 'pickup',
      contactName: 'مريض سرّي', contactPhone: '+967777123456', deliveryNotes: 'ملاحظة داخلية سرية',
      currencyCode: 'YER',
      lines: [{ productId: product.id, productUnitId: product.baseProductUnitId,
        quantityNumerator: '2', quantityDenominator: '1' }],
      idempotencyKey: key(), now: NOW, ...overrides
    });
  }

  function treatment(overrides = {}) {
    const created = createTreatmentRequest(db, {
      userId: patientId, requestType: 'medicine_name', medicineName: 'باراسيتامول 500 ملغ',
      symptomsDescription: 'صداع شديد في الجانب الأيمن لمدة ثلاثة أيام',
      symptomDuration: '3 أيام', ageGroup: 'adult', allergies: 'حساسية من البنسلين',
      chronicConditions: 'ضغط دم مرتفع', patientNote: 'ملاحظة طبية خاصة بالمريض',
      attachment: { storageKey: 'private/medical-scan-' + randomUUID() + '.png',
        mimeType: 'image/png', sizeBytes: 2048 },
      idempotencyKey: key(), now: NOW, ...overrides
    });
    return db.prepare('SELECT * FROM treatment_requests WHERE id=?').get(created.request.id);
  }

  function addQuoteLine(requestId) {
    db.prepare(`INSERT INTO treatment_request_items(id,request_id,quote_version,line_no,product_id,
      product_unit_id,quantity_numerator,quantity_denominator,unit_price_minor,line_total_minor,
      currency_code,product_name_snapshot,sku_snapshot,requires_prescription,is_alternative,created_at)
      VALUES(?,?,1,1,?,?,2,1,3500,7000,'YER','باراسيتامول 500 ملغ','P2-MED-1',0,0,?)`)
      .run(randomUUID(), requestId, product.id, product.baseProductUnitId, NOW);
  }

  async function routeHttp(actor, body, at = NOW) {
    return partnerHandler({ method: 'POST', path: '/api/v1/partner/route',
      headers: headers(actor.token, actor.csrfToken), body,
      now: () => new Date(at) });
  }

  return {
    db, dir, branchId, ownerId, patientId, product, partnerProfileId, pendingProfileId,
    owner: ownerSession, patient: patientSession, agent: agentSession, partner: partnerSession,
    partnerHandler, treatmentHandler, order, treatment, addQuoteLine, routeHttp
  };
}

test('P2 migration extends the unified inbox without adding order or treatment statuses', async t => {
  const f = fixture(t);
  const { db } = f;
  assert.equal(db.prepare("SELECT count(*) AS n FROM schema_migrations WHERE version='0034_partner_routing.sql'").get().n, 1);
  assert.deepEqual(db.prepare("SELECT code FROM permissions WHERE code='partner_requests.route'").all().map(r => r.code),
    ['partner_requests.route']);
  assert.ok(db.prepare("SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.code='owner' AND rp.permission_id='partner-requests-route'").get(), 'owner has partner_requests.route');
  const trSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='treatment_requests'").get().sql;
  assert.match(trSql.replace(/\s+/g, ' '), /'submitted','under_review','needs_info','quoted','approved', 'converted_to_order','rejected','cancelled'/);
  assert.equal((trSql.match(/CHECK\s*\(status IN/g) || []).length, 1, 'one status CHECK on treatment_requests');
  const orderSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='orders'").get().sql;
  assert.equal((orderSql.match(/CHECK\s*\(status IN/g) || []).length, 1, 'one status CHECK on orders');
  const check = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='partner_inbound_requests'").get().sql;
  assert.match(check, /'wholesale_exchange','customer_order','treatment_request'/);
  const eventsCheck = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='treatment_request_events'").get().sql;
  assert.match(eventsCheck, /'partner_routed','partner_returned'/);
  assert.throws(() => db.prepare(`INSERT INTO partner_inbound_requests
    (id,partner_profile_id,source_type,items_json,currency_code,created_at,expires_at)
    VALUES('bad','${f.partnerProfileId}','unknown','[]','YER','${NOW}','2026-12-24T10:00:00.000Z')`).run(),
    /CHECK constraint/);
});

test('admin dashboard routes a customer order into the unified partner inbox with permission gate', async t => {
  const f = fixture(t);
  const order = f.order();
  const queue = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/routing-queue',
    headers: headers(f.owner.token, f.owner.csrfToken), now: () => new Date(NOW) });
  assert.equal(queue.status, 200, JSON.stringify(queue.body));
  assert.equal(queue.body.orders.length, 1);
  assert.equal(queue.body.orders[0].orderNumber, order.orderNumber);
  assert.ok(queue.body.partners.some(p => p.profileId === f.partnerProfileId));

  const denied = await f.routeHttp(f.agent, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));

  const unapproved = await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.pendingProfileId });
  assert.equal(unapproved.status, 404, JSON.stringify(unapproved.body));

  const routed = await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId });
  assert.equal(routed.status, 201, JSON.stringify(routed.body));
  const inbox = routed.body.request;
  assert.equal(inbox.sourceType, 'customer_order');
  assert.equal(inbox.sourceLabel, 'طلب عميل');
  assert.equal(inbox.sourceRef, order.orderNumber);
  assert.equal(inbox.sourceInternalId, order.id);
  assert.equal(inbox.sourceBranchId, f.branchId);
  assert.equal(inbox.senderProfileId, null);
  assert.equal(inbox.status, 'pending');
  assert.equal(Date.parse(inbox.expiresAt) - Date.parse(inbox.createdAt), 4 * 60 * 60 * 1000);
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].name, 'باراسيتامول 500 ملغ');
  // No customer identity, contact details or internal delivery notes.
  assert.equal(JSON.stringify(inbox).includes('مريض سرّي'), false);
  assert.equal(JSON.stringify(inbox).includes('ملاحظة داخلية سرية'), false);

  const partnerInbox = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: headers(f.partner.token, f.partner.csrfToken), now: () => new Date(NOW) });
  assert.equal(partnerInbox.status, 200, JSON.stringify(partnerInbox.body));
  assert.equal(partnerInbox.body.rows.length, 1);
  assert.equal(partnerInbox.body.rows[0].sourceLabel, 'طلب عميل');
  assert.equal(partnerInbox.body.counts.pending, 1);

  // Partner cannot call the admin routing endpoint.
  const partnerRoutes = await f.routeHttp(f.partner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId });
  assert.equal(partnerRoutes.status, 403, JSON.stringify(partnerRoutes.body));

  // Original order status is untouched; routing is recorded via append-only events and audit.
  assert.equal(f.db.prepare('SELECT status,partner_routed_profile_id,partner_return_badge FROM orders WHERE id=?').get(order.id).status, 'under_review');
  assert.equal(f.db.prepare('SELECT event_type FROM order_events WHERE order_id=? ORDER BY rowid').all(order.id).map(r => r.event_type).join(','), 'submitted,under_review,partner_routed');
});

test('treatment request requires explicit patient consent and discloses only minimal medication or price-book lines', async t => {
  const f = fixture(t);
  const request = f.treatment();
  const partner = f.partner;
  const routeBody = { sourceType: 'treatment_request', sourceId: request.id,
    partnerProfileId: f.partnerProfileId, consentGranted: true };

  // No consent: blocked even if staff claims consentGranted.
  const blocked = await f.routeHttp(f.owner, routeBody);
  assert.equal(blocked.status, 403, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error, 'PATIENT_CONSENT_REQUIRED');

  // Patient grants explicit consent via customer endpoint.
  const consent = await f.treatmentHandler({ method: 'POST',
    path: '/api/v1/customer/treatment-requests/' + request.id + '/partner-consent',
    headers: headers(f.patient.token, f.patient.csrfToken), body: { consent: true } });
  assert.equal(consent.status, 200, JSON.stringify(consent.body));
  assert.equal(consent.body.partnerShareConsent, true);
  assert.ok(consent.body.partnerShareConsentAt);

  // Missing consentGranted flag on the admin call is still blocked.
  const missingFlag = await f.routeHttp(f.owner, { ...routeBody, consentGranted: false });
  assert.equal(missingFlag.status, 403, JSON.stringify(missingFlag.body));

  const routed = await f.routeHttp(f.owner, routeBody);
  assert.equal(routed.status, 201, JSON.stringify(routed.body));
  const inbox = routed.body.request;
  assert.equal(inbox.sourceType, 'treatment_request');
  assert.equal(inbox.sourceLabel, 'طلب علاج');
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].kind, 'medicine_name');
  assert.equal(inbox.items[0].name, 'باراسيتامول 500 ملغ');

  // Sensitivity guard: none of the clinical fields or image attachment reach the partner inbox or audit.
  const sensitive = ['صداع شديد', 'البنسلين', 'ضغط دم مرتفع', 'ملاحظة طبية خاصة',
    'private/medical-scan-', 'symptomsDescription', 'allergies', 'chronicConditions', 'patientNote',
    'attachment_storage_key', 'مريض سرّي'];
  const inboxJson = JSON.stringify((await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: headers(partner.token, partner.csrfToken), now: () => new Date(NOW), query: { status: 'all' } })).body);
  const auditJson = JSON.stringify(f.db.prepare("SELECT * FROM audit_logs WHERE action LIKE 'partner.%'").all());
  for (const term of sensitive) {
    assert.equal(inboxJson.includes(term), false, 'partner inbox leaked ' + term);
    assert.equal(auditJson.includes(term), false, 'audit log leaked ' + term);
  }
  assert.equal(f.db.prepare('SELECT status FROM treatment_requests WHERE id=?').get(request.id).status, 'submitted');
  assert.deepEqual(f.db.prepare('SELECT event_type FROM treatment_request_events WHERE request_id=? ORDER BY rowid').all(request.id).map(r => r.event_type),
    ['submitted', 'partner_routed']);
  // Consent can be revoked by the patient, blocking future external sharing.
  const revoked = await f.treatmentHandler({ method: 'POST',
    path: '/api/v1/customer/treatment-requests/' + request.id + '/partner-consent',
    headers: headers(f.patient.token, f.patient.csrfToken), body: { consent: false } });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.partnerShareConsent, false);
});

test('quoted treatment request shares only price-book lines, and symptom-only requests cannot be routed', async t => {
  const f = fixture(t);
  const symptomOnly = f.treatment({ requestType: 'symptom_consultation', medicineName: null });
  const consent1 = await f.treatmentHandler({ method: 'POST',
    path: '/api/v1/customer/treatment-requests/' + symptomOnly.id + '/partner-consent',
    headers: headers(f.patient.token, f.patient.csrfToken), body: { consent: true } });
  assert.equal(consent1.status, 200);
  const blocked = await f.routeHttp(f.owner, { sourceType: 'treatment_request', sourceId: symptomOnly.id,
    partnerProfileId: f.partnerProfileId, consentGranted: true });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error, 'MINIMAL_DISCLOSURE_REQUIRED');

  const request = f.treatment();
  f.addQuoteLine(request.id);
  const consent2 = await f.treatmentHandler({ method: 'POST',
    path: '/api/v1/customer/treatment-requests/' + request.id + '/partner-consent',
    headers: headers(f.patient.token, f.patient.csrfToken), body: { consent: true } });
  assert.equal(consent2.status, 200);
  const routed = await f.routeHttp(f.owner, { sourceType: 'treatment_request', sourceId: request.id,
    partnerProfileId: f.partnerProfileId, consentGranted: true });
  assert.equal(routed.status, 201, JSON.stringify(routed.body));
  assert.equal(routed.body.request.items.length, 2);
  assert.equal(routed.body.request.items.filter(i => i.kind === 'price_book_line').length, 1);
  assert.equal(routed.body.request.items.find(i => i.kind === 'price_book_line').unitPriceMinor, '3500');
  assert.equal(JSON.stringify(routed.body).includes('حساسية'), false);
});

test('partner rejection with 8-500 char reason returns order and treatment request to internal queue in one transaction', async t => {
  const f = fixture(t);
  const order = f.order();
  const treatmentRow = f.treatment();
  const consent = await f.treatmentHandler({ method: 'POST',
    path: '/api/v1/customer/treatment-requests/' + treatmentRow.id + '/partner-consent',
    headers: headers(f.patient.token, f.patient.csrfToken), body: { consent: true } });
  assert.equal(consent.status, 200);

  const routedOrder = (await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId })).body.request;
  const routedTreatment = (await f.routeHttp(f.owner, { sourceType: 'treatment_request', sourceId: treatmentRow.id,
    partnerProfileId: f.partnerProfileId, consentGranted: true })).body.request;

  const decision = (id, reason) => f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/inbox/' + id + '/decision',
    headers: headers(f.partner.token, f.partner.csrfToken),
    body: { decision: 'reject', reason }, now: () => new Date(NOW) });

  // Reason boundaries enforced.
  assert.equal((await decision(routedOrder.id, 'قصير')).status, 400);
  assert.equal((await decision(routedOrder.id, 'x'.repeat(501))).status, 400);

  const rejectedOrder = await decision(routedOrder.id, 'الصنف غير متوفر لدينا هذا الأسبوع');
  assert.equal(rejectedOrder.status, 200, JSON.stringify(rejectedOrder.body));
  assert.equal(rejectedOrder.body.request.status, 'rejected');
  assert.equal(rejectedOrder.body.request.returnBadge, PARTNER_RETURN_BADGES.partner_rejected);
  assert.equal(rejectedOrder.body.request.reassignedTo, 'internal_pharmacist');
  assert.ok(rejectedOrder.body.request.reassignedAt);

  const rejectedTreatment = await decision(routedTreatment.id, 'لا تتوفر لدينا تسعيرة لهذا الدواء');
  assert.equal(rejectedTreatment.status, 200, JSON.stringify(rejectedTreatment.body));
  assert.equal(rejectedTreatment.body.request.returnBadge, PARTNER_RETURN_BADGES.partner_rejected);

  const orderRow = f.db.prepare('SELECT status,partner_routed_profile_id,partner_return_badge FROM orders WHERE id=?').get(order.id);
  assert.equal(orderRow.status, 'under_review');
  assert.equal(orderRow.partner_routed_profile_id, null);
  assert.equal(orderRow.partner_return_badge, 'partner_rejected');
  const treatmentDb = f.db.prepare('SELECT status,partner_routed_profile_id,partner_return_badge FROM treatment_requests WHERE id=?').get(treatmentRow.id);
  assert.equal(treatmentDb.status, 'submitted');
  assert.equal(treatmentDb.partner_routed_profile_id, null);
  assert.equal(treatmentDb.partner_return_badge, 'partner_rejected');

  assert.deepEqual(f.db.prepare('SELECT event_type FROM order_events WHERE order_id=? ORDER BY rowid').all(order.id).map(r => r.event_type),
    ['submitted', 'under_review', 'partner_routed', 'partner_returned']);
  assert.deepEqual(f.db.prepare('SELECT event_type FROM treatment_request_events WHERE request_id=? ORDER BY rowid').all(treatmentRow.id).map(r => r.event_type),
    ['submitted', 'partner_routed', 'partner_returned']);
  const reassignAudits = f.db.prepare("SELECT entity_type,entity_id FROM audit_logs WHERE action='partner.inbound.reassigned' ORDER BY rowid").all();
  assert.equal(reassignAudits.length, 2);
  assert.deepEqual(reassignAudits.map(r => r.entity_type).sort(), ['customer_order', 'treatment_request']);

  // Internal pharmacist queues show the exact badge on order and treatment request.
  const queue = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/routing-queue',
    headers: headers(f.owner.token, f.owner.csrfToken), now: () => new Date(NOW) });
  assert.equal(queue.body.orders[0].partnerReturnBadge, 'حوّل من شريك رفض');
  assert.equal(queue.body.treatments.find(r => r.id === treatmentRow.id).partnerReturnBadge, 'حوّل من شريك رفض');
  const staffTreatments = await f.treatmentHandler({ method: 'GET', path: '/api/v1/treatment-requests',
    headers: headers(f.owner.token, f.owner.csrfToken) });
  assert.equal(staffTreatments.status, 200);
  assert.equal(staffTreatments.body.requests.find(r => r.id === treatmentRow.id).partnerReturnBadge, 'حوّل من شريك رفض');
  const workspaceOrders = f.db.prepare('SELECT partner_return_badge FROM orders WHERE id=?').get(order.id);
  assert.equal(workspaceOrders.partner_return_badge, 'partner_rejected');

  // Returned request can be re-routed to another partner with no lost event history.
  const rerouted = await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId });
  assert.equal(rerouted.status, 201, JSON.stringify(rerouted.body));
  assert.equal(rerouted.body.request.returnBadge, null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM order_events WHERE order_id=? AND event_type=\'partner_returned\'').get(order.id).n, 1);
});

test('fixed 4h lazy timeout reassigns with no-response badge on read and decision', async t => {
  const f = fixture(t);
  const order = f.order();
  const treatmentRow = f.treatment();
  const consent = await f.treatmentHandler({ method: 'POST',
    path: '/api/v1/customer/treatment-requests/' + treatmentRow.id + '/partner-consent',
    headers: headers(f.patient.token, f.patient.csrfToken), body: { consent: true } });
  assert.equal(consent.status, 200);
  const routedOrder = (await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId })).body.request;
  const routedTreatment = (await f.routeHttp(f.owner, { sourceType: 'treatment_request', sourceId: treatmentRow.id,
    partnerProfileId: f.partnerProfileId, consentGranted: true })).body.request;
  assert.equal(routedOrder.expiresAt, '2026-12-23T14:00:00.000Z');
  assert.equal(routedTreatment.expiresAt, '2026-12-23T14:00:00.000Z');

  // One second before expiry: still pending, no reassignment.
  const before = '2026-12-23T13:59:59.000Z';
  const inboxBefore = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: headers(f.partner.token, f.partner.csrfToken), now: () => new Date(before) });
  assert.equal(inboxBefore.body.counts.pending, 2);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='partner.inbound.reassigned'").get().n, 0);

  // At 4h, a decision attempts to accept a stale order: lazy expiry fires first.
  const late = '2026-12-23T14:00:00.000Z';
  const lateDecision = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/inbox/' + routedOrder.id + '/decision',
    headers: headers(f.partner.token, f.partner.csrfToken),
    body: { decision: 'accept' }, now: () => new Date(late) });
  assert.equal(lateDecision.status, 409, JSON.stringify(lateDecision.body));
  assert.equal(lateDecision.body.error, 'REQUEST_EXPIRED');

  // Reading the inbox lazily expires the treatment request as well.
  const inboxAfter = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: headers(f.partner.token, f.partner.csrfToken), now: () => new Date(late), query: { status: 'expired' } });
  assert.equal(inboxAfter.body.rows.length, 2);
  assert.equal(inboxAfter.body.rows.every(r => r.returnBadge === PARTNER_RETURN_BADGES.partner_no_response), true);
  assert.equal(f.db.prepare('SELECT partner_return_badge FROM orders WHERE id=?').get(order.id).partner_return_badge, 'partner_no_response');
  assert.equal(f.db.prepare('SELECT partner_return_badge FROM treatment_requests WHERE id=?').get(treatmentRow.id).partner_return_badge, 'partner_no_response');
  const staffAfter = await f.treatmentHandler({ method: 'GET', path: '/api/v1/treatment-requests',
    headers: headers(f.owner.token, f.owner.csrfToken) });
  assert.equal(staffAfter.body.requests.find(r => r.id === treatmentRow.id).partnerReturnBadge, 'حوّل من شريك لم يرد');
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='partner.inbound.reassigned'").get().n, 2);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='partner.inbound.expired'").get().n, 2);
  assert.deepEqual(f.db.prepare('SELECT event_type FROM order_events WHERE order_id=? ORDER BY rowid').all(order.id).map(r => r.event_type),
    ['submitted', 'under_review', 'partner_routed', 'partner_returned']);
  assert.deepEqual(f.db.prepare('SELECT event_type FROM treatment_request_events WHERE request_id=? ORDER BY rowid').all(treatmentRow.id).map(r => r.event_type),
    ['submitted', 'partner_routed', 'partner_returned']);

  // Internal queue exposes the exact no-response badge.
  const queue = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/routing-queue',
    headers: headers(f.owner.token, f.owner.csrfToken), now: () => new Date(late) });
  assert.equal(queue.body.orders[0].partnerReturnBadge, 'حوّل من شريك لم يرد');
  assert.equal(queue.body.treatments[0].partnerReturnBadge, 'حوّل من شريك لم يرد');
});

test('P2 migration preserves P1 exchange rows and append-only event sequence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mph-p2-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const migrations = join(process.cwd(), 'migrations');
  const prior = join(dir, 'prior'); mkdirSync(prior, { recursive: true });
  const dbPath = join(dir, 'upgrade.sqlite');
  const files = readdirSync(migrations).filter(name => /^\d{4}_/.test(name) && !name.startsWith('0034_') && !name.startsWith('0035_'));
  for (const file of files) copyFileSync(join(migrations, file), join(prior, file));
  // Copy prior migrations into the workspace migrations dir temporarily? No: use custom migrationsDir.
  migrateDatabase({ dbPath, migrationsDir: prior });
  const platform = bootstrapPlatform({ dbPath, ownerName: 'مالك قديم', ownerEmail: 'legacy@example.test', now: NOW });
  let db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  const partnerId = randomUUID(), partnerUserId = randomUUID();
  db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
    VALUES(?,?,?,?,1,?,?)`).run(partnerUserId, 'شريك قديم', '+967777777799', 'legacy-p@example.test', NOW, NOW);
  db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,
    address_text,contact_phone,form_data,created_at,updated_at,reviewed_by,reviewed_at)
    VALUES(?,?,'partner_pharmacist','approved','صيدلية قديمة','LIC-OLD','حي قديم','+967777777799','{}',?,?,?,?)`)
    .run(partnerId, partnerUserId, NOW, NOW, platform.userId, NOW);
  const senderId = randomUUID(), senderUserId = randomUUID();
  db.prepare(`INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at)
    VALUES(?,?,?,?,1,?,?)`).run(senderUserId, 'شريك قديم مرسل', '+967777777798', 'legacy-s@example.test', NOW, NOW);
  db.prepare(`INSERT INTO entity_profiles(id,user_id,category_code,status,business_name,license_number,
    address_text,contact_phone,form_data,created_at,updated_at,reviewed_by,reviewed_at)
    VALUES(?,?,'partner_pharmacist','approved','صيدلية مرسلة قديمة','LIC-OLD2','حي قديم 2','+967777777798','{}',?,?,?,?)`)
    .run(senderId, senderUserId, NOW, NOW, platform.userId, NOW);
  const inboxId = randomUUID();
  db.prepare(`INSERT INTO partner_inbound_requests(id,partner_profile_id,sender_partner_profile_id,
    source_type,source_ref,items_json,currency_code,status,created_at,expires_at)
    VALUES(?,?,?,'wholesale_exchange','REF-OLD','[]','YER','pending',?,?)`)
    .run(inboxId, partnerId, senderId, NOW, '2026-12-24T10:00:00.000Z');
  const trId = randomUUID(), trCustomerId = randomUUID();
  db.prepare(`INSERT INTO customers(id,display_name,phone_display,phone_normalized,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run(trCustomerId, 'مريض قديم', '777000001', '+967777000001', platform.userId, NOW, NOW);
  db.prepare(`INSERT INTO treatment_requests(id,branch_id,customer_id,request_type,status,medicine_name,
    created_by,created_at,updated_at) VALUES(?,?,?,'medicine_name','submitted','دواء قديم',?,?,?)`)
    .run(trId, platform.branchId, trCustomerId, platform.userId, NOW, NOW);
  db.prepare(`INSERT INTO treatment_request_events(id,request_id,actor_user_id,event_type,occurred_at)
    VALUES(?,?,?,'submitted',?)`).run(randomUUID(), trId, platform.userId, NOW);
  db.close();

  const upgraded = migrateDatabase({ dbPath });
  assert.deepEqual(upgraded.applied, ['0034_partner_routing.sql', '0035_partner_integration.sql']);
  db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare('SELECT * FROM partner_inbound_requests WHERE id=?').get(inboxId);
    assert.equal(row.source_type, 'wholesale_exchange');
    assert.equal(row.status, 'pending');
    assert.equal(row.return_badge, null);
    assert.throws(() => db.prepare('UPDATE partner_inbound_requests SET source_type=\'customer_order\' WHERE id=?').run(inboxId),
      /partner inbound request identity is immutable/);
    assert.throws(() => db.prepare('DELETE FROM partner_inbound_requests WHERE id=?').run(inboxId),
      /cannot be deleted/);
    assert.equal(db.prepare('SELECT event_type FROM treatment_request_events WHERE request_id=?').get(trId).event_type, 'submitted');
    assert.throws(() => db.prepare('DELETE FROM treatment_request_events WHERE request_id=?').run(trId), /cannot be deleted/);
  } finally { db.close(); }
});

test('staff dashboards expose the partner routing action, permission gate and return badges', async () => {
  const root = process.cwd();
  const read = (relative) => {
    return readFileSync(join(root, relative), 'utf8');
  };
  const operationsHtml = read('public/operations.html');
  const operationsJs = read('public/operations.js');
  const operationsCss = read('public/operations.css');
  const treatmentReviewJs = read('public/treatment-review.js');
  const entityPortal = read('../web/src/management/EntityPortal.tsx');
  assert.match(operationsHtml, /id="partner-routing"/);
  assert.match(operationsHtml, /id="partner-route-dialog"/);
  assert.match(operationsJs, /permissions\.includes\('partner_requests\.route'\)/);
  assert.match(operationsJs, /\/partner\/routing-queue/);
  assert.match(operationsJs, /\/partner\/route/);
  assert.match(operationsJs, /partnerReturnBadge/);
  assert.match(operationsCss, /\.partner-return-badge/);
  assert.match(treatmentReviewJs, /canRoutePartner/);
  assert.match(treatmentReviewJs, /partnerReturnBadge/);
  assert.match(treatmentReviewJs, /\/partner\/route/);
  assert.match(entityPortal, /entity-partner-inbound/);
  assert.match(entityPortal, /entity-partner-catalog/);
  assert.match(entityPortal, /entity-partner-purchasing/);
  assert.match(entityPortal, /useUnsavedGuard/);
  assert.match(entityPortal, /ui\/dialog/);
});

test('internal accept and reject wait for a pending partner decision before proceeding', async t => {
  const f = fixture(t);
  const { db, branchId, ownerId } = f;
  const order = f.order();
  const routed = (await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: order.id,
    partnerProfileId: f.partnerProfileId })).body.request;
  assert.equal(routed.status, 'pending');
  const pendingDecision = err => err && err.code === 'PARTNER_DECISION_PENDING';
  assert.throws(() => acceptOrder(db, { actorUserId: ownerId, branchId, orderId: order.id,
    idempotencyKey: key(), now: NOW }), pendingDecision, 'accept waits for the partner');
  assert.throws(() => rejectOrder(db, { actorUserId: ownerId, branchId, orderId: order.id,
    reason: 'رفض داخلي أثناء انتظار الشريك', idempotencyKey: key(), now: NOW }),
    pendingDecision, 'reject waits for the partner too');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(order.id).status, 'under_review');
  assert.equal(db.prepare(`SELECT count(*) n FROM order_events
    WHERE order_id=? AND event_type IN ('accepted','rejected')`).get(order.id).n, 0,
    'no internal decision leaked into the order timeline');

  // The partner answers (reject) — the routing guard lifts immediately.
  const decision = await f.partnerHandler({ method: 'POST',
    path: '/api/v1/partner/inbox/' + routed.id + '/decision',
    headers: headers(f.partner.token, f.partner.csrfToken),
    body: { decision: 'reject', reason: 'الصنف غير متوفر لدينا' } });
  assert.equal(decision.status, 200, JSON.stringify(decision.body));
  let acceptError = null;
  try {
    acceptOrder(db, { actorUserId: ownerId, branchId, orderId: order.id, idempotencyKey: key(), now: NOW });
  } catch (err) { acceptError = err; }
  assert.ok(acceptError, 'accept proceeds past the routing guard (the fixture has no stock to reserve)');
  assert.notEqual(acceptError.code, 'PARTNER_DECISION_PENDING');
  const rejected = rejectOrder(db, { actorUserId: ownerId, branchId, orderId: order.id,
    reason: 'تم الرفض بعد رد الشريك', idempotencyKey: key(), now: NOW });
  assert.equal(rejected.status, 'rejected');
});

test('expiry never stamps a return badge on a closed order while open orders keep theirs', async t => {
  const f = fixture(t);
  const { db } = f;
  const openOrder = f.order();
  const closedOrder = f.order();
  await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: openOrder.id,
    partnerProfileId: f.partnerProfileId });
  await f.routeHttp(f.owner, { sourceType: 'customer_order', sourceId: closedOrder.id,
    partnerProfileId: f.partnerProfileId });
  // Walk the second order to a closed state through legal transitions only
  // (the guard rejects same-status updates, so start at `accepted`).
  for (const status of ['accepted', 'preparing', 'ready', 'dispatched', 'delivered'])
    db.prepare('UPDATE orders SET status=? WHERE id=?').run(status, closedOrder.id);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(closedOrder.id).status, 'delivered');

  const late = '2026-12-23T16:00:00.000Z';
  const inbox = await f.partnerHandler({ method: 'GET', path: '/api/v1/partner/inbox',
    headers: headers(f.partner.token, f.partner.csrfToken), now: () => new Date(late),
    query: { status: 'expired' } });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  assert.equal(inbox.body.rows.length, 2, 'both routes lazily expired');

  assert.equal(db.prepare('SELECT partner_return_badge FROM orders WHERE id=?')
    .get(openOrder.id).partner_return_badge, 'partner_no_response');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(openOrder.id).status,
    'under_review', 'open order stays in the internal flow with its badge');
  assert.equal(db.prepare('SELECT partner_return_badge FROM orders WHERE id=?')
    .get(closedOrder.id).partner_return_badge, null, 'closed order keeps a clean badge');
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(closedOrder.id).status,
    'delivered', 'closed status untouched by the expiry');
  assert.equal(db.prepare(`SELECT count(*) n FROM order_events
    WHERE order_id=? AND event_type='partner_returned'`).get(closedOrder.id).n, 0,
    'no return event on the closed order');
  assert.equal(db.prepare(`SELECT count(*) n FROM order_events
    WHERE order_id=? AND event_type='partner_returned'`).get(openOrder.id).n, 1);
  assert.equal(db.prepare(`SELECT count(*) n FROM audit_logs
    WHERE action='partner.inbound.reassigned'`).get().n, 1,
    'only the open order produced a reassignment audit');
});
