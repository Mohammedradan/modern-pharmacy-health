import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const publicDir = new URL('../public/', import.meta.url);
const read = name => readFileSync(new URL(name, publicDir), 'utf8');

const ADMIN_PAGES = [
  'admin.html', 'pos.html', 'operations.html', 'inventory.html', 'catalog-browser.html',
  'purchasing.html', 'receiving.html', 'prescriptions.html', 'customer-account-admin.html',
  'staff-support.html', 'courier.html', 'staff-admin.html', 'branches-admin.html',
  'reports.html', 'settings-admin.html', 'audit-logs.html', 'categories-admin.html',
  'publishing-admin.html', 'entities-admin.html'
];

// The phone layer is one scoped block, so every compact rule below is proven to
// live inside `@media (max-width: 768px)` and cannot leak into desktop.
const { mobile, desktop } = (() => {
  const source = read('admin-mobile.css');
  const start = source.indexOf('@media (max-width: 768px)');
  assert.ok(start >= 0, 'admin-mobile.css must scope its rules to the phone breakpoint');
  assert.equal(source.indexOf('@media (max-width: 768px)', start + 1), -1,
    'admin-mobile.css must keep a single phone block');
  const tailStart = source.indexOf('@media (min-width: 769px)', start);
  assert.ok(tailStart > start, 'admin-mobile.css must keep a desktop-only tail');
  return { mobile: source.slice(start, tailStart), desktop: source.slice(tailStart) };
})();

test('every admin page loads the mobile density layer after care.css', () => {
  for (const page of ADMIN_PAGES) {
    const html = read(page);
    const mobile_at = html.indexOf('admin-mobile.css');
    assert.ok(mobile_at > 0, `${page} must load admin-mobile.css`);
    assert.ok(html.indexOf('care.css') < mobile_at, `${page} must load admin-mobile.css after care.css`);
    assert.match(html, /admin-mobile\.css\?v=20261220c/, `${page} must cache-bust admin-mobile.css`);
  }
});

test('compact mobile bar and topbar targets shrink to 34px on phones', () => {
  assert.match(mobile, /\.shell \.mobile-bar \{[^}]*height: 52px;[^}]*padding: 0 12px;/s);
  assert.match(mobile, /\.mobile-bar \.open-nav \{[^}]*width: 34px !important;[^}]*height: 34px !important;/s);
  assert.match(mobile, /\.mobile-bar \.open-nav \.icon \{[^}]*width: 18px;[^}]*height: 18px;/s);
  assert.match(mobile, /\.mobile-bar \.app-brand img \{[^}]*width: 30px;[^}]*height: 30px;/s);
  // The standalone user row is gone: the trigger is an avatar-only 30px pill.
  assert.match(mobile, /\.admin-shell \.admin-topbar \.account-summary \{[^}]*width: 30px;[^}]*height: 30px;/s);
  assert.match(mobile, /\.admin-shell \.admin-topbar \.account-who \{ display: none; \}/);
  assert.match(mobile, /\.admin-shell \.admin-topbar \.breadcrumb \{ display: none; \}/);
});

test('branch selector and quick actions collapse into two compact rows', () => {
  assert.match(mobile, /\.admin-shell \.admin-topbar \.branch-switcher \{[^}]*min-height: 36px;/s);
  assert.match(mobile, /\.admin-shell \.admin-topbar \.branch-switcher select \{[^}]*height: 34px !important;[^}]*font-size: 13px !important;/s);
  assert.match(mobile, /\.admin-shell \.admin-topbar \.topbar-actions \{[^}]*gap: var\(--s2\);[^}]*flex-wrap: nowrap;/s);
  assert.match(mobile, /\.topbar-actions \.topbar-action \{[^}]*min-height: 34px !important;[^}]*padding: 6px 10px;[^}]*font-size: 12\.5px;/s);
  assert.match(mobile, /\.admin-shell \.admin-topbar \.topbar-action \.icon \{[^}]*width: 15px;[^}]*height: 15px;/s);
});

