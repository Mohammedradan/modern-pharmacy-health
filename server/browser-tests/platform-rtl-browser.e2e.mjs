import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const serverDir = fileURLToPath(new URL('../', import.meta.url));
const viewports = [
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
    return Boolean(main && !main.hidden && getComputedStyle(main).display !== 'none');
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
    await page.locator('#login-form button[type="submit"]').click();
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
    const main = document.querySelector('main');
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

async function checkPage(page, baseUrl, route, errors) {
  const target = new URL(route, baseUrl);
  await page.goto(target.href, { waitUntil: 'domcontentloaded' });
  await visibleWorkspace(page);
  assert.equal(new URL(page.url()).pathname, target.pathname, route + ': an authorized route must not redirect');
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
    PHARMACY_AUTH_THROTTLE_SECRET: randomBytes(32).toString('hex')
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

  server = spawn(process.execPath, ['start-platform.mjs'], {
    cwd: serverDir,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  server.stdout.on('data', chunk => serverOutput.push(chunk.toString()));
  server.stderr.on('data', chunk => serverOutput.push(chunk.toString()));
  await waitForWebServer(server, baseUrl + '/login.html', serverOutput);

  browser = await chromium.launch({ headless: true });
  const ownerState = await signIn(browser, baseUrl, owner);
  const customerState = await signIn(browser, baseUrl, customer);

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
          const routes = await page.locator('.sidebar-links a[href$=".html"]').evaluateAll(links =>
            [...new Set(links.map(link => new URL(link.href).pathname))]
          );
          assert.ok(routes.length >= 10, 'expected the seeded owner to expose its authorized staff pages, got ' + routes.length);
          for (const route of routes) await checkPage(page, baseUrl, route, errors);
          if (viewport.width <= 1024) {
            await page.locator('.mobile-bar .open-nav').tap();
            await page.waitForFunction(() => document.querySelector('#nav-drawer')?.open === true, undefined, { timeout: 15_000 });
            assert.equal(await page.locator('.mobile-bar .open-nav').getAttribute('aria-expanded'), 'true');
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => document.querySelector('#nav-drawer')?.open === false, undefined, { timeout: 15_000 });
            assert.equal(await page.locator('.mobile-bar .open-nav').getAttribute('aria-expanded'), 'false');
          }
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
          await page.goto(baseUrl + '/storefront.html#view-account', { waitUntil: 'domcontentloaded' });
          await visibleWorkspace(page);
          await page.locator('#customer-account-panel:not([hidden])').waitFor({ state: 'visible', timeout: 15_000 });
          await inspectRtlAndOverflow(page, 'storefront account @ ' + viewport.width + 'x' + viewport.height);
          const touchTargetHeights = await page.locator('.care-dock a, .care-dock button').evaluateAll(items =>
            items.filter(item => item.getBoundingClientRect().width > 0)
              .map(item => Math.round(item.getBoundingClientRect().height))
          );
          assert.ok(touchTargetHeights.length > 0, 'customer mobile dock must be present');
          assert.ok(touchTargetHeights.every(height => height >= 44), 'customer dock targets must be at least 44px: ' + touchTargetHeights);
          assert.deepEqual(errors, [], 'customer workspaces must not raise uncaught browser errors');
        } finally {
          await context.close();
        }
      });
    }
  });
});
