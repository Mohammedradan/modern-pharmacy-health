// docs/full-ui-audit.md P0-B: the mobile menu bar must stay reachable while
// scrolling (Android WebView has no browser chrome and the drawer lives
// behind the bar's button). The bar sticks to the viewport top, carries a
// z-index above the executive topbar, and exposes its height as a CSS
// contract (--mobile-bar-h) that every other sticky offset derives from, so
// nothing can tuck underneath it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
const shell = read('platform-shell.css');

test('mobile bar sticks to the viewport top and outranks the executive topbar', () => {
  const base = shell.match(/\.mobile-bar \{[^}]+\}/)?.[0] ?? '';
  assert.match(base, /justify-content: flex-start;/, 'android-network-policy contract');
  assert.match(base, /position: sticky;/);
  assert.match(base, /top: 0;/);
  // care.css keeps .admin-topbar position:relative with its base z-index 45
  // at <=991, so the stuck bar must out-rank it or the menu button slides
  // underneath the topbar on the first scroll.
  assert.match(base, /z-index: 46;/);
});

test('bar height contract: :root --mobile-bar-h matches the pinned heights', () => {
  assert.match(shell, /:root \{ --mobile-bar-h: 56px; \}/, 'platform-shell <=991');
  assert.match(shell, /\.mobile-bar \{ display: flex; height: 56px; \}/);
  const adminMobile = read('admin-mobile.css');
  const phoneStart = adminMobile.indexOf('@media (max-width: 768px) {');
  const desktopStart = adminMobile.indexOf('@media (min-width: 769px)');
  assert.ok(phoneStart >= 0 && desktopStart > phoneStart, 'phone block present');
  const phone = adminMobile.slice(phoneStart, desktopStart);
  assert.match(phone, /:root \{ --mobile-bar-h: 52px; \}/, 'phone block redefines the contract');
  assert.match(phone, /\.shell \.mobile-bar \{[^}]*height: 52px;/, 'bar pinned to 52px');
});

test('in-app (APK) zeroes the contract because the web bar is hidden', () => {
  assert.match(read('care.css'), /html\.in-app \{ --mobile-bar-h: 0px; \}/);
});

test('sticky offsets derive from --mobile-bar-h so nothing hides under the bar', () => {
  assert.match(read('shop.css'), /\.shop-cart \{[\s\S]*?top: calc\(var\(--mobile-bar-h, 0px\) \+ 16px\)/);
  assert.match(read('pos.css'), /\.pos \.basket \{ top: calc\(var\(--mobile-bar-h, 0px\) \+ 12px\) \}/);
  // P1: the toolbar must clear the mobile bar AND the sticky admin topbar (60px + 12px).
  assert.match(read('catalog-browser.css'), /top: calc\(var\(--mobile-bar-h, 0px\) \+ 72px\)/);
  assert.match(read('design.css'), /scroll-padding-top: calc\(var\(--mobile-bar-h, 0px\) \+ 12px\)/);
});

test('bar brand art is sized so the bar height stays deterministic', () => {
  // pharmacy.svg has a viewBox but no intrinsic size (defaults to 150x150),
  // which would push the bar far past the 56px contract on tablets.
  assert.match(shell, /\.mobile-bar \.app-brand img \{ width: 34px; height: 34px; \}/);
});

test('platform topbars render at the reference 60px and the sticky offsets follow', () => {
  // Visual reference: the topbar reads ≈60px on every surface. The offsets
  // below are declared from those heights (60 + 12 / 60 + 18 + 10 / 60 + 32),
  // so a height change without an offset change (or vice versa) fails here.
  const admin = read('admin-shell.css');
  assert.match(admin, /\.admin-topbar \{[^}]*min-height: 60px;/s, 'admin topbar height');
  assert.match(admin, /\.admin-topbar \{[^}]*padding: 8px;/s, 'admin topbar block padding');
  assert.match(admin, /\.account-summary \{[^}]*min-height: 44px;/s,
    'the 44px account control sets the bar height and must not shrink');
  const design = read('design.css');
  assert.match(design, /\.topbar:not\(\.admin-topbar\) \{[^}]*height: 60px;/s, 'legacy topbar height');
  assert.match(design, /scroll-padding-top: 72px;/, 'legacy scroll padding follows 60 + 12');
  assert.match(read('catalog-browser.css'), /\+ 72px\)/, 'catalog toolbar follows 60 + 12');
  assert.match(read('pos.css'), /\.pos \.basket \{ position:sticky; top:92px/,
    'POS basket follows 60 + 32');
  assert.match(read('care.css'), /scroll-padding-block:88px;/,
    'care scroll padding follows 60 + 18 + 10');
});
