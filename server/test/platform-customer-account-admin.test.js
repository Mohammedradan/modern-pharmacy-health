import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { createCustomer, createCustomerAddress } from '../src/platform/orders/service.js';
import { createIdentityHttpHandlers } from '../src/platform/identity/http-identity.js';
import { createPlatformApiHandler } from '../src/platform/services/dispatcher.js';

const now = '2026-12-13T00:00:00.000Z';
const origin = 'https://pharmacy.example.test';
const root = new URL('../public/', import.meta.url);
const read = name => readFileSync(fileURLToPath(new URL(name, root)), 'utf8');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'customer-account-admin-'));
  const dbPath = join(dir, 'admin.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const session = createSession(db, { userId: boot.userId, now });
  const headers = { origin, cookie: '__Host-pharmacy_session=' + session.token, 'x-csrf-token': session.csrfToken };
  const identity = createIdentityHttpHandlers(db, { allowedOrigins: [origin], clock: () => new Date(now) });
  return { db, ...boot, headers, identity };
}

test('customer directory loads without customer id and returns branch-scoped KPI data', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'عميل الاختبار', phone: '777123901',
    idempotencyKey: 'customer-admin-directory-1', now
  });
  db.prepare('UPDATE customers SET email=? WHERE id=?').run('customer@example.test', customer.id);

  const result = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers`, headers,
    query: { limit: '50' }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.customers.length, 1);
  assert.equal(result.body.customers[0].id, customer.id);
  assert.equal(result.body.customers[0].email, 'customer@example.test');
  assert.equal(result.body.stats.total, 1);
  assert.equal(result.body.stats.pending, 1);

  const byEmail = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers`, headers,
    query: { search: 'customer@example.test', limit: '50' }
  });
  assert.equal(byEmail.status, 200);
  assert.equal(byEmail.body.customers.length, 1);
});

test('customer detail endpoint returns only selected-branch addresses and orders under server RBAC', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'عميل التفاصيل', phone: '777123902',
    idempotencyKey: 'customer-admin-detail-1', now
  });
  createCustomerAddress(db, {
    actorUserId: userId, branchId, customerId: customer.id, contactName: 'عميل التفاصيل',
    contactPhone: '777123902', addressText: 'صنعاء - حي الاختبار',
    idempotencyKey: 'customer-admin-address-1', now
  });

  const detail = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers/${customer.id}/details`, headers
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.customer.id, customer.id);
  assert.equal(detail.body.addresses.length, 1);
  assert.match(detail.body.addresses[0].addressText, /حي الاختبار/);
  assert.deepEqual(detail.body.orders, []);

  const anonymous = await identity({
    method: 'GET', path: `/api/v1/branches/${branchId}/customers/${customer.id}/details`, headers: {}
  });
  assert.equal(anonymous.status, 401);
});

test('customer details expose recent invoices only with both directory and invoice permissions', async t => {
  const { db, userId, branchId, identity, headers } = fixture(t);
  const customer = createCustomer(db, {
    actorUserId: userId, branchId, displayName: 'عميل فواتير', phone: '777123903',
    idempotencyKey: 'customer-admin-invoice-1', now
  });
  const saleId = 'sale-detail-invoice', invoiceId = 'invoice-detail-invoice';
  db.prepare(`INSERT INTO sales(id,branch_id,sale_number,source_type,customer_id,currency_code,
    currency_minor_scale,status,subtotal_minor,total_minor,created_by,created_at,updated_at,posted_by,posted_at)
    VALUES(?,?,?, 'pos', ?, 'YER',2,'posted',15000,15000,?,?,?,?,?)`)
    .run(saleId, branchId, 'SAL-DETAIL-1', customer.id, userId, now, now, userId, now);
  db.prepare(`INSERT INTO invoices(id,branch_id,invoice_number,sale_id,customer_id,currency_code,
    currency_minor_scale,status,settlement_status,subtotal_minor,discount_minor,tax_minor,total_minor,
    paid_minor,credit_minor,created_at,updated_at)
    VALUES(?,?,?,?,?, 'YER',2,'draft','unsettled',15000,0,0,15000,0,0,?,?)`)
    .run(invoiceId, branchId, 'INV-DETAIL-1', saleId, customer.id, now, now);
  const path = `/api/v1/branches/${branchId}/customers/${customer.id}/details`;
  const result = await identity({ method: 'GET', path, headers, query: { finance: '1' } });
  assert.equal(result.status, 200);
  assert.equal(result.body.invoices.length, 1);
  assert.deepEqual({ ...result.body.invoices[0] }, {
    id: invoiceId, invoiceNumber: 'INV-DETAIL-1', saleId, saleNumber: 'SAL-DETAIL-1',
    status: 'draft', settlementStatus: 'unsettled', issuedAt: now,
    totalMinor: '15000', paidMinor: '0', creditMinor: '0',
    currencyCode: 'YER', scale: 2
  });
  db.prepare("DELETE FROM role_permissions WHERE permission_id=(SELECT id FROM permissions WHERE code='finance.invoice.read')").run();
  const limited = await identity({ method: 'GET', path, headers, query: { finance: '1' } });
  assert.equal(limited.status, 200);
  assert.equal('invoices' in limited.body, false);
});

test('customer registration settings use the identity namespace instead of the storefront dispatcher path', async () => {
  const calls = [];
  const handler = createPlatformApiHandler({
    authHandler: async () => ({ status: 200 }),
    catalogHandler: async () => ({ status: 200 }),
    inventoryHandler: async () => ({ status: 200 }),
    identityHandler: async request => { calls.push('identity:' + request.path); return { status: 200, body: { handler: 'identity' } }; },
    storefrontHandler: async request => { calls.push('storefront:' + request.path); return { status: 200, body: { handler: 'storefront' } }; }
  });
  const result = await handler({ method: 'GET', path: '/api/v1/identity/customer-registration-settings' });
  assert.equal(result.body.handler, 'identity');
  assert.deepEqual(calls, ['identity:/api/v1/identity/customer-registration-settings']);
});

test('customer account page exposes the real responsive admin controls and uses the corrected settings route', () => {
  const html = read('customer-account-admin.html');
  const js = read('customer-account-admin.js');
  const registration = read('customer-registration-admin.js');
  const css = read('customer-account-admin.css');
  assert.match(html, /id="kpi-total"/);
  assert.match(html, /id="customer-detail-panel"/);
  assert.match(html, /id="export-customers"/);
  assert.match(html, /id="provision-account-dialog"/);
  assert.match(html, /id="verification-note"[^>]*minlength="8"[^>]*maxlength="500"[^>]*required/);
  assert.match(html, /id="provision-account-customer"/);
  assert.doesNotMatch(html, /ca-verification-note/);
  assert.match(js, /function openProvisionDialog\(customer\)/);
  assert.match(js, /state\.provisioningCustomer = customer/);
  assert.match(js, /noteField\.value\.trim\(\)/);
  assert.match(js, /provision-account-error/);
  assert.doesNotMatch(js, /أدخل ملاحظة تحقق حضوري لا تقل عن 8 أحرف قبل إنشاء الحساب/);
  assert.match(js, /\/details/);
  assert.match(js, /afterId/);
  assert.match(js, /UTF-8|uFEFF|\\uFEFF/);
  assert.ok(registration.includes("api.request('/identity/customer-registration-settings'"));
  assert.ok(registration.includes('Legacy /storefront/registration-settings'));
  assert.equal(registration.includes("api.request('/storefront/registration-settings'"), false);
  assert.match(css, /max-width:767px/);
  assert.match(css, /max-width:420px/);
  assert.match(css, /max-width:900px/);
});
