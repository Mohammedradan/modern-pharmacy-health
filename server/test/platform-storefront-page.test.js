import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/storefront.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/storefront.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../public/storefront.css', import.meta.url), 'utf8');
const enrollHtml = readFileSync(new URL('../public/enroll.html', import.meta.url), 'utf8');
const enrollScript = readFileSync(new URL('../public/enroll.js', import.meta.url), 'utf8');
const accountAdminHtml = readFileSync(new URL('../public/customer-account-admin.html', import.meta.url), 'utf8');
const accountAdminScript = readFileSync(new URL('../public/customer-account-admin.js', import.meta.url), 'utf8');

test('customer storefront page is a standalone platform-API page with no legacy API fallback', () => {
  assert.match(html, /href="\/storefront\.css"/);
  assert.match(html, /src="\/storefront\.js"/);
  assert.match(html, /id="login-form"/);
  assert.match(html, /id="submit-order"/);
  assert.match(script, /from '\.\/platform-api\.js'/);
  assert.match(script, /api\.request\('\/storefront\/quote'/);
  assert.match(script, /api\.request\('\/storefront\/orders'/);
  assert.match(script, /api\.request\('\/customer\/orders'/);
  assert.doesNotMatch(script, /\/api\/(?:login|register|orders|products|me)(?:['"?/])/);
  assert.doesNotMatch(script, /localStorage|sessionStorage/);
  assert.match(styles, /\.product-grid/);
  assert.match(styles, /\.quote-summary/);
});


test('customer enrollment page redeems a one-time token without public registration or browser storage', () => {
  assert.match(enrollHtml, /id="enroll-form"/);
  assert.match(enrollHtml, /name="userId"/);
  assert.match(enrollHtml, /name="enrollmentToken"/);
  assert.match(enrollHtml, /minlength="12"/);
  assert.match(enrollHtml, /\/storefront\.html/);
  assert.match(enrollScript, /api\.request\('\/auth\/enroll'/);
  assert.match(enrollScript, /window\.location\.replace\('\/storefront\.html'\)/);
  assert.doesNotMatch(enrollScript, /localStorage|sessionStorage/);
  assert.doesNotMatch(enrollHtml, /name="email".*register|\/register/);
});


test('staff account provisioning page uses branch-scoped platform APIs and does not persist enrollment secrets', () => {
  assert.match(accountAdminHtml, /id="login-form"/);
  assert.match(accountAdminHtml, /id="branch-select"/);
  assert.match(accountAdminHtml, /id="verification-note"/);
  assert.match(accountAdminHtml, /id="enrollment-token"/);
  assert.match(accountAdminScript, /api\.request\('\/branches'/);
  assert.match(accountAdminScript, /account-provision/);
  assert.match(accountAdminScript, /credential-enrollment/);
  assert.match(accountAdminScript, /navigator\.clipboard\.writeText/);
  assert.doesNotMatch(accountAdminScript, /localStorage|sessionStorage|innerHTML/);
});
