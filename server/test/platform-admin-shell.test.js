import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const publicDir = new URL('../public/', import.meta.url);
const read = name => readFileSync(new URL(name, publicDir), 'utf8');

const ADMIN_PAGES = [
  'admin.html', 'operations.html', 'inventory.html', 'catalog-browser.html',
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

test('every admin page script starts the admin shell workspace', () => {
  const scripts = {
    'admin.html': 'platform-home.js',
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
    'admin.html', 'reports.html',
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
  assert.match(html, /href="\/platform-shell\.css"/);
  const home = read('platform-home.js');
  assert.match(home, /startWorkspace\(/);
  assert.match(home, /\{\s*shell:\s*'admin'\s*\}/);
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
