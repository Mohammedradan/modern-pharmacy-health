import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const publicDir = new URL('../public/', import.meta.url);
const read = name => readFileSync(new URL(name, publicDir), 'utf8');

const ADMIN_PAGES = [
  'admin.html', 'pos.html', 'operations.html', 'inventory.html', 'catalog-browser.html',
  'purchasing.html', 'receiving.html', 'prescriptions.html',
  'customer-account-admin.html', 'staff-support.html', 'courier.html',
  'staff-admin.html', 'branches-admin.html', 'reports.html',
  'settings-admin.html', 'audit-logs.html', 'categories-admin.html',
  'publishing-admin.html', 'entities-admin.html'
];

const NEW_PAGES = ['staff-admin.html', 'branches-admin.html', 'reports.html',
  'settings-admin.html', 'audit-logs.html', 'categories-admin.html',
  'publishing-admin.html', 'entities-admin.html'];

test('every admin page loads the executive shell stylesheet', () => {
  for (const page of ADMIN_PAGES) {
    const html = read(page);
    assert.match(html, /admin-shell\.css/, `${page} must load admin-shell.css`);
    assert.match(html, /platform-shell\.css/, `${page} must keep platform-shell.css`);
  }
});

test('all public HTML stylesheets carry the current WebView cache version', () => {
  const publicDir = new URL('../public/', import.meta.url);
  const pages = readdirSync(publicDir).filter(name => name.endsWith('.html'));
  for (const page of pages) {
    const html = readFileSync(new URL(page, publicDir), 'utf8');
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+\.css(?:\?[^\"]*)?)"/g)];
    assert.ok(links.length, `${page} should load at least one stylesheet`);
    for (const [, href] of links) {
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

test('mobile RTL drawer anchors to the right and closes on backdrop or link selection', () => {
  const styles = read('platform-shell.css');
  assert.match(styles, /\.nav-drawer\s*\{[^}]*inset-inline-end:\s*0;[^}]*inset-inline-start:\s*auto;[^}]*transform:\s*translateX\(100%\);/s);
  assert.match(styles, /\.nav-drawer::backdrop\s*\{[^}]*background:/s);
  assert.match(styles, /\.nav-drawer \.sidebar-links a \{ min-height: 44px; \}/);
  for (const script of ['platform-shell.js', 'admin-shell.js']) {
    const source = read(script);
    assert.match(source, /event\.target\.closest\('\.sidebar-links a'\) && drawer\.open\) drawer\.close\(\)/,
      `${script} must close the drawer after selecting a link`);
    assert.match(source, /event\.target === drawer\) drawer\.close\(\)/,
      `${script} must close the drawer after backdrop selection`);
  }
});

test('dashboard KPI categories and alert states keep semantic colors', () => {
  const home = read('platform-home.js');
  const styles = read('platform-home.css');
  assert.match(home, /category: 'orders'/);
  assert.match(home, /category: 'sales'/);
  assert.match(home, /category: 'inventory'/);
  assert.match(home, /category: 'service'/);
  for (const state of ['orders', 'sales', 'inventory', 'service', 'fresh', 'warning', 'critical']) {
    assert.match(styles, new RegExp(`\\.kpi-card\\.kpi-${state}\\s*\\{`));
  }
  assert.match(styles, /font-size: 30px;/);
  assert.match(styles, /font-size: 26px;/);
});

test('every admin page script starts the admin shell workspace', () => {
  const scripts = {
    'admin.html': 'platform-home.js',
    'pos.html': 'pos.js',
    'operations.html': 'operations.js',
    'inventory.html': 'inventory.js',
    'catalog-browser.html': 'catalog-browser.js',
    'purchasing.html': 'purchasing.js',
    'receiving.html': 'receiving.js',
    'prescriptions.html': 'prescriptions.js',
    'customer-account-admin.html': 'customer-account-admin.js',
    'staff-support.html': 'staff-support.js',
    'courier.html': 'courier.js',
    'staff-admin.html': 'staff-admin.js',
    'branches-admin.html': 'branches-admin.js',
    'reports.html': 'reports.js',
    'settings-admin.html': 'settings-admin.js',
    'audit-logs.html': 'audit-logs.js',
    'categories-admin.html': 'categories-admin.js',
    'publishing-admin.html': 'publishing-admin.js',
    'entities-admin.html': 'entities-admin.js'
  };
  for (const [page, script] of Object.entries(scripts)) {
    const source = read(script);
    assert.match(source, /\{\s*shell:\s*'admin'\s*\}/,
      `${script} must pass {shell:'admin'} to startWorkspace`);
  }
});

test('admin shell navigation groups cover every console page exactly once', () => {
  const shell = read('admin-shell.js');
  const navBlock = shell.slice(shell.indexOf('const NAV_GROUPS'), shell.indexOf('];', shell.indexOf('const NAV_GROUPS')));
  const grouped = [...navBlock.matchAll(/'\/([^']+\.html)'/g)].map(match => match[1]);
  const expected = [
    'admin.html', 'reports.html', 'pos.html',
    'operations.html', 'prescriptions.html', 'courier.html', 'staff-support.html',
    'catalog-browser.html', 'inventory.html', 'purchasing.html', 'receiving.html',
    'staff-admin.html', 'branches-admin.html', 'customer-account-admin.html',
    'settings-admin.html', 'audit-logs.html',
    'categories-admin.html', 'publishing-admin.html', 'entities-admin.html'
  ];
  assert.deepEqual([...grouped].sort(), [...expected].sort());
  assert.equal(new Set(grouped).size, grouped.length, 'no page may appear twice');
});

