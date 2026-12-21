import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const read = name => readFileSync(join(publicDir, name), 'utf8');

function readTokens(source) {
  const values = new Map();
  for (const [, name, value] of source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (!values.has(name)) values.set(name, value.trim());
  }
  return values;
}

function cssRules(source) {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selectors: selector.trim().split(',').map(item => item.trim()),
    body
  })).filter(rule => !rule.selectors[0]?.startsWith('@'));
}

function ruleFor(rules, selector, file) {
  const matches = rules.filter(rule => rule.selectors.includes(selector));
  assert.ok(matches.length, file + ' must define ' + selector);
  // Merge repeated rules for the exact selector in source order, like the
  // cascade does for declarations whose specificity is identical.
  return { body: matches.map(rule => rule.body).join(';') };
}

function declaration(rule, name) {
  let value;
  for (const entry of rule.body.split(';')) {
    const colon = entry.indexOf(':');
    if (colon < 0 || entry.slice(0, colon).trim() !== name) continue;
    value = entry.slice(colon + 1).trim();
  }
  return value;
}

function resolveColor(value, tokens, label) {
  assert.ok(value, label + ' must declare a color');
  const reference = /^var\((--[a-z0-9-]+)\)$/i.exec(value)?.[1]
    ?? (/^--[a-z0-9-]+$/i.test(value) ? value : undefined);
  if (reference) {
    const resolved = tokens.get(reference);
    assert.ok(resolved, label + ' references missing ' + reference);
    return resolveColor(resolved, tokens, label);
  }
  if (value.toLowerCase() === 'white') return '#ffffff';
  const shortHex = /^#([0-9a-f]{3})$/i.exec(value);
  if (shortHex) return '#' + [...shortHex[1]].map(channel => channel + channel).join('').toLowerCase();
  assert.match(value, /^#[0-9a-f]{6}$/i, label + ' must resolve to a three- or six-digit hex color (got ' + value + ')');
  return value.toLowerCase();
}

function luminance(hex) {
  const channels = [0, 2, 4].map(start => {
    const channel = Number.parseInt(hex.slice(start + 1, start + 3), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrastRatio(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function assertRuleContrast(options) {
  const { rules, selector, tokens, file, foreground, background, minimum = 4.5 } = options;
  const rule = ruleFor(rules, selector, file);
  const actualForeground = resolveColor(declaration(rule, 'color'), tokens, file + ' ' + selector + ' color');
  const actualBackground = resolveColor(
    declaration(rule, 'background-color') ?? declaration(rule, 'background'),
    tokens,
    file + ' ' + selector + ' background'
  );
  if (foreground) assert.equal(actualForeground, resolveColor(foreground, tokens, selector + ' expected foreground'));
  if (background) assert.equal(actualBackground, resolveColor(background, tokens, selector + ' expected background'));
  const ratio = contrastRatio(actualForeground, actualBackground);
  assert.ok(ratio >= minimum,
    file + ' ' + selector + ': ' + actualForeground + ' on ' + actualBackground + ' is ' +
    ratio.toFixed(2) + ':1; expected at least ' + minimum + ':1');
  return ratio;
}

test('platform status pills and badges use matching semantic foreground/background colors', () => {
  const design = read('design.css');
  const tokens = readTokens(read('design-tokens.css'));
  const rules = cssRules(design);
  const cases = [
    ['.badge', '--brand-hover', '--brand-soft'],
    ['.badge.on', '--teal', '--teal-soft'],
    ['.badge.off', '--danger', '--danger-soft'],
    ['.badge.warn', '--warning', '--warning-soft'],
    ['.badge.danger', '--danger', '--danger-soft'],
    ['.badge.info', '--info', '--info-soft'],
    ['.badge.available', '--status-available', '--status-available-bg'],
    ['.badge.occupied', '--status-occupied', '--status-occupied-bg'],
    ['.badge.cleaning', '--status-cleaning', '--status-cleaning-bg'],
    ['.badge.maintenance', '--status-maintenance', '--status-maintenance-bg'],
    ['.badge.status-pending_review', '--warning', '--warning-soft'],
    ['.status-chip', '--brand-hover', '--brand-soft'],
    ['.status-submitted', '--info', '--info-soft'],
    ['.status-under_review', '--warning', '--warning-soft'],
    ['.status-accepted', '--info', '--info-soft'],
    ['.status-preparing', '--teal', '--teal-soft'],
    ['.status-delivered', '--success', '--success-soft'],
    ['.status-cancelled', '--danger', '--danger-soft'],
    ['.status-needs_revalidation', '--purple', '--purple-soft'],
    ['.status-draft', '--muted', '--surface-muted'],
    ['.status-posted', '--success', '--success-soft'],
    ['.status-suspended', '--danger', '--danger-soft'],
    ['.status-pending', '--warning', '--warning-soft'],
    ['.pill.off', '--danger', '--danger-soft'],
  ];
  for (const [selector, foreground, background] of cases) {
    assertRuleContrast({ rules, selector, tokens, file: 'design.css', foreground, background });
  }
});

test('platform notices, inline feedback and toast messages meet text contrast', () => {
  const rules = cssRules(read('design.css'));
  const tokens = readTokens(read('design-tokens.css'));
  assertRuleContrast({ rules, selector: '.notice', tokens, file: 'design.css', foreground: '--warning', background: '--warning-soft' });
  assertRuleContrast({ rules, selector: '.feedback-error', tokens, file: 'design.css', foreground: '--danger', background: '--danger-soft' });
  assertRuleContrast({ rules, selector: '.feedback-ok', tokens, file: 'design.css', foreground: '--success', background: '--success-soft' });
  assertRuleContrast({ rules, selector: '.message', tokens, file: 'design.css', foreground: '#ffffff', background: '--ink' });
  const errorToast = ruleFor(rules, '.message.error', 'design.css');
  const errorBackground = resolveColor(declaration(errorToast, 'background'), tokens, 'design.css .message.error background');
  assert.ok(contrastRatio('#ffffff', errorBackground) >= 4.5,
    'design.css .message.error: white text on ' + errorBackground + ' must be at least 4.5:1');
});

test('storefront badges, announcements, notices and toasts meet contrast', () => {
  const storefront = read('storefront.css');
  const shop = read('shop.css');
  const tokens = readTokens(read('design-tokens.css'));
  const storeRules = cssRules(storefront);
  const shopRules = cssRules(shop);
  assertRuleContrast({ rules: storeRules, selector: '.rx-badge', tokens, file: 'storefront.css', foreground: '--warning', background: '--warning-soft' });
  assertRuleContrast({ rules: storeRules, selector: '.notice', tokens, file: 'storefront.css', foreground: '--accent-dark', background: '--accent-soft' });
  assertRuleContrast({ rules: storeRules, selector: '.message', tokens, file: 'storefront.css', foreground: '--surface', background: '--brand-hover' });
  const errorToast = ruleFor(storeRules, '.message.error', 'storefront.css');
  const errorBackground = resolveColor(declaration(errorToast, 'background'), tokens, 'storefront.css .message.error background');
  assert.ok(contrastRatio('#ffffff', errorBackground) >= 4.5,
    'storefront.css .message.error: white text on ' + errorBackground + ' must be at least 4.5:1');
  assertRuleContrast({ rules: shopRules, selector: '.shop .announcement-banner', tokens, file: 'shop.css', foreground: '--info', background: '--info-soft' });
});

test('clinical alert gradients and empty states retain readable foregrounds', () => {
  const care = read('care.css');
  const tokens = readTokens(read('design-tokens.css'));
  const rules = cssRules(care);
  const empty = ruleFor(rules, '.page .empty', 'care.css');
  const emptyForeground = resolveColor(declaration(empty, 'color'), tokens, 'care.css .page .empty color');
  const emptyBackground = resolveColor(declaration(empty, 'background'), tokens, 'care.css .page .empty background');
  assert.ok(contrastRatio(emptyForeground, emptyBackground) >= 4.5,
    'care.css .page .empty: text on empty-state background must be at least 4.5:1');

  const primary = ruleFor(rules, '.page .primary', 'care.css');
  const gradient = declaration(primary, 'background') ?? '';
  // Stops may be literal hexes or shared tokens; resolve both so the contrast
  // check keeps validating the actual rendered colors.
  const stops = [...gradient.matchAll(/#([0-9a-f]{6})|var\((--[a-z0-9-]+)\)/gi)];
  const colors = stops.map(([, hex, token]) => hex
    ? '#' + hex.toLowerCase()
    : resolveColor(`var(${token})`, tokens, 'care.css .page .primary gradient stop'));
  assert.equal(colors.length, 2, 'clinical primary gradient must keep two explicit stops for contrast validation');
  for (const background of colors) {
    const ratio = contrastRatio('#ffffff', background);
    assert.ok(ratio >= 4.5,
      'care.css .page .primary: white text on ' + background + ' is ' + ratio.toFixed(2) + ':1');
  }
});
