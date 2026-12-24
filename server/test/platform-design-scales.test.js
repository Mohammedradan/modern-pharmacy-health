import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const read = name => readFileSync(join(publicDir, name), 'utf8');
const styles = () => readdirSync(publicDir).filter(name => name.endsWith('.css'));
// Every public page loads storefront.css, which imports design-tokens.css directly.
// The storefront follows the shared radius/spacing ladders; display type sizes remain
// page-specific and are assessed separately from the compact dashboard scale.
const linkedStyles = () => styles();
const typeScaleStyles = () => linkedStyles().filter(name => name !== 'storefront.css');

// Ladder values: --radius-card follows the visual reference (cards read ≈16px).
const RADIUS_LADDER = {
  '--radius-dot:': '3px', '--radius-sm:': '8px', '--radius-control:': '10px',
  '--radius-panel:': '10px', '--radius-card:': '16px', '--radius-dialog:': '14px',
  '--radius-pill:': '999px'
};
const TYPE_LADDER = {
  '--text-2xs:': '.75rem', '--text-xs:': '.8125rem', '--text-sm:': '.875rem',
  '--text-md:': '.9375rem', '--text-base:': '1rem', '--text-lg:': '1.0625rem'
};
const SPACE_LADDER = {
  '--s-2xs:': '2px', '--s1:': '4px', '--s-xs:': '6px', '--s2:': '8px', '--s-sm:': '10px',
  '--s3:': '12px', '--s-md:': '14px', '--s4:': '16px', '--s-lg:': '18px', '--s5:': '20px',
  '--s6:': '24px', '--s8:': '32px'
};

test('radius, type and spacing ladders are declared once in design.css with their values', () => {
  const design = read('design-tokens.css');
  for (const ladder of [RADIUS_LADDER, TYPE_LADDER, SPACE_LADDER]) {
    for (const [token, value] of Object.entries(ladder)) {
      const count = design.split(token).length - 1;
      assert.equal(count, 1, `${token} must be declared exactly once (found ${count})`);
      assert.match(design, new RegExp(`${token}\\s*${value.replace('.', '\\.')}\\b`),
        `${token} must equal ${value}`);
    }
  }
});

test('no raw pixel radii or gaps remain outside the standalone storefront sheet', () => {
  for (const name of linkedStyles()) {
    const source = read(name);
    // calc()/var() expressions that derive from a ladder token (e.g. the tab
    // strip's `calc(var(--radius-control) + 2px)`) are allowed; a bare px
    // value or an expression with no token is not.
    const rawRadius = [...source.matchAll(/border-radius\s*:\s*([^;}]+)/g)].find(([, value]) => {
      const v = value.trim();
      if (v === '0' || v.startsWith('50%') || v.includes('var(--radius-')) return false;
      return /\d+px/.test(v);
    });
    assert.ok(!rawRadius, `${name} must map border-radius onto the radius ladder (${rawRadius?.[0]})`);
    const rawGap = /(?<![-\w])gap\s*:\s*(?!var\()([^;}]*\d+px)/.exec(source);
    assert.ok(!rawGap, `${name} must map gap onto the spacing ladder (${rawGap?.[0]})`);
  }
});

test('readable font sizes use the type scale; display sizes stay literal', () => {
  for (const name of typeScaleStyles()) {
    const source = read(name);
    for (const match of source.matchAll(/font-size\s*:\s*([0-9]*\.?[0-9]+)rem/g)) {
      const size = Number(match[1]);
      assert.ok(size > 1.03, `${name} declares a raw ${match[1]}rem size below the display cut-off`);
    }
  }
});

test('storefront imports the canonical token source for every public entry point', () => {
  const design = read('design-tokens.css');
  const storefront = read('storefront.css');
  const palette = [
    '--ink', '--muted', '--brand', '--brand-hover', '--brand-soft', '--brand-line',
    '--line', '--line-strong', '--surface', '--page', '--danger', '--warning',
    '--warning-soft', '--success', '--accent', '--accent-soft', '--accent-dark',
    '--info-soft', '--focus-ring', '--teal'
  ];
  assert.match(storefront, /^@import url\(['"]\/design-tokens\.css['"]\);/,
    'storefront.css must import the canonical token file before its rules');
  const root = storefront.match(/:root\s*\{([^}]*)\}/)?.[1] ?? '';
  for (const token of palette) {
    assert.match(design, new RegExp(token + '\\s*:'),
      'design-tokens.css must define ' + token);
    assert.doesNotMatch(root, new RegExp(token + '\\s*:'),
      'storefront.css must not redefine ' + token);
    assert.ok(storefront.includes('var(' + token + ')'),
      'storefront.css must consume ' + token);
  }
  assert.doesNotMatch(storefront, /var\(--(?:radius|s)[\w-]*\s*,/,
    'storefront must consume shared radius and spacing tokens directly, without duplicate fallbacks');
  const pages = readdirSync(publicDir).filter(name => name.endsWith('.html'));
  for (const page of pages) {
    const html = read(page);
    assert.match(html, /href="\/storefront\.css\?v=20261220c"/,
      page + ' must load the current shared storefront stylesheet');
  }
});

test('storefront RTL accents and English product labels use explicit logical direction', () => {
  const storefront = read('storefront.css');
  assert.match(storefront, /\.product-english\s*\{[^}]*direction:ltr;[^}]*text-align:(?:start|left)/s,
    'English product labels remain intentionally LTR and inline-start aligned');
  assert.match(storefront, /\.notice\{[^}]*border-inline-start:4px solid var\(--accent\)/);
  assert.doesNotMatch(storefront, /border-right(?:-color)?\s*:/,
    'storefront notice accent edge must use logical inline positioning');
});


test('support-review and treatment-request headings share the design.css recipe', () => {
  const design = read('design.css');
  assert.match(design, /\.page :where\(\.workspace-heading, \.dashboard-heading, \.heading, \.support-heading, \.tr-hero\)/,
    'design.css must own the shared page-heading layout');
  assert.ok(!/^\.support-heading\s*\{[^}]*display\s*:/m.test(read('support.css')),
    'support.css must not redefine the page-heading layout');
  assert.ok(!/^\.tr-hero\s*\{[^}]*display\s*:/m.test(read('treatment-request.css')),
    'treatment-request.css must not redefine the page-heading layout');
});
