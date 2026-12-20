import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// The mobile design system (Flutter `AppColors` / `AppTheme`) shares the
// platform identity. Its names are aliases in the canonical token file, not a
// second palette: every alias must resolve to a canonical token and the
// status pairs must keep WCAG AA text contrast.
const source = readFileSync(
  fileURLToPath(new URL('../public/design-tokens.css', import.meta.url)),
  'utf8',
);

function readTokens(css) {
  const values = new Map();
  for (const [, name, value] of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (!values.has(name)) values.set(name, value.trim());
  }
  return values;
}

const tokens = readTokens(source);

function resolve(name) {
  const seen = new Set();
  const key = name.startsWith('--') ? name : `--${name}`;
  let value = tokens.get(key);
  assert.ok(value, `missing token ${key}`);
  while (/^var\((--[a-z0-9-]+)\)$/i.test(value)) {
    const reference = /^var\((--[a-z0-9-]+)\)$/i.exec(value)?.[1];
    assert.ok(reference, `--${name} must reference a token`);
    assert.ok(!seen.has(reference), `--${name} participates in a token cycle`);
    seen.add(reference);
    value = tokens.get(reference);
    assert.ok(value, `--${name} references missing ${reference}`);
  }
  return value.toLowerCase();
}

function luminance(hex) {
  const value = hex.replace(/^#/, '');
  assert.match(value, /^[0-9a-f]{6}$/, `expected a six-digit hex color, got ${hex}`);
  const channels = [0, 2, 4].map(start => {
    const channel = Number.parseInt(value.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

test('mobile design-system aliases resolve to canonical identity tokens', () => {
  const mapping = {
    'primary-dark': 'brand-hover',
    'primary-light': 'teal',
    'primary-accent': 'teal',
    secondary: 'rail-accent',
    'primary-mint': 'brand-soft',
    'card-bg': 'surface',
    'input-bg': 'surface-muted',
    divider: 'line',
    gold: 'accent',
    'gold-soft': 'accent-soft',
    debit: 'danger',
    credit: 'success',
    'status-available': 'success',
    'status-available-bg': 'success-soft',
    'status-occupied': 'danger',
    'status-occupied-bg': 'danger-soft',
    'status-cleaning': 'warning',
    'status-cleaning-bg': 'warning-soft',
    'status-maintenance': 'ink-2',
    'status-maintenance-bg': 'surface-muted',
  };
  for (const [alias, canonical] of Object.entries(mapping)) {
    assert.equal(resolve(alias), resolve(canonical), `--${alias} must resolve to --${canonical}`);
    assert.equal(source.split(`--${alias}:`).length - 1, 1, `--${alias} must be declared exactly once`);
  }
});

test('mobile status, gold and financial pairs keep AA text contrast', () => {
  const pairs = [
    ['status-available', 'status-available-bg'],
    ['status-occupied', 'status-occupied-bg'],
    ['status-cleaning', 'status-cleaning-bg'],
    ['status-maintenance', 'status-maintenance-bg'],
    // Gold text uses the darkened accent token; --gold itself is the accent fill.
    ['accent-dark', 'gold-soft'],
    ['debit', 'danger-soft'],
    ['credit', 'success-soft'],
  ];
  for (const [foreground, background] of pairs) {
    const ratio = contrast(resolve(foreground), resolve(background));
    assert.ok(ratio >= 4.5, `--${foreground} on --${background} is ${ratio.toFixed(2)}:1; expected at least 4.5:1`);
  }
});

test('mobile theme values that failed contrast are not copied literally', () => {
  // #90a4ae (textMuted), #d4af37 (gold) and #ef6c00 (cleaning) are the mobile
  // theme's original values. They must stay represented by the accessible
  // canonical colors above, never re-enter the shared token file. Comments are
  // stripped so the explanatory note above is not mistaken for a declaration.
  const declarations = source.replace(/\/\*[\s\S]*?\*\//g, '').toLowerCase();
  for (const rejected of ['#90a4ae', '#d4af37', '#ef6c00']) {
    assert.ok(!declarations.includes(rejected), `design-tokens.css must not contain rejected value ${rejected}`);
  }
});

const mobileHexes = [
  '00594c', '004d40', '00796b', 'e0f2f1', 'f4f9f9', 'e5ebea', 'f9fbfb',
  'b2dfdb', 'cfdbd9', '14332e', 'c62828', 'ffebee', 'd4af37', '4db6ac',
];

function cssFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });
}

test('screen stylesheets consume the mobile identity through tokens, not literal hexes', () => {
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  const webSrc = fileURLToPath(new URL('../../web/src/', import.meta.url));
  const targets = [
    ...readdirSync(publicDir)
      .filter(name => name.endsWith('.css') && name !== 'design-tokens.css')
      .map(name => join(publicDir, name)),
    ...cssFiles(webSrc),
  ];
  // An eight-digit hex such as care.css's `#e0f2f1ed` alpha variant is not a
  // match: the lookahead keeps it out of scope.
  const literal = new RegExp(`#(${mobileHexes.join('|')})(?![0-9a-f])`, 'i');
  for (const file of targets) {
    let css = readFileSync(file, 'utf8');
    if (file.endsWith('style.css')) {
      const dark = css.indexOf(':root:is([data-theme="dark"], .theme-dark)');
      assert.ok(dark > -1, 'web/src/style.css must keep a dark theme block');
      css = css.slice(0, dark);
    }
    const match = literal.exec(css);
    assert.ok(!match, `${file} must use the shared token instead of literal #${match?.[1]}`);
  }
});
