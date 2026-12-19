import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createPlatformWebServer } from '../src/platform/runtime/web-server.js';

const serverDir = fileURLToPath(new URL('../', import.meta.url));
const webDir = join(serverDir, '..', 'web');
const profiles = [
  { name: 'phone-320', width: 320, height: 700 },
  { name: 'phone-375', width: 375, height: 812 },
  { name: 'phone-390', width: 390, height: 844 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'desktop-1440', width: 1440, height: 900 },
];

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('React production login screen — RTL, responsive layout, themes and keyboard controls', async t => {
  const port = await reservePort();
  const baseUrl = 'http://127.0.0.1:' + port;
  const output = [];
  const webServer = createPlatformWebServer({
    publicDir: join(serverDir, 'public'),
    dashboardDir: join(webDir, 'dist'),
    // Browser-side API interception below supplies a deterministic unauthenticated session.
    platformUpstreamUrl: 'http://127.0.0.1:1',
    logger: error => output.push('web server: ' + error.message)
  });
  let browser;
  await new Promise((resolve, reject) => {
    webServer.once('error', reject);
    webServer.listen(port, '127.0.0.1', () => {
      webServer.removeListener('error', reject);
      resolve();
    });
  });

  t.after(async () => {
    await browser?.close().catch(() => {});
    if (webServer.listening) await new Promise(resolve => webServer.close(resolve));
  });

  const entry = await fetch(baseUrl + '/app/login');
  assert.equal(entry.status, 200, 'production web server must serve the React entry');
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PHARMACY_TEST_CHROMIUM
      ? { executablePath: process.env.PHARMACY_TEST_CHROMIUM, args: ['--no-sandbox'] }
      : {})
  });

  for (const profile of profiles) {
    for (const theme of ['light', 'dark']) {
      await t.test(profile.name + ' / ' + theme, async () => {
        const context = await browser.newContext({
          viewport: { width: profile.width, height: profile.height },
          isMobile: profile.width < 600,
          hasTouch: profile.width < 600,
          deviceScaleFactor: profile.width < 600 ? 2 : 1,
          locale: 'ar-YE',
          reducedMotion: 'reduce'
        });
        try {
          await context.addInitScript(value => localStorage.setItem('pharmacy-theme', value), theme);
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
          });
          page.on('response', response => {
            if (response.status() >= 400) errors.push('HTTP ' + response.status() + ' ' + response.url());
          });
          await page.route('**/api/v1/**', route => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ authenticated: false })
          }));
          const response = await page.goto(baseUrl + '/app/login', { waitUntil: 'networkidle' });
          assert.equal(response?.status(), 200, 'production SPA entry must load');
          await page.getByRole('heading', { name: 'تسجيل الدخول' }).waitFor({ state: 'visible' });
          await page.getByRole('textbox', { name: 'رقم الهاتف أو البريد الإلكتروني' }).waitFor({ state: 'visible' });

          const layout = await page.evaluate(() => {
            const root = document.documentElement;
            const main = document.querySelector('main.access');
            const frame = document.querySelector('.ac-frame');
            return {
              lang: root.lang,
              dir: root.dir,
              direction: getComputedStyle(root).direction,
              theme: root.dataset.theme,
              viewport: root.clientWidth,
              rootWidth: root.scrollWidth,
              bodyWidth: document.body.scrollWidth,
              mainWidth: main?.getBoundingClientRect().width ?? 0,
              frameWidth: frame?.getBoundingClientRect().width ?? 0,
              artDisplay: getComputedStyle(document.querySelector('.ac-art')).display
            };
          });
          assert.equal(layout.lang, 'ar');
          assert.equal(layout.dir, 'rtl');
          assert.equal(layout.direction, 'rtl');
          assert.equal(layout.theme, theme);
          assert.ok(layout.rootWidth <= profile.width + 1, 'document horizontal overflow: ' + JSON.stringify(layout));
          assert.ok(layout.bodyWidth <= profile.width + 1, 'body horizontal overflow: ' + JSON.stringify(layout));
          assert.ok(layout.mainWidth <= profile.width + 1, 'main escapes viewport: ' + JSON.stringify(layout));
          assert.ok(layout.frameWidth <= profile.width + 1, 'login card escapes viewport: ' + JSON.stringify(layout));
          if (profile.width <= 720) assert.equal(layout.artDisplay, 'none', 'decorative art is hidden on narrow screens');
          else assert.notEqual(layout.artDisplay, 'none', 'wide layout retains the visual panel');

          const password = page.locator('#password');
          await password.fill('synthetic-password');
          const reveal = page.getByRole('button', { name: 'إظهار كلمة المرور' });
          await reveal.click();
          assert.equal(await password.getAttribute('type'), 'text', 'password reveal control works');
          await page.getByRole('button', { name: 'إخفاء كلمة المرور' }).click();
          assert.equal(await password.getAttribute('type'), 'password', 'password hide control works');

          await page.keyboard.press('Tab');
          assert.ok(await page.evaluate(() => document.activeElement instanceof HTMLElement &&
            document.activeElement.matches(':focus-visible')), 'keyboard focus must remain visibly indicated');
          assert.deepEqual(errors, [], 'no uncaught browser errors or failed HTTP resources');
        } finally {
          await context.close();
        }
      });
    }
  }
});
