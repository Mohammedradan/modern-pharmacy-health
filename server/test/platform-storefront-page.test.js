import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/storefront.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/storefront.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../public/storefront.css', import.meta.url), 'utf8');
const enrollHtml = readFileSync(new URL('../public/enroll.html', import.meta.url), 'utf8');
const enrollScript = readFileSync(new URL('../public/enroll.js', import.meta.url), 'utf8');
const accountAdminHtml = readFileSync(new URL('../public/customer-account-admin.html', import.meta.url), 'utf8');
const homeHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const adminHtml = readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
const androidHost = readFileSync(new URL('../../android/src/com/modernpharmacy/app/MainActivity.java', import.meta.url), 'utf8');
const accountAdminScript = readFileSync(new URL('../public/customer-account-admin.js', import.meta.url), 'utf8');
const navigationScript = readFileSync(new URL('../public/navigation.js', import.meta.url), 'utf8');
const shellScript = readFileSync(new URL('../public/platform-shell.js', import.meta.url), 'utf8');

test('storefront is public, keeps customer API protected and persists guest cart', () => {
  assert.match(html, /href="\/storefront\.css\?v=20261220c"/);
  assert.match(html, /src="\/storefront\.js"/);
  assert.doesNotMatch(html, /id="login-form"/);
  assert.match(html, /id="submit-order"/);
  assert.match(script, /from '\.\/platform-api\.js'/);
  assert.match(script, /api\.request\('\/storefront\/quote'/);
  assert.match(script, /api\.request\('\/storefront\/orders'/);
  assert.match(script, /api\.request\('\/customer\/orders'/);
  assert.doesNotMatch(script, /\/api\/(?:login|register|orders|products|me)(?:['"?/])/);
  assert.match(script, /localStorage/); assert.match(script, /modern-pharmacy\.guest-cart\.v1/); assert.match(script, /sessionUser\(api\)/);
  assert.match(script, /modern-pharmacy\.checkout-key\.v1/);
  assert.match(script, /sessionStorage\.setItem\(CHECKOUT_KEY/);
  assert.match(script, /sessionStorage\.removeItem\(CHECKOUT_KEY\)/);
  assert.match(script, /function resolveCheckoutKey\(body\)/);
  assert.match(script, /function clearCheckoutKey\(\)/);
  assert.match(script, /addEventListener\('change',onAddressEdit\)/);
  assert.match(script, /#delivery-notes'\)\.addEventListener\('change', clearCheckoutKey\)/);
  assert.match(script, /لكن تعذر تحديث سجل الطلبات/);
  assert.match(html, /delivery-region/); assert.match(html, /delivery-neighborhood/); assert.match(html, /store-whatsapp/); assert.match(html, /demo-banner/);
  assert.match(styles, /max-width:600px/); assert.match(styles, /min-width:1200px/); assert.match(styles, /max-width:390px/); assert.match(styles, /min-width:1440px/);
  assert.match(styles, /\.product-grid/);
  assert.match(styles, /\.quote-summary/);
});


test('customer enrollment page redeems a one-time token without public registration or browser storage', () => {
  assert.match(enrollHtml, /id="enroll-form"/);
  assert.match(enrollHtml, /name="userId"/);
  assert.match(enrollHtml, /name="enrollmentToken"/);
  assert.match(enrollHtml, /minlength="12"/);
  assert.match(enrollHtml, /\/login\.html/);
  assert.match(enrollScript, /api\.request\('\/auth\/enroll'/);
  assert.match(enrollScript, /startAuthForm\(/);
  assert.doesNotMatch(enrollScript, /localStorage|sessionStorage/);
  assert.doesNotMatch(enrollHtml, /name="email".*register|\/register/);
});


test('staff account provisioning page uses branch-scoped platform APIs and does not persist enrollment secrets', () => {
  assert.doesNotMatch(accountAdminHtml, /id="login-form"/);
  assert.match(accountAdminHtml, /id="branch-select"/);
  assert.match(accountAdminHtml, /id="verification-note"/);
  assert.match(accountAdminHtml, /id="enrollment-token"/);
  assert.match(accountAdminScript, /api\.request\('\/branches'/);
  assert.match(accountAdminScript, /account-provision/);
  assert.match(accountAdminScript, /credential-enrollment/);
  assert.match(accountAdminScript, /navigator\.clipboard\.writeText/);
  assert.doesNotMatch(accountAdminScript, /localStorage|sessionStorage|innerHTML/);
});


test('root route is the public storefront and the staff dashboard remains on a protected named route',()=>{
 assert.match(homeHtml,/src="\/storefront\.js"/);assert.doesNotMatch(homeHtml,/platform-home\.js/);
 assert.match(adminHtml,/platform-home\.js/);assert.match(adminHtml,/id="shortcuts"/);
 assert.match(script,/login\.html\?returnTo/);assert.match(script,/customer\/me/);assert.match(script,/location\.replace\('\/admin\.html'\)/);assert.match(androidHost,/setDomStorageEnabled\(true\)/);assert.match(androidHost,/"wa\.me"/);assert.match(androidHost,/"api\.whatsapp\.com"/);
});

test('customer storefront exposes an honest account view with working password and logout actions', () => {
  assert.match(html, /id="shop-profile" href="#view-account"/);
  assert.match(html, /id="view-account" data-label="حسابي"/);
  assert.match(html, /id="customer-account-panel"[^>]*hidden/);
  assert.match(html, /id="account-display-name"/);
  assert.match(html, /id="account-phone"/);
  assert.match(html, /id="customer-change-password"/);
  assert.match(html, /id="customer-logout"/);
  assert.match(script, /openPasswordDialog\(\)/);
  assert.match(script, /shellApi\.logout\(\)/);
  assert.match(script, /redirectAfterLogout\(\)/);
  assert.match(shellScript, /\/storefront\.html#view-account/);
  assert.match(navigationScript, /#customer-account-panel/);
  assert.match(html, /الدعم وخدمة العملاء/);
});

test('storefront WhatsApp action reuses the strict contact destination helper', () => {
  assert.match(html, /id="store-whatsapp" target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(script, /import \{ whatsAppHref \} from '\.\/customer-contact\.js'/);
  assert.match(script, /const url=whatsAppHref\(b\)/);
});
