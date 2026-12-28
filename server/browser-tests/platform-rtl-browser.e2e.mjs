import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DatabaseSync } from 'node:sqlite';
import { registerEntity, decideEntityProfile } from '../src/platform/entities/service.js';
import { createOffer, adminDecideOffer } from '../src/platform/entities/offers.js';

const serverDir = fileURLToPath(new URL('../', import.meta.url));
const viewports = [
  { name: 'phone-360x800', width: 360, height: 800, mobile: true },
  { name: 'phone-412x915', width: 412, height: 915, mobile: true },
  { name: 'phone-375x812', width: 375, height: 812, mobile: true },
  { name: 'phone-390x844', width: 390, height: 844, mobile: true },
  { name: 'tablet-768x1024', width: 768, height: 1024, mobile: true },
  { name: 'landscape-844x390', width: 844, height: 390, mobile: true },
  { name: 'desktop-1440x900', width: 1440, height: 900, mobile: false }
];

function parseSeedAccount(output, label) {
  const line = output.split(/\r?\n/).find(value => value.startsWith(label + ':'));
  const match = line?.match(/^[^:]+:\s*(\+\d{8,16})\s+([A-Za-z0-9_-]{20,})\s*$/);
  assert.ok(match, 'seed-demo must print the synthetic ' + label + ' account exactly once');
  return { identifier: match[1], password: match[2] };
}

async function reservePorts() {
  const servers = [createServer(), createServer()];
  try {
    await Promise.all(servers.map(server => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    })));
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => {
      if (!server.listening) return resolve();
      server.close(resolve);
    })));
  }
}

async function waitForWebServer(child, url, output) {
  const deadline = Date.now() + 40_000;
  let lastError = 'not ready';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error('platform server exited (' + child.exitCode + ').\n' + output.join(''));
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
      lastError = 'HTTP ' + response.status;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('platform web server did not become ready: ' + lastError + '\n' + output.join(''));
}

async function visibleWorkspace(page) {
  await page.waitForFunction(() => {
    const main = document.querySelector('main');
    if (main) return !main.hidden && getComputedStyle(main).display !== 'none';
    const root = document.querySelector('#root');
    return Boolean(root?.firstElementChild && !root.querySelector('.message'));
  }, undefined, { timeout: 20_000 });
}

async function signIn(browser, baseUrl, credentials) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    const diagnostics = [];
    page.on('pageerror', error => diagnostics.push('pageerror: ' + error.message));
    page.on('console', message => {
      if (message.type() === 'error') diagnostics.push('console: ' + message.text());
    });
    page.on('requestfailed', request => diagnostics.push(
      'request failed: ' + request.method() + ' ' + request.url() + ' — ' + (request.failure()?.errorText || 'unknown')
    ));

    await page.goto(baseUrl + '/app/login', { waitUntil: 'domcontentloaded' });
    const identifier = page.locator('input[name="identifier"]');
    try {
      await identifier.waitFor({ state: 'visible', timeout: 12_000 });
    } catch {
      // The shared auth form hides its fields and exposes Retry when the first
      // session read fails. Retry only that read; never replay a login POST.
      const retry = page.locator('#retry');
      if (await retry.isVisible().catch(() => false)) {
        await retry.click();
        await identifier.waitFor({ state: 'visible', timeout: 12_000 });
      } else {
        const mainText = await page.locator('main').innerText().catch(() => '(main unavailable)');
        throw new Error(
          'login form did not become visible; URL=' + page.url() +
          '; main=' + mainText +
          '; browser diagnostics=' + diagnostics.join(' | ')
        );
      }
    }
    await identifier.fill(credentials.identifier);
    await page.locator('#password').fill(credentials.password);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(url => url.pathname !== '/app/login', { timeout: 20_000 });
    await visibleWorkspace(page);
    return await context.storageState();
  } finally {
    await context.close();
  }
}

