import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const read = name => readFileSync(join(publicDir, name), 'utf8');

test('control heights are declared once as tokens and used by the button set', () => {
  const design = read('design.css');
  for (const [token, value] of [['--control-h:', '38px'], ['--control-h-sm:', '36px'], ['--control-h-xs:', '34px']]) {
    const count = design.split(token).length - 1;
    assert.equal(count, 1, `${token} must be declared exactly once`);
    assert.match(design, new RegExp(`${token}\\s*${value.replace('.', '\\.')}`), `${token} must equal ${value}`);
  }
  // Primary/secondary/danger/ghost actions use the token ladder. The 42px
  // field/view-tab and touch exceptions remain explicit; 40px button variants are removed.
  assert.match(design, /\.primary, \.btn-primary \{[^}]*min-height: var\(--control-h\)/s);
  assert.match(design, /\.ghost, \.btn-ghost, \.text-button \{[^}]*min-height: var\(--control-h-sm\)/s);
  assert.match(design, /\.row-actions button, \.table-actions button, \.row-actions a, \.table-actions a \{[^}]*min-height: var\(--control-h-xs\)/s);
  assert.match(design, /@media \(pointer: fine\) \{\s*\.page :where\(\.tabs\) button \{ min-height: var\(--control-h\); \}/s,
    'desktop page tabs use the control token without overriding touch targets');
  assert.match(design, /\.view-tabs button, \.tabs button \{[^}]*min-height: 42px/s,
    'view-tabs and touch tabs keep their established height');
  // Literal 40px button heights are gone; 42px remains for controls outside the desktop token rule.
  assert.ok(!/min-height: 40px/.test(design), 'design.css must not carry literal 40px button heights');
  assert.match(design, /input:not\(\[type='checkbox'\][^}]*\{[^}]*min-height: 42px/s,
    'the surviving 42px belongs to the input control rule');
  for (const name of ['customer-account-admin.css', 'purchasing.css', 'categories-admin.css',
    'entities-admin.css', 'publishing-admin.css']) {
    assert.match(read(name), /min-height:\s*var\(--control-h/, `${name} must use the height tokens`);
  }
});

test('one selection recipe covers rows, tickets, modes and tabs', () => {
  const design = read('design.css');
  const recipe = /:is\(\.order-row\[aria-pressed='true'\], \.ticket-row\.selected,\s*\.tr-mode\[aria-selected='true'\], \.tabs button\[aria-pressed='true'\]\) \{[^}]*background: var\(--brand-soft\)[^}]*box-shadow: 0 0 0 1px var\(--brand\)/s;
  assert.match(design, recipe, 'design.css must declare the shared active-state recipe');
  // Per-page duplicates are removed (design.css loads after these files).
  assert.ok(!read('operations.css').includes(".order-row[aria-pressed='true'] {"), 'operations.css duplicate');
  assert.ok(!read('support.css').includes('.ticket-row.selected {'), 'support.css duplicate');
  assert.ok(!read('treatment-request.css').includes(".tr-mode[aria-selected='true'] {"), 'treatment-request.css duplicate');
  assert.ok(!read('inventory.css').includes(".tabs button[aria-pressed='true'] {"), 'inventory.css duplicate');
});

test('storefront buttons share the system radius and secondary style', () => {
  const storefront = read('storefront.css');
  assert.match(storefront, /--line-strong:#cbd5e1;[^}]*--radius-control:9px;--control-h:38px/,
    'standalone storefront must declare the border, radius and height tokens it consumes');
  assert.match(storefront, /button\{border:0;border-radius:var\(--radius-control, 9px\)/,
    'storefront button radius must follow --radius-control');
  assert.match(storefront, /\.btn,\.primary\{border-radius:var\(--radius-control\);min-height:var\(--control-h\)\}/,
    'storefront primary controls must use the shared radius and height');
  assert.match(storefront, /\.store-header-actions a\{[^}]*min-height:var\(--control-h\)[^}]*border-radius:var\(--radius-control\)/,
    'storefront header links must follow the control scale');
  assert.match(storefront, /@media\(max-width:1024px\)\{\.store-header-actions a\{min-height:44px\}\}/,
    'storefront header links retain the 44px touch target');
  assert.match(storefront, /\.secondary\{background:var\(--surface\);color:var\(--brand-dark\);border:1px solid var\(--line-strong\)/,
    'storefront .secondary must match the system white-with-border style');
});

test('busy buttons stay readable and the async flows set aria-busy', () => {
  const design = read('design.css');
  assert.match(design, /button\[aria-busy='true'\] \{ opacity: 1; cursor: progress; \}/,
    'busy buttons must not be dimmed by the disabled opacity');
  assert.match(design, /button\[aria-busy='true'\]::before/, 'spinner rule must exist');
  const ca = read('customer-account-admin.js');
  assert.ok((ca.match(/setAttribute\('aria-busy', 'true'\)/g) || []).length >= 7,
    'each async customer-account-admin action must mark its button busy');
  assert.ok((ca.match(/removeAttribute\('aria-busy'\)/g) || []).length >= 7,
    'each async customer-account-admin action must clear the busy mark');
  assert.match(read('entity-portal.js'), /submit\.setAttribute\('aria-busy', 'true'\)/,
    'entity-portal save must mark its submit button busy');
  for (const name of ['auth-form.js', 'register.js', 'admin-shell.js', 'platform-shell.js', 'purchasing.js', 'catalog-browser.js']) {
    assert.match(read(name), /setAttribute\('aria-busy', *'true'\)/,
      `${name} async actions must expose their busy state`);
  }
});
