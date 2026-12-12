import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeYemeniPhone } from '../public/customer-phone.js';

const read = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
const html = read('register.html');
const script = read('register.js');
const adminHtml = read('customer-account-admin.html');
const adminScript = read('customer-registration-admin.js');
const phoneScript = read('customer-phone.js');
const existingAdmin = read('customer-account-admin.js');

test('Yemeni phone normalization matches supported local, international and Arabic-digit forms', () => {
  for (const value of ['771234567', '0771234567', '967771234567', '+967771234567', '00967771234567', '٠٧٧١٢٣٤٥٦٧']) {
    assert.equal(normalizeYemeniPhone(value), '+967771234567');
  }
  assert.equal(normalizeYemeniPhone('071234567'), null);
  assert.equal(normalizeYemeniPhone('77123456'), null);
});

test('public customer registration uses the versioned platform API and customer password policy', () => {
  assert.match(html, /id="register-form"/);
  assert.match(html, /src="\/register\.js"/);
  assert.match(html, /\/login\.html/);
  assert.match(html, /id="category-cards"/);
  assert.match(script, /api\.request\('\/auth\/register'/);
  assert.match(script, /api\.request\('\/auth\/register-entity'/);
  assert.match(script, /normalizeYemeniPhone/);
  assert.ok(phoneScript.includes('70|71|73|77|78'));
  assert.ok(phoneScript.includes("digits.startsWith('00967')"));
  assert.match(script, /registrationStatus/);
  assert.match(script, /REGISTRATION_DISABLED/);
  assert.match(script, /ownerName/);
  assert.match(script, /branchId/);
  // Password policy: the form must enforce the same minimum as the server (8).
  assert.match(script, /length < 8/);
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