async function inspectRtlAndOverflow(page, label) {
  const result = await page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    const main = document.querySelector('main') || document.querySelector('#root')?.firstElementChild;
    const viewportWidth = root.clientWidth || window.innerWidth;
    const leaking = [];

    if (main) {
      for (const element of [main, ...main.querySelectorAll('*')]) {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const style = getComputedStyle(element);
        if (style.position === 'absolute' || style.position === 'fixed') continue;

        let ancestor = element.parentElement;
        let contained = false;
        while (ancestor && ancestor !== body && ancestor !== root) {
          const overflowX = getComputedStyle(ancestor).overflowX;
          if (['auto', 'scroll', 'hidden', 'clip'].includes(overflowX)) {
            contained = true;
            break;
          }
          ancestor = ancestor.parentElement;
        }
        if (!contained && (rect.left < -1 || rect.right > viewportWidth + 1)) {
          leaking.push({
            tag: element.tagName.toLowerCase(),
            id: element.id || '',
            className: typeof element.className === 'string' ? element.className : '',
            left: Math.round(rect.left),
            right: Math.round(rect.right)
          });
        }
      }
    }

    return {
      lang: root.lang.toLowerCase().split('-')[0],
      dir: root.getAttribute('dir'),
      computedDirection: getComputedStyle(root).direction,
      mainDirection: main ? getComputedStyle(main).direction : null,
      viewportWidth,
      rootScrollWidth: root.scrollWidth,
      bodyScrollWidth: body.scrollWidth,
      leaking: leaking.slice(0, 8)
    };
  });

  assert.equal(result.lang, 'ar', label + ': document language must be Arabic');
  assert.equal(result.dir, 'rtl', label + ': document dir attribute must be rtl');
  assert.equal(result.computedDirection, 'rtl', label + ': computed root direction must be rtl');
  assert.equal(result.mainDirection, 'rtl', label + ': main workspace direction must be rtl');
  assert.ok(
    result.rootScrollWidth <= result.viewportWidth + 1,
    label + ': documentElement horizontal overflow (' + result.rootScrollWidth + 'px > ' + result.viewportWidth + 'px)'
  );
  assert.ok(
    result.bodyScrollWidth <= result.viewportWidth + 1,
    label + ': body horizontal overflow (' + result.bodyScrollWidth + 'px > ' + result.viewportWidth + 'px)'
  );
  assert.deepEqual(result.leaking, [], label + ': visible content escapes the viewport');
}

const routeAliases = {
  '/storefront.html': '/app/store',
  '/login.html': '/app/login',
  '/register.html': '/app/register',
  '/enroll.html': '/app/enroll',
  '/admin.html': '/app/dashboard',
  '/pos.html': '/app/pos',
  '/operations.html': '/app/orders',
  '/inventory.html': '/app/inventory',
  '/catalog-browser.html': '/app/catalog',
  '/purchasing.html': '/app/purchasing',
  '/receiving.html': '/app/receiving',
  '/prescriptions.html': '/app/review',
  '/customer-account-admin.html': '/app/customers',
  '/staff-support.html': '/app/support',
  '/courier.html': '/app/courier',
  '/staff-admin.html': '/app/staff',
  '/branches-admin.html': '/app/branches',
  '/reports.html': '/app/reports',
  '/settings-admin.html': '/app/settings',
  '/audit-logs.html': '/app/audit',
  '/categories-admin.html': '/app/categories',
  '/publishing-admin.html': '/app/publishing',
  '/entities-admin.html': '/app/entities',
  '/entity-portal.html': '/app/entity',
  '/treatment-request.html': '/app/care',
  '/customer-prescriptions.html': '/app/care',
  '/customer-support.html': '/app/help'
};

async function checkPage(page, baseUrl, route, errors) {
  const target = new URL(route, baseUrl);
  await page.goto(target.href, { waitUntil: 'domcontentloaded' });
  await visibleWorkspace(page);
  const actualPath = new URL(page.url()).pathname;
  const expectedPath = routeAliases[target.pathname] || target.pathname;
  assert.equal(actualPath, expectedPath, route + ': route should resolve to its authorized workspace');
  await page.evaluate(() => document.fonts?.ready.then(() => true) ?? true);
  const size = page.viewportSize();
  await inspectRtlAndOverflow(page, route + ' @ ' + size.width + 'x' + size.height);
  assert.deepEqual(errors, [], route + ': no uncaught browser JavaScript errors');
}

