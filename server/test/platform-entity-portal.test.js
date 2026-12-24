import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const html = readFileSync(join(publicDir, 'entity-portal.html'), 'utf8');
const js = readFileSync(join(publicDir, 'entity-portal.js'), 'utf8');
const css = readFileSync(join(publicDir, 'entity-portal.css'), 'utf8');
const shell = readFileSync(join(publicDir, 'platform-shell.js'), 'utf8');

test('entity portal exposes accessible profile, offers and application tabs', () => {
  for (const [tab, panel] of [
    ['profile', 'panel-profile'],
    ['offers', 'panel-offers'],
    ['requests', 'panel-requests']
  ]) {
    assert.match(html, new RegExp('data-entity-tab="' + tab + '"'));
    assert.match(html, new RegExp('id="' + panel + '"[^>]*role="tabpanel"|role="tabpanel"[^>]*id="' + panel + '"'));
    assert.match(html, new RegExp('aria-controls="' + panel + '"'));
  }
  assert.match(html, /role="tablist"/);
  assert.match(js, /function setupEntityTabs\(profile\)/);
  assert.match(js, /ArrowLeft.*ArrowRight.*Home.*End/);
});

test('entity portal localizes every unknown status and offer kind fallback', () => {
  assert.match(js, /return STATUS_LABELS\[status\] \|\| 'حالة غير معروفة';/);
  assert.match(js, /KIND_LABELS\[offer\.kind\] \|\| 'نوع غير معروف'/);
  assert.doesNotMatch(js, /STATUS_LABELS\[offer\.status\]\s*\|\|\s*offer\.status/);
  assert.doesNotMatch(js, /STATUS_LABELS\[status\]\s*\|\|\s*status/);
  assert.doesNotMatch(js, /KIND_LABELS\[offer\.kind\]\s*\|\|\s*offer\.kind/);
});

test('profile editor keeps its dialog lifecycle separate from the profile tab panel', () => {
  assert.match(html, /<section id="panel-profile"[^>]*data-entity-panel="profile"/);
  assert.match(html, /<dialog id="profile-editor"/);
  assert.match(js, /\$\('#profile-editor'\)\.showModal\(\)/);
  assert.match(js, /\$\('#profile-editor'\)\.close\(\)/);
  assert.doesNotMatch(js, /\$\('#panel-profile'\)\.(?:showModal|close)\(/);
});

test('entity portal request panel reflects only the existing registration lifecycle', () => {
  assert.match(html, /طلبات الانضمام/);
  assert.match(html, /لا توجد حالياً واجهة مستقلة لطلبات التوريد أو طلبات العملاء/);
  assert.match(js, /function renderRequestPanel\(profile\)/);
  assert.match(js, /profile\.createdAt/);
  assert.match(js, /profile\.status/);
});

test('partner pharmacist sections stay inside the three-section workspace', () => {
  for (const tab of ['partner_inbound', 'partner_purchasing']) {
    assert.match(html, new RegExp('data-entity-tab="' + tab + '"[^>]*data-module="' + tab + '"'));
    assert.match(html, new RegExp('id="panel-' + tab.replace(/_/g, '-') + '"[^>]*data-entity-panel="' + tab + '"[^>]*data-module="' + tab + '"'));
  }
  assert.match(js, /setupEntityTabs\(profile\)[\s\S]*'partner_inbound', 'partner_purchasing'/);
  assert.match(js, /\$\('\[data-entity-tab="requests"\]'\)\.hidden = isPartner/);
  assert.match(js, /setupPartnerPortal\(\)/);
  assert.match(js, /\/partner\/inbox\//);
  assert.match(js, /\/partner\/purchases/);
  assert.match(js, /\/partner\/exchanges/);
  assert.match(css, /\.partner-workspace/);
  assert.match(html, /صندوق الطلبات الواردة/);
  assert.match(html, /مشترياتي وطلبات التبادل/);
  assert.match(html, /الملف الشخصي/);
  assert.match(html, /ملفي والتوثيق/);
  assert.match(js, /refreshPartnerIntegration\(\)/);
  assert.equal((html.match(/data-entity-tab=/g) || []).length, 5);
});

test('entity portal tabs meet mobile touch and keyboard focus requirements', () => {
  assert.match(css, /\.entity-tabs button\s*\{[\s\S]*?min-height:\s*44px/);
  assert.match(css, /\.entity-tabs button:focus-visible\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*600px\)/);
});

test('entity navigation retains the authenticated server-backed logout action', () => {
  assert.match(shell, /await api\.logout\(\)/);
  assert.match(shell, /logout\.addEventListener\('click'/);
  assert.match(shell, /تعذّر تسجيل الخروج/);
});
