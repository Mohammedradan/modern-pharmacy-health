import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
const html = read('register.html');
const script = read('register.js');
const adminHtml = read('customer-account-admin.html');
const adminScript = read('customer-registration-admin.js');
const existingAdmin = read('customer-account-admin.js');

test('public customer registration uses the versioned platform API and customer password policy', () => {
  assert.match(html, /id="register-form"/);
  assert.match(html, /name="displayName"/);
  assert.match(html, /name="phone"/);
  assert.match(html, /name="branchId"/);
  assert.match(html, /minlength="8"/);
  assert.match(html, /\/login\.html/);
  assert.match(script, /api\.request\('\/auth\/register'/);
  assert.match(script, /normalizeYemeniPhone/);
  assert.match(script, /00967/);
  assert.match(script, /registrationStatus/);
  assert.match(script, /REGISTRATION_DISABLED/);
  assert.doesNotMatch(script, /localStorage|sessionStorage|role:|permissions:/);
});

test('customer account administration exposes mode controls, review queue and registered account lifecycle', () => {
  assert.match(adminHtml, /registration-settings-panel/);
  assert.match(adminHtml, /registration-queue-panel/);
  assert.match(adminHtml, /registration-review-note/);
  assert.match(existingAdmin, /installCustomerRegistrationAdmin/);
  assert.match(adminScript, /\/storefront\/registration-settings/);
  assert.match(adminScript, /\/customer-registrations/);
  assert.match(adminScript, /decision/);
  assert.match(adminScript, /\/account-status/);
  assert.match(adminScript, /auto_approve/);
  assert.match(adminScript, /manual_approval/);
  assert.match(adminScript, /disabled/);
  assert.doesNotMatch(adminScript, /localStorage|sessionStorage/);
});
