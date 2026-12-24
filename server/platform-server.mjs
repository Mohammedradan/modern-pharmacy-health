import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthHttpHandlers } from './src/platform/auth/http-auth.js';
import { createPlatformHttpServer } from './src/platform/runtime/http-server.js';
import { createIdentityHttpHandlers } from './src/platform/identity/http-identity.js';
import { createPlatformApiHandler } from './src/platform/services/dispatcher.js';
import { createCatalogHttpHandlers } from './src/platform/catalog/http-catalog.js';
import { createInventoryHttpHandlers } from './src/platform/inventory/http-inventory.js';
import { createOrdersHttpHandlers } from './src/platform/orders/http-orders.js';
import { createSalesHttpHandlers } from './src/platform/sales/http-sales.js';
import { createFinanceHttpHandlers } from './src/platform/finance/http-finance.js';
import { createAccountingHttpHandlers } from './src/platform/accounting/http-accounting.js';
import { createStorefrontHttpHandlers } from './src/platform/storefront/http-storefront.js';
import { createSupportHttpHandlers } from './src/platform/support/http-support.js';
import { createPrescriptionsHttpHandlers } from './src/platform/prescriptions/http-prescriptions.js';
import { createTreatmentRequestsHttpHandlers } from './src/platform/treatment-requests/http-treatment-requests.js';
import { createAdminHttpHandlers } from './src/platform/admin/http-admin.js';
import { createEntityHttpHandlers } from './src/platform/entities/http-entities.js';
import { createPartnerHttpHandlers } from './src/platform/partner/http-partner.js';
import { assertDatabaseReady } from './src/platform/runtime/readiness.js';
import { assertSafeWebhookUrl, defaultResolver } from './src/platform/partner/ssrf.js';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = resolve(process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite'));
const host = process.env.PHARMACY_PLATFORM_HOST || '127.0.0.1';
const port = Number(process.env.PHARMACY_PLATFORM_PORT || 3211);
const production = process.env.NODE_ENV === 'production';
const secureCookies = process.env.PHARMACY_SECURE_COOKIES !== 'false';
const allowedOrigins = String(process.env.PHARMACY_ALLOWED_ORIGINS || '')
  .split(',').map(value => value.trim()).filter(Boolean);
const throttleSecret = process.env.PHARMACY_AUTH_THROTTLE_SECRET || '';
const trustedProxyAddresses = String(process.env.PHARMACY_TRUSTED_PROXY_ADDRESSES || '')
  .split(',').map(value => value.trim()).filter(Boolean);

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PHARMACY_PLATFORM_PORT must be between 1 and 65535.');
if (allowedOrigins.length === 0) throw new Error('Set PHARMACY_ALLOWED_ORIGINS to an explicit comma-separated origin allowlist.');
if (throttleSecret.length < 32) throw new Error('Set PHARMACY_AUTH_THROTTLE_SECRET to a random secret of at least 32 characters.');
const webhookSecretKey = process.env.PHARMACY_WEBHOOK_SECRET_KEY || '';
if (webhookSecretKey.length < 32) throw new Error('Set PHARMACY_WEBHOOK_SECRET_KEY to a random secret of at least 32 characters.');
if (production && !secureCookies) throw new Error('Secure cookies cannot be disabled in production.');
if (!secureCookies && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Insecure development cookies are allowed only on loopback hosts.');
}

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
assertDatabaseReady(db);
const authHandler = createAuthHttpHandlers(db, {
  allowedOrigins, throttleSecret, secureCookies
});
const identityHandler = createIdentityHttpHandlers(db, { allowedOrigins, secureCookies });
const catalogHandler = createCatalogHttpHandlers(db, { allowedOrigins, secureCookies });
const inventoryHandler = createInventoryHttpHandlers(db, { allowedOrigins, secureCookies });
const ordersHandler = createOrdersHttpHandlers(db, { allowedOrigins, secureCookies,
  defaultCountryCode:process.env.PHARMACY_DEFAULT_COUNTRY_CODE || '+967' });
const salesHandler = createSalesHttpHandlers(db, { allowedOrigins, secureCookies });
const financeHandler = createFinanceHttpHandlers(db, { allowedOrigins, secureCookies });
const accountingHandler = createAccountingHttpHandlers(db, { allowedOrigins, secureCookies });
const storefrontHandler = createStorefrontHttpHandlers(db, { allowedOrigins, secureCookies });
const supportHandler = createSupportHttpHandlers(db, { allowedOrigins, secureCookies });
const prescriptionsHandler = createPrescriptionsHttpHandlers(db, { allowedOrigins, secureCookies,
  storageDir:process.env.PHARMACY_PRIVATE_FILES_DIR || join(serverDir,'data','private'),
  publicDir:join(serverDir,'public') });
const treatmentRequestsHandler = createTreatmentRequestsHttpHandlers(db, { allowedOrigins, secureCookies,
  storageDir:process.env.PHARMACY_PRIVATE_FILES_DIR || join(serverDir,'data','private'),
  publicDir:join(serverDir,'public'),defaultCountryCode:process.env.PHARMACY_DEFAULT_COUNTRY_CODE || '+967' });
const adminHandler = createAdminHttpHandlers(db, { allowedOrigins, secureCookies });
const entityHandler = createEntityHttpHandlers(db, { allowedOrigins, secureCookies, throttleSecret });
const webhookResolver = defaultResolver;
const webhookFetcher = async (url, options) => {
  await assertSafeWebhookUrl(url, { resolver: webhookResolver });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try { return await fetch(url, { ...options, redirect: 'manual', signal: controller.signal }); }
  finally { clearTimeout(timer); }
};
const partnerHandler = createPartnerHttpHandlers(db, { allowedOrigins, secureCookies,
  webhookSecretKey, webhookFetcher, webhookResolver });
const apiHandler = createPlatformApiHandler({ authHandler, catalogHandler, inventoryHandler, ordersHandler, salesHandler, financeHandler, accountingHandler, storefrontHandler, supportHandler, prescriptionsHandler, treatmentRequestsHandler, identityHandler, adminHandler, entityHandler, partnerHandler });
const server = createPlatformHttpServer({
  handler: apiHandler,
  trustedProxyAddresses,
  maxBodyBytesForPath:({method,path})=>method==='POST'&&(path==='/api/v1/customer/prescriptions'||path.includes('/treatment-requests'))?7*1024*1024:16*1024,
  logger: error => console.error('Platform HTTP request failed:', error.message)
});

server.listen(port, host, () => {
  console.log(`Platform v1 API listening on http://${host}:${server.address().port}`);
  console.log(`Database: ${dbPath}`);
  if (production) console.log('Production mode: terminate HTTPS at a trusted reverse proxy; never expose this listener directly to the public internet.');
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