test('the welcome card becomes a 32px title row with a short date', () => {
  assert.match(mobile, /\.admin-shell \.page\.dashboard \.dashboard-heading \{[^}]*height: 32px;[^}]*background: none;/s);
  assert.match(mobile, /\.admin-shell \.page\.dashboard \.dashboard-heading p \{ display: none; \}/);
  assert.match(mobile, /\.dashboard-heading \.today \{[^}]*font-size: 12px;/s);
  assert.match(mobile, /\.today \.today-short \{ display: inline; \}/);
  const home = read('platform-home.js');
  assert.match(home, /#today \.today-full/);
  assert.match(home, /#today \.today-short/);
  const html = read('admin.html');
  assert.match(html, /class="today-short"/);
  assert.match(html, /class="today-full"/);
  // The owner/branch line is still rendered for desktop, just hidden on phones.
  assert.match(html, /id="branch-context"/);
});

test('KPI tiles stay number-first, dense and visually straight on phones', () => {
  assert.match(mobile, /\.kpis \{[^}]*gap: var\(--s2\);[^}]*margin-bottom: 12px;/s);
  assert.match(mobile, /\.kpi-card \{[^}]*padding: 10px 12px;[^}]*border-inline-start: 0;/s);
  assert.match(mobile, /\.kpi-card::before \{[^}]*width: 3px;[^}]*background: var\(--kpi-accent\);/s);
  assert.match(mobile, /\.kpi-card > \.icon \{[^}]*width: 28px;[^}]*height: 28px;/s);
  assert.match(mobile, /\.kpi-label \{[^}]*font-size: 12px;/s);
  assert.match(mobile, /\.kpi-value \{[^}]*font-size: 21px;[^}]*font-weight: 700;[^}]*font-variant-numeric: tabular-nums;/s);
  // Desktop KPI typography is untouched.
  const homeCss = read('platform-home.css');
  assert.match(homeCss, /\.kpi-value \{[^}]*font-size: 30px;/s);
});

test('bottom dock stays under 60px and honours the safe-area inset', () => {
  assert.match(mobile, /\.care-dock \{[^}]*padding: 4px 4px calc\(4px \+ env\(safe-area-inset-bottom, 0px\)\);/s);
  assert.match(mobile, /\.care-dock a,\s*\.care-dock button \{[^}]*min-height: 44px !important;[^}]*font-size: 10\.5px;/s);
  assert.match(mobile, /\.care-dock \.icon \{[^}]*width: 19px;[^}]*height: 19px;/s);
});

test('very narrow phones keep the compact glyph instead of hiding it', () => {
  const source = read('admin-mobile.css');
  const narrow = source.slice(source.indexOf('@media (max-width: 360px)'));
  assert.match(narrow, /\.kpi-card > \.icon \{[^}]*display: block;[^}]*width: 26px;[^}]*height: 26px;/s);
  assert.ok(source.indexOf('@media (max-width: 360px)') > source.indexOf('@media (max-width: 768px)'),
    'the 360px refinement must come after the 768px layer to win the cascade');
});

test('desktop rules are declared outside the phone block', () => {
  assert.match(desktop, /\.today \.today-short \{ display: none; \}/);
  for (const selector of ['.kpi-card', '.kpi-value', '.dashboard-heading', '.admin-topbar', '.care-dock', '.mobile-bar']) {
    assert.ok(!desktop.includes(selector + ' '), `desktop tail must not override ${selector}`);
  }
});

test('branch switcher drops the code suffix only on phones', () => {
  const shell = read('admin-shell.js');
  assert.match(shell, /matchMedia\('\(max-width: 768px\)'\)/);
  assert.match(shell, /compactLabel\.matches \? branch\.name : `\$\{branch\.name\} — \$\{branch\.code\}`/);
  assert.match(shell, /select\.title = 'الفرع النشط'/);
});

test('no page shell regresses its cache-busted stylesheet set', () => {
  const pages = readdirSync(publicDir).filter(name => name.endsWith('.html'));
  for (const page of pages) {
    const html = readFileSync(new URL(page, publicDir), 'utf8');
    for (const [, href] of html.matchAll(/<link rel="stylesheet" href="([^"]+\.css(?:\?[^"]*)?)"/g)) {
      const version = href.startsWith('/storefront.css')
        ? /\?v=20261220c$/
        : /^\/design\.css/.test(href)
          ? /\?v=20261221a$/
          : /^\/(?:admin-shell|care|pos|catalog-browser)\.css/.test(href)
            ? /\?v=20261220d$/
            : /^\/(?:platform-shell|platform-home|treatment-request|admin-mobile)\.css/.test(href)
              ? /\?v=20261220c$/
              : /^\/auth\.css/.test(href)
                ? /\?v=20261220a$/
                : /^\/admin-pages\.css/.test(href)
                  ? /\?v=20261224a$/
                  : page === 'entity-portal.html' && href.startsWith('/entity-portal.css')
                  ? /\?v=20261217b$/
                  : page === 'customer-prescriptions.html' && href.startsWith('/prescription-upload.css')
                    ? /\?v=20261217c$/
                    : page === 'customer-support.html' && href.startsWith('/support.css')
                      ? /\?v=20261217c$/ : /\?v=20261217b$/;
      assert.match(href, version, `${page} stylesheet ${href} must be cache-busted`);
    }
  }
});