test('admin shell wires the branch switcher, quick actions and account menu', () => {
  const shell = read('admin-shell.js');
  assert.match(shell, /admin\/branch-context/);
  assert.match(shell, /PATCH/);
  assert.match(shell, /admin-shell-message/);
  assert.match(shell, /openPasswordDialog|logout/);
  assert.match(shell, /dialog|Drawer|drawer/i);
});

test('no admin page ships the legacy demo scaffolding or hidden UI traps', () => {
  for (const page of ADMIN_PAGES) {
    const html = read(page);
    assert.doesNotMatch(html, /app\.js/, `${page} must not load the legacy app.js`);
    assert.doesNotMatch(html, /data-act=/, `${page} must not use data-act toggles`);
    assert.doesNotMatch(html, /demo-roles/, `${page} must not ship demo roles`);
    assert.doesNotMatch(html, /type="password"/,
      `${page} must create password fields from JS only (session-test rule)`);
  }
});

test('new console pages follow the protected-page contract', () => {
  for (const page of NEW_PAGES) {
    const html = read(page);
    const scripts = [...html.matchAll(/<script type="module" src="\/([^"]+)"><\/script>/g)]
      .map(match => match[1]);
    const first = scripts[0];
    assert.equal(first, page.replace(/\.html$/, '.js'),
      `${page} must load its own script first`);
    const source = read(first);
    assert.match(source, /import\s*\{[^}]*startWorkspace[^}]*\}\s*from\s*'\.\/platform-shell\.js'/,
      `${first} must import startWorkspace from platform-shell.js`);
    assert.match(source, /startWorkspace\(/);
    assert.doesNotMatch(source, /api\.(login|logout|session)\(/);
    assert.doesNotMatch(source, /localStorage|sessionStorage/);
    assert.match(html, /<main[^>]*hidden/);
  }
});

test('executive dashboard keeps the regression-guard hooks intact', () => {
  const html = read('admin.html');
  assert.match(html, /platform-home\.js/);
  assert.match(html, /id="shortcuts"/);
  assert.match(html, /href="\/platform-shell\.css\?v=20261220c"/);
  const home = read('platform-home.js');
  assert.match(home, /startWorkspace\(/);
  assert.match(home, /\{\s*shell:\s*'admin'\s*\}/);
});

test('topbar page titles use the dark brand green and the legacy bar reads as a white topbar', () => {
  // Visual reference: white topbar with a light bottom line and the page title
  // in the dark heading green (#004d40 via --brand-hover).
  const admin = read('admin-shell.css');
  assert.match(admin,
    /\.admin-topbar \.breadcrumb \.crumb\.current\s*\{[^}]*color:\s*var\(--brand-hover\)/s);
  const designStyles = read('design.css');
  assert.match(designStyles,
    /\.topbar:not\(\.admin-topbar\)\s*\{[^}]*background:\s*var\(--surface\);[^}]*border-bottom:\s*1px solid var\(--line\);/s);
  assert.match(designStyles,
    /\.topbar:not\(\.admin-topbar\) h1\s*\{\s*color:\s*var\(--brand-hover\);\s*\}/);
});

test('storefront consumes the published checkout settings', () => {
  const script = read('storefront.js');
  assert.match(script, /storefront\/public-settings/);
  assert.match(script, /intakeClosed/);
  assert.match(script, /deliveryFeeMinor/);
  assert.match(script, /minimumOrderMinor/);
  assert.match(script, /announcement/);
  assert.match(script, /maintenanceMode/);
  const html = read('storefront.html');
  assert.match(html, /announcement-banner/);
  assert.match(html, /orders-paused/);
  const css = read('shop.css');
  assert.match(css, /announcement-banner/);
});


test('admin drawer stacks full-width touch rows and pins its account footer above the safe area', () => {
  const platform = read('platform-shell.css');
  const admin = read('admin-shell.css');
  assert.match(platform, /\.nav-drawer \.sidebar-links\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior-y:\s*contain;/s);
  assert.match(platform, /\.nav-drawer \.sidebar-account\s*\{[^}]*flex:\s*0 0 auto;[^}]*padding-bottom:[^}]*safe-area-inset-bottom/s);
  assert.match(admin, /\.admin-shell \.nav-drawer\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*height:\s*100dvh;[^}]*overflow:\s*hidden;/s);
  assert.match(admin, /\.admin-shell \.nav-drawer \.nav-group\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*width:\s*100%/s);
  assert.match(admin, /\.admin-shell \.nav-drawer \.nav-group a\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*44px/s);
  assert.match(admin, /\.admin-shell \.nav-drawer \.sidebar-account \.logout\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*44px;[^}]*color:\s*(?:var\(--rail-danger\)|#ffb4ab)/i);
});


test('shared platform dialogs use the modern responsive modal system', () => {
  const design = read('design.css');
  const pos = read('pos.css');
  const purchasing = read('purchasing.css');
  assert.match(design, /dialog\.form-dialog > form > h2:first-child/);
  assert.match(design, /backdrop-filter:\s*blur\(6px\)/);
  assert.match(design, /max-height:\s*min\(88dvh, 860px\)/);
  assert.match(design, /dialog\.form-dialog \.dialog-actions[^}]*border-top:\s*1px solid var\(--line\)/s);
  assert.match(pos, /\.pos dialog\.form-dialog > header[^}]*background:\s*linear-gradient/s);
  assert.doesNotMatch(pos, /\.pos \.product, \.pos dialog\.form-dialog \{ padding:12px \}/);
  assert.match(purchasing, /\.form-dialog\.supplier-dialog h2[^}]*font-size:\s*var\(--text-title\)/s);
});
