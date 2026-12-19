import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';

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

async function waitForPreview(child, url, output) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Vite preview exited: ' + output.join(''));
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Vite preview did not become ready: ' + output.join(''));
}

test('React production login screen — RTL, responsive layout, themes and keyboard controls', async t => {
  const port = await reservePort();
  const baseUrl = 'http://127.0.0.1:' + port;
  const output = [];
  const preview = spawn(process.execPath, [
    join(webDir, 'node_modules', 'vite', 'bin', 'vite.js'),
    'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'
  ], { cwd: webDir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let browser;
  preview.stdout.on('data', chunk => output.push(chunk.toString()));
  preview.stderr.on('data', chunk => output.push(chunk.toString()));

  t.after(async () => {
    await browser?.close().catch(() => {});
    if (preview.exitCode === null) {
      preview.kill('SIGTERM');
      await new Promise(resolve => {
        const timeout = setTimeout(resolve, 5000);
        preview.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
      if (preview.exitCode === null) preview.kill('SIGKILL');
    }
  });

  await waitForPreview(preview, baseUrl + '/app/login', output);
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
          assert.deepEqual(errors, [], 'no uncaught browser or console errors');
        } finally {
          await context.close();
        }
      });
    }
  }
});