test('T6 — RTL browser acceptance across phone, tablet, landscape and desktop viewports', async t => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'modern-pharmacy-ui-t6-'));
  const databasePath = join(temporaryRoot, 'demo.sqlite');
  const privateFiles = join(temporaryRoot, 'private');
  const [webPort, apiPort] = await reservePorts();
  const baseUrl = 'http://127.0.0.1:' + webPort;
  const environment = {
    ...process.env,
    NODE_ENV: 'test',
    PHARMACY_V1_DB: databasePath,
    PHARMACY_PRIVATE_FILES_DIR: privateFiles,
    PHARMACY_WEB_HOST: '127.0.0.1',
    PHARMACY_WEB_PORT: String(webPort),
    PHARMACY_PLATFORM_PORT: String(apiPort),
    PHARMACY_SECURE_COOKIES: 'false',
    PHARMACY_AUTH_THROTTLE_SECRET: randomBytes(32).toString('hex'),
    PHARMACY_WEBHOOK_SECRET_KEY: randomBytes(32).toString('hex')
  };

  let server;
  let browser;
  const serverOutput = [];
  t.after(async () => {
    await browser?.close().catch(() => {});
    if (server && server.exitCode === null) {
      await new Promise(resolve => {
        const timeout = setTimeout(resolve, 6_000);
        server.once('exit', () => {
          clearTimeout(timeout);
          resolve();
        });
        server.kill('SIGTERM');
      });
      if (server.exitCode === null) server.kill('SIGKILL');
    }
    await rm(temporaryRoot, { recursive: true, force: true });
  });

  const seeded = spawnSync(process.execPath, ['seed-demo.mjs'], {
    cwd: serverDir,
    env: environment,
    encoding: 'utf8',
    timeout: 120_000
  });
  assert.equal(seeded.status, 0, 'seed-demo failed:\n' + seeded.stdout + '\n' + seeded.stderr);

  const owner = parseSeedAccount(seeded.stdout, 'المالك');
  const customer = parseSeedAccount(seeded.stdout, 'العميل');
  const supplier = { identifier: '+967770900008', password: randomBytes(24).toString('base64url') };
  const fixtureDb = new DatabaseSync(databasePath);
  try {
    fixtureDb.exec('PRAGMA foreign_keys=ON');
    const ownerId = fixtureDb.prepare('SELECT id FROM users WHERE phone=?').get(owner.identifier).id;
    const entity = await registerEntity(fixtureDb, { categoryCode: 'company', ownerName: 'مسؤول اختبار',
      phone: supplier.identifier, password: supplier.password, fields: { businessName: 'شركة تجريبية', licenseNumber: 'TEST-1' } });
    decideEntityProfile(fixtureDb, { actorUserId: ownerId, profileId: entity.profileId, decision: 'approve', note: 'اعتماد جهة تجريبية' });
    const offer = createOffer(fixtureDb, { profileId: entity.profileId, title: 'عرض تجريبي', discountPercent: 10,
      startsAt: new Date(Date.now() - 86400000).toISOString() });
    if (offer.status === 'pending_review') adminDecideOffer(fixtureDb, { actorUserId: ownerId, offerId: offer.offerId, action: 'approve', note: 'اعتماد جهة تجريبية' });
  } finally { fixtureDb.close(); }


  server = spawn(process.execPath, ['start-platform.mjs'], {
    cwd: serverDir,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  server.stdout.on('data', chunk => serverOutput.push(chunk.toString()));
  server.stderr.on('data', chunk => serverOutput.push(chunk.toString()));
  await waitForWebServer(server, baseUrl + '/login.html', serverOutput);

  // Optional local browser override; CI uses Playwright's pinned Chromium.
  browser = await chromium.launch({ headless: true, ...(process.env.PHARMACY_TEST_CHROMIUM ? { executablePath: process.env.PHARMACY_TEST_CHROMIUM, args: ['--no-sandbox'] } : {}) });
  const ownerState = await signIn(browser, baseUrl, owner);
  const customerState = await signIn(browser, baseUrl, customer);

  await t.test('customer account dialog fits, traps focus and restores its trigger', async suite => {
    // The store dock trigger is display:none above 991px (the desktop header
    // links to the profile view instead), so the desktop pass opens the same
    // PatientMenu dialog from its care-page header trigger, visible at every
    // width. Both triggers render the identical care-account-dialog.
    for (const viewport of [
      { name: 'phone', width: 390, height: 844, mobile: true, route: '/app/store', trigger: '.customer-layout .shop-dock-account' },
      { name: 'desktop', width: 1440, height: 900, mobile: false, route: '/app/care', trigger: '.care-menu-trigger' }
    ]) for (const theme of ['light', 'dark']) {
      await suite.test(viewport.name + ' / ' + theme, async () => {
        const context = await browser.newContext({
          storageState: customerState,
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.mobile,
          hasTouch: viewport.mobile,
          deviceScaleFactor: 1,
          locale: 'ar-YE',
          reducedMotion: 'reduce'
        });
        try {
          await context.addInitScript(value => localStorage.setItem('pharmacy-theme', value), theme);
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await checkPage(page, baseUrl, viewport.route, errors);
          const trigger = page.locator(viewport.trigger);
          await trigger.waitFor({ state: 'visible' });
          await trigger.click();
          const dialog = page.locator('dialog.care-account-dialog[open]');
          await dialog.waitFor({ state: 'visible' });
          await dialog.getByRole('heading', { name: 'حسابي' }).waitFor({ state: 'visible' });
          assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
          const metrics = await dialog.evaluate(node => {
            const r = node.getBoundingClientRect();
            const root = document.documentElement;
            const close = node.querySelector('.ui-dialog-close')?.getBoundingClientRect();
            return {
              width: r.width, height: r.height, left: r.left, right: r.right,
              top: r.top, bottom: r.bottom, viewportWidth: root.clientWidth,
              viewportHeight: root.clientHeight, scrollWidth: node.scrollWidth,
              direction: getComputedStyle(node).direction,
              accountLinkDirection: getComputedStyle(node.querySelector('.care-account-link')).flexDirection,
              position: getComputedStyle(node).position,
              labelled: Boolean(node.getAttribute('aria-labelledby')),
              closeVisible: Boolean(close && close.width >= 40 && close.height >= 40 &&
                close.top >= r.top - 1 && close.bottom <= r.bottom + 1),
              focusedInside: node.contains(document.activeElement)
            };
          });
          assert.ok(metrics.labelled, 'dialog must have an accessible name');
          assert.equal(metrics.direction, 'rtl');
          assert.equal(metrics.accountLinkDirection, 'row',
            'mobile dock layout must not leak into account dialog navigation');
          if (viewport.mobile) assert.equal(metrics.position, 'fixed', 'phone dialogs use the bottom-sheet presentation');
          assert.ok(metrics.width > 0 && metrics.height > 0);
          assert.ok(metrics.left >= -1 && metrics.right <= metrics.viewportWidth + 1,
            'dialog escapes horizontal viewport: ' + JSON.stringify(metrics));
          assert.ok(metrics.top >= -1 && metrics.bottom <= metrics.viewportHeight + 1,
            'dialog escapes vertical viewport: ' + JSON.stringify(metrics));
          assert.ok(metrics.scrollWidth <= metrics.width + 2, 'dialog horizontal overflow: ' + JSON.stringify(metrics));
          assert.ok(metrics.closeVisible, 'close control must be visible and usable');
          assert.ok(metrics.focusedInside, 'opening moves focus inside');
          const artifactDir = process.env.PHARMACY_DIALOG_ARTIFACT_DIR || join(temporaryRoot, 'dialog-audit');
          await mkdir(artifactDir, { recursive: true });
          await page.screenshot({ path: join(artifactDir, 'customer-account-' + viewport.name + '-' + theme + '.png'), animations: 'disabled' });
          // At the wrap boundary headless Chrome puts one sequential stop on
          // the browser UI (activeElement === body) before the next Tab
          // re-enters the dialog at its first control. That stop is not an
          // escape into the page: landing on any background control fails.
          const focusContained = () => dialog.evaluate(node =>
            node.contains(document.activeElement) || document.activeElement === document.body);
          for (let i = 0; i < 12; i++) {
            await page.keyboard.press('Tab');
            assert.ok(await focusContained(), 'Tab must not escape modal to a background control');
          }
          await page.keyboard.press('Shift+Tab');
          assert.ok(await focusContained());
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
          assert.equal(await trigger.evaluate(node => document.activeElement === node), true,
            'Escape must restore focus to the opening control');
          assert.deepEqual(errors, [], 'no browser errors');
        } finally { await context.close(); }
      });
    }
  });

  await t.test('logout revokes server sessions for all protected portals at both phone sizes', async suite => {
    for (const width of [360, 412]) for (const portal of ['owner', 'supplier', 'customer']) {
      await suite.test(`${portal}-${width}`, async () => {
        const credentials = portal === 'owner' ? owner : portal === 'supplier' ? supplier : customer;
        const storageState = await signIn(browser, baseUrl, credentials);
        const context = await browser.newContext({ storageState, viewport: { width, height: width === 360 ? 800 : 915 }, isMobile: true, hasTouch: true });
        const replay = await browser.newContext({ storageState });
        try {
          const page = await context.newPage();
          await page.goto(baseUrl + (portal === 'owner' ? '/app/dashboard' : portal === 'supplier' ? '/app/entity' : '/app/store'), { waitUntil: 'domcontentloaded' });
          await visibleWorkspace(page);
          if (portal === 'owner') {
            await page.locator('.staff-layout > header button.menu').click();
          } else if (portal === 'customer') {
            await page.locator('.customer-layout .shop-dock-account').click();
            const dialog = page.locator('dialog.care-account-dialog[open]');
            for (const label of ['طلباتي', 'رعايتي الصحية', 'الدعم والمحادثات', 'بياناتي', 'العودة إلى المتجر'])
              assert.ok(await dialog.getByRole('link', { name: new RegExp(label) }).isVisible(), label);
            await page.keyboard.press('Escape');
            assert.equal(await dialog.count(), 0, 'Escape closes the dialog');
            await page.locator('.customer-layout .shop-dock-account').click();
            await page.locator('dialog.care-account-dialog[open] .care-account-logout').click();
          } else if (portal === 'supplier') {
            await page.locator('.entity-offer-status').first().waitFor({ state: 'visible' });
            assert.match(await page.locator('.entity-offer-list').innerText(), /منشور/);
            await page.locator('.entity-account-trigger').click();
            const dialog = page.locator('dialog.entity-account-dialog[open]');
            await dialog.getByRole('button', { name: 'تسجيل الخروج' }).click();
          } else {
            await page.locator('.customer-layout .shop-dock-account').click();
            const dialog = page.locator('dialog.care-account-dialog[open]');
            for (const label of ['طلباتي', 'رعايتي الصحية', 'الدعم والمحادثات', 'بياناتي', 'العودة إلى المتجر'])
              assert.ok(await dialog.getByRole('link', { name: new RegExp(label) }).isVisible(), label);
            await page.keyboard.press('Escape');
            assert.equal(await dialog.count(), 0, 'Escape closes the dialog');
            await page.locator('.customer-layout .shop-dock-account').click();
            await page.locator('dialog.care-account-dialog[open] .care-account-logout').click();
          }
          await inspectRtlAndOverflow(page, `${portal} ${width}`);
          assert.doesNotMatch(await page.locator('body').innerText(), /[٠-٩۰-۹]|\bpublished\b|Choose File|No file chosen/);
          const logout = portal === 'owner' ? page.locator('.drawer-account button') : portal === 'supplier'
            ? page.locator('dialog.entity-account-dialog[open]').getByRole('button', { name: 'تأكيد تسجيل الخروج' }) : page.locator('dialog.care-account-dialog[open]').getByRole('button', { name: 'تأكيد تسجيل الخروج' });
          assert.ok(await logout.isVisible(), 'logout confirmation action is visible');
          const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/logout') && response.request().method() === 'POST');
          await logout.click();
          const response = await responsePromise;
          assert.equal(response.status(), 204);
          const session = await replay.request.get(baseUrl + '/api/v1/auth/session');
          assert.equal((await session.json()).authenticated, false, 'copied old session is revoked server-side');
        } finally { await replay.close(); await context.close(); }
      });
    }
  });

  await t.test('guest pages remain RTL and fit all supported viewport profiles', async suite => {
    for (const viewport of viewports) {
      await suite.test(viewport.name, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.mobile,
          hasTouch: viewport.mobile,
          deviceScaleFactor: viewport.mobile ? 2 : 1,
          locale: 'ar-YE',
          timezoneId: 'Asia/Aden',
          reducedMotion: 'reduce'
        });
        try {
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          for (const route of ['/storefront.html', '/login.html', '/register.html', '/enroll.html']) {
            await checkPage(page, baseUrl, route, errors);
          }
        } finally {
          await context.close();
        }
      });
    }
  });

  await t.test('storefront and catalog stay RTL and contained in light and dark themes', async suite => {
    for (const theme of ['light', 'dark']) {
      for (const viewport of viewports) {
        await suite.test(theme + ' / ' + viewport.name, async () => {
          const options = {
            viewport: { width: viewport.width, height: viewport.height },
            isMobile: viewport.mobile,
            hasTouch: viewport.mobile,
            deviceScaleFactor: viewport.mobile ? 2 : 1,
            locale: 'ar-YE',
            timezoneId: 'Asia/Aden',
            reducedMotion: 'reduce'
          };
          const guest = await browser.newContext(options);
          const staff = await browser.newContext({ ...options, storageState: ownerState });
          await guest.addInitScript(value => localStorage.setItem('pharmacy-theme', value), theme);
          await staff.addInitScript(value => localStorage.setItem('pharmacy-theme', value), theme);
          try {
            const guestPage = await guest.newPage();
            const guestErrors = [];
            guestPage.on('pageerror', error => guestErrors.push(error.message));
            await checkPage(guestPage, baseUrl, '/storefront.html', guestErrors);

            const staffPage = await staff.newPage();
            const staffErrors = [];
            staffPage.on('pageerror', error => staffErrors.push(error.message));
            await checkPage(staffPage, baseUrl, '/catalog-browser.html', staffErrors);
          } finally {
            await guest.close();
            await staff.close();
          }
        });
      }
    }
  });

  await t.test('all owner-authorized staff workspaces remain RTL without horizontal overflow', async suite => {
    for (const viewport of viewports) {
      await suite.test(viewport.name, async () => {
        const context = await browser.newContext({
          storageState: ownerState,
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.mobile,
          hasTouch: viewport.mobile,
          deviceScaleFactor: viewport.mobile ? 2 : 1,
          locale: 'ar-YE',
          timezoneId: 'Asia/Aden',
          reducedMotion: 'reduce'
        });
        try {
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await checkPage(page, baseUrl, '/admin.html', errors);
          const routes = await page.locator('.staff-layout > aside nav a[href^="/app/"]').evaluateAll(links =>
            [...new Set(links.map(link => new URL(link.href).pathname))]
          );
          assert.ok(routes.length >= 10, 'expected the seeded owner to expose its authorized staff pages, got ' + routes.length);
          for (const route of routes) await checkPage(page, baseUrl, route, errors);
          if (viewport.width <= 991) {
            const menu = page.locator('.staff-layout > header button.menu');
            await menu.tap();
            await page.waitForFunction(() => document.querySelector('.staff-layout dialog.drawer')?.open === true, undefined, { timeout: 15_000 });
            assert.equal(await menu.getAttribute('aria-haspopup'), 'dialog');
            const drawer = page.locator('dialog.drawer');
            assert.ok(await drawer.locator('.drawer-account button').isVisible(), 'drawer logout must be visible');
            for (const toggle of await drawer.locator('.nav-group-toggle').all()) {
              if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.tap();
              const links = drawer.locator('.nav-group-links:not([hidden]) a');
              const boxes = await links.evaluateAll(nodes => nodes.map(node => {
                const rect = node.getBoundingClientRect();
                const parent = node.parentElement.getBoundingClientRect();
                return { y: rect.y, height: rect.height, width: rect.width, parentWidth: parent.width,
                  padding: parseFloat(getComputedStyle(node.parentElement).paddingLeft) + parseFloat(getComputedStyle(node.parentElement).paddingRight) };
              }));
              for (let i = 0; i < boxes.length; i++) {
                assert.ok(boxes[i].width >= boxes[i].parentWidth - boxes[i].padding - 2, 'drawer link must fill its row');
                if (i) assert.ok(boxes[i].y >= boxes[i-1].y + boxes[i-1].height - 1, 'drawer links must not share a row');
              }
            }

            await page.keyboard.press('Escape');
            await page.waitForFunction(() => document.querySelector('.staff-layout dialog.drawer')?.open === false, undefined, { timeout: 15_000 });
          }
        } finally {
          await context.close();
        }
      });
    }
  });

  await t.test('orders, inventory and POS support keyboard interaction and empty states', async () => {
    const context = await browser.newContext({
      storageState: ownerState,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      locale: 'ar-YE',
      timezoneId: 'Asia/Aden',
      reducedMotion: 'reduce'
    });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push('pageerror: ' + error.message));
      page.on('console', message => {
        if (message.type() === 'error') errors.push('console: ' + message.text());
      });
      page.on('response', response => {
        if (response.status() >= 400) errors.push('HTTP ' + response.status() + ' ' + response.url());
      });

      await checkPage(page, baseUrl, '/app/orders', errors);
      await page.getByRole('heading', { name: 'الطلبات والعمليات' }).waitFor({ state: 'visible' });
      const orderNumber = page.locator('.dispatch-number').first();
      if (await orderNumber.count()) {
        await orderNumber.focus();
        await page.keyboard.press('Enter');
        const dialog = page.locator('dialog.dispatch-dialog[open]');
        await dialog.waitFor({ state: 'visible' });
        await dialog.getByRole('heading', { name: /^طلب/ }).waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
      const ordersSearch = page.getByRole('searchbox', { name: 'بحث في الطلبات' });
      await ordersSearch.fill('synthetic-no-order-' + randomBytes(8).toString('hex'));
      await page.locator('.ui-notice.empty').filter({ hasText: 'لا توجد طلبات تطابق البحث أو التصفية الحالية.' }).waitFor({ state: 'visible' });

      await checkPage(page, baseUrl, '/app/inventory', errors);
      await page.getByRole('heading', { name: 'المخزون والدفعات' }).waitFor({ state: 'visible' });
      const batchesTab = page.getByRole('button', { name: 'الدفعات', exact: true });
      await batchesTab.focus();
      await page.keyboard.press('Enter');
      assert.equal(await batchesTab.getAttribute('aria-pressed'), 'true', 'inventory tab is keyboard-operable');
      const inventorySearch = page.getByRole('searchbox', { name: 'بحث في المخزون' });
      await inventorySearch.fill('synthetic-no-stock-' + randomBytes(8).toString('hex'));
      await page.locator('.ui-notice.empty').filter({ hasText: 'لا توجد سجلات مطابقة.' }).waitFor({ state: 'visible' });

      await checkPage(page, baseUrl, '/app/pos', errors);
      await page.getByRole('heading', { name: 'نقطة البيع' }).waitFor({ state: 'visible' });
      const salesTab = page.getByRole('button', { name: 'سجل المبيعات' });
      await salesTab.focus();
      await page.keyboard.press('Enter');
      assert.equal(await salesTab.getAttribute('aria-pressed'), 'true', 'POS tab is keyboard-operable');
      const salesSearch = page.getByRole('searchbox', { name: 'رقم البيع أو الفاتورة' });
      await salesSearch.waitFor({ state: 'visible' });
      await salesSearch.fill('synthetic-no-sale-' + randomBytes(8).toString('hex'));
      await page.locator('.ui-notice.empty').filter({ hasText: 'لا توجد مبيعات مطابقة.' }).waitFor({ state: 'visible' });
      assert.deepEqual(errors, [], 'administrative workflows must not emit browser or resource errors');
    } finally {
      await context.close();
    }
  });

  await t.test('authenticated React workspaces retain dark-theme contrast at supported widths', async suite => {
    const darkViewports = [
      { name: 'phone-320', width: 320, height: 740 },
      { name: 'phone-375', width: 375, height: 812 },
      { name: 'phone-390', width: 390, height: 844 },
      { name: 'tablet-768', width: 768, height: 1024 },
      { name: 'desktop-1440', width: 1440, height: 900 }
    ];
    const routes = ['/app/dashboard', '/app/orders', '/app/inventory', '/app/pos'];

    for (const viewport of darkViewports) {
      await suite.test(viewport.name, async () => {
        const context = await browser.newContext({
          storageState: ownerState,
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.width < 600,
          hasTouch: viewport.width < 1024,
          deviceScaleFactor: viewport.width < 600 ? 2 : 1,
          locale: 'ar-YE',
          timezoneId: 'Asia/Aden',
          reducedMotion: 'reduce'
        });
        await context.addInitScript(() => {
          localStorage.setItem('pharmacy-theme', 'dark');
        });

        try {
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push('pageerror: ' + error.message));
          page.on('console', message => {
            if (message.type() === 'error') errors.push('console: ' + message.text());
          });
          page.on('response', response => {
            if (response.status() >= 400) errors.push('HTTP ' + response.status() + ' ' + response.url());
          });

          for (const route of routes) {
            await checkPage(page, baseUrl, route, errors);
            const theme = await page.evaluate(() => ({
              name: document.documentElement.dataset.theme,
              page: getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
              surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(),
              ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()
            }));
            assert.equal(theme.name, 'dark', route + ': saved dark theme must apply before React renders');
            assert.equal(theme.page, '#0a1a17', route + ': dark page token');
            assert.equal(theme.surface, '#132019', route + ': dark surface token');
            assert.equal(theme.ink, '#ecf5f0', route + ': dark text token');

            const contrast = await page.evaluate(() => {
              function rgba(value) {
                const match = value.match(/rgba?\(([^)]+)\)/);
                if (!match) return null;
                const parts = match[1].trim().split(/[\s,/]+/).filter(Boolean).map(Number);
                if (parts.length < 3) return null;
                return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
              }
              function background(element) {
                for (let node = element; node; node = node.parentElement) {
                  const color = rgba(getComputedStyle(node).backgroundColor);
                  if (color && color.a >= 0.99) return color;
                }
                return { r: 10, g: 23, b: 21, a: 1 };
              }
              function luminance(color) {
                const channel = value => {
                  const v = value / 255;
                  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
                };
                return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
              }
              return [...document.querySelectorAll(
                'main h1, main h2, .metrics a, .tasks a, .shortcuts a, .status, .ui-notice, .ui-search, .ui-select'
              )].filter(element => element.getClientRects().length && element.textContent.trim()).map(element => {
                const foreground = rgba(getComputedStyle(element).color);
                const backdrop = background(element);
                if (!foreground || foreground.a < 0.99) return null;
                const values = [luminance(foreground), luminance(backdrop)].sort((a, b) => b - a);
                return {
                  selector: element.tagName.toLowerCase() + (element.className?.baseVal || element.className || ''),
                  text: element.textContent.trim().slice(0, 48),
                  ratio: (values[0] + 0.05) / (values[1] + 0.05)
                };
              }).filter(Boolean);
            });
            assert.ok(contrast.length > 0, route + ': expected visible text samples for dark-theme contrast');
            const failing = contrast.filter(sample => sample.ratio < 4.5);
            assert.deepEqual(failing, [], route + ': dark-theme text contrast must meet 4.5:1: ' + JSON.stringify(contrast));
          }

          if (viewport.width <= 991) {
            const menu = page.locator('.staff-layout > header button.menu');
            await menu.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(() =>
              document.querySelector('.staff-layout dialog.drawer')?.open === true,
            undefined, { timeout: 15_000 });

            const drawer = page.locator('.staff-layout dialog.drawer');
            assert.equal(await menu.getAttribute('aria-haspopup'), 'dialog');
            assert.equal(await drawer.evaluate(node => node.contains(document.activeElement)), true,
              'opening the modal drawer must move focus inside it');

            const firstGroup = drawer.locator('.nav-group-toggle').first();
            const before = await firstGroup.getAttribute('aria-expanded');
            await firstGroup.focus();
            await page.keyboard.press('Enter');
            const afterEnter = await firstGroup.getAttribute('aria-expanded');
            assert.notEqual(afterEnter, before, 'Enter toggles the focused navigation group');
            await page.keyboard.press('Space');
            assert.equal(await firstGroup.getAttribute('aria-expanded'), before,
              'Space toggles the focused navigation group back');

            await page.keyboard.press('Shift+Tab');
            assert.equal(await drawer.evaluate(node => node.contains(document.activeElement)), true,
              'keyboard focus must remain inside the modal drawer');
            await page.keyboard.press('Escape');
            await page.waitForFunction(() =>
              document.querySelector('.staff-layout dialog.drawer')?.open === false,
            undefined, { timeout: 15_000 });
            assert.equal(await menu.evaluate(node => document.activeElement === node), true,
              'closing the drawer must restore focus to its trigger');
          }
          assert.deepEqual(errors, [], viewport.name + ': dark React workspaces must not emit browser errors');
        } finally {
          await context.close();
        }
      });
    }
  });

  await t.test('customer care and account workspaces remain usable on touch layouts', async suite => {
    for (const viewport of viewports.filter(item => item.mobile)) {
      await suite.test(viewport.name, async () => {
        const context = await browser.newContext({
          storageState: customerState,
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
          locale: 'ar-YE',
          timezoneId: 'Asia/Aden',
          reducedMotion: 'reduce'
        });
        try {
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          for (const route of ['/storefront.html', '/treatment-request.html', '/customer-prescriptions.html', '/customer-support.html']) {
            await checkPage(page, baseUrl, route, errors);
          }
          if (viewport.width <= 740) {
            for (const route of ['/app/care#treatment', '/app/help']) {
              await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded' });
              await visibleWorkspace(page);
              const dock = page.locator('.patient-dock');
              await dock.waitFor({ state: 'visible', timeout: 15000 });
              assert.ok(await dock.isVisible(), route + ': customer dock visible');
              assert.equal(await dock.locator(':scope > a, :scope > button.patient-dock-account').count(), 5, route + ': five destinations');
              assert.doesNotMatch(await page.locator('body').innerText(), /[٠-٩۰-۹]|Choose File|No file chosen/);
              await inspectRtlAndOverflow(page, route + ' @ ' + viewport.width);
            }
          }
          await page.goto(baseUrl + '/app/store#profile', { waitUntil: 'domcontentloaded' });
          await visibleWorkspace(page);
          await page.locator('.market .shop-profile h2').waitFor({ state: 'visible', timeout: 15_000 });
          assert.ok(
            await page.locator('.market .shop-profile button').filter({ hasText: 'تسجيل الخروج' }).isVisible(),
            'customer account profile must expose its logout action'
          );
          await inspectRtlAndOverflow(page, 'storefront profile @ ' + viewport.width + 'x' + viewport.height);
          const touchTargetHeights = await page.locator('.market .customer-layout > [role="navigation"] a').evaluateAll(items =>
            items.filter(item => item.getBoundingClientRect().width > 0)
              .map(item => Math.round(item.getBoundingClientRect().height))
          );
          assert.ok(touchTargetHeights.length > 0, 'customer mobile navigation must be present');
          assert.ok(touchTargetHeights.every(height => height >= 44), 'customer navigation targets must be at least 44px: ' + touchTargetHeights);
          assert.deepEqual(errors, [], 'customer workspaces must not raise uncaught browser errors');
        } finally {
          await context.close();
        }
      });
    }
  });
});
