import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// Real, authorized production routes and UI clicks; no API mocks or write actions.
const scenarios = [
  {
    key: 'sales-shift', route: '/app/pos',
    open: async page => {
      await page.getByRole('button', { name: 'وردياتي', exact: true }).click();
      const open = page.getByRole('button', { name: 'فتح وردية', exact: true }).first();
      const close = page.getByRole('button', { name: 'إغلاق الوردية', exact: true }).first();
      await open.or(close).first().waitFor({ state: 'visible', timeout: 15000 });
      if (await open.isVisible()) await open.click();
      else await close.click();
    }
  },
  {
    key: 'inventory-movement', route: '/app/inventory',
    open: async page => {
      const transfer = page.getByRole('button', { name: 'تحويل مخزون' });
      const loss = page.getByRole('button', { name: 'تسوية مخزون' });
      const location = page.getByRole('button', { name: 'إضافة موقع مخزني' });
      await transfer.or(loss).or(location).first().waitFor({ state: 'visible', timeout: 15000 });
      if (await transfer.isEnabled().catch(() => false)) await transfer.click();
      else if (await loss.isEnabled().catch(() => false)) await loss.click();
      else if (await location.isVisible()) await location.click();
      else throw new Error('No enabled inventory dialog trigger in seeded data');
    }
  },
  {
    key: 'purchasing-invoice', route: '/app/purchasing',
    open: async page => {
      const trigger = page.getByRole('button', { name: 'فاتورة جديدة', exact: true });
      await trigger.waitFor({ state: 'visible', timeout: 15000 });
      await trigger.click();
    }
  },
  {
    key: 'checkout-review', route: '/app/pos',
    open: async page => {
      await page.getByRole('button', { name: 'سجل المبيعات' }).click();
      await page.getByLabel('حالة البيع').selectOption('draft');
      const detail = page.getByRole('button', { name: 'التفاصيل', exact: true }).first();
      await detail.waitFor({ state: 'visible', timeout: 15000 });
      await detail.click();
      const review = page.getByRole('button', { name: 'ترحيل البيع وخصم المخزون' });
      await review.waitFor({ state: 'visible', timeout: 15000 });
      await review.click();
      // Never confirm or submit the sale.
      await page.getByRole('button', { name: 'تأكيد الترحيل' }).waitFor({ state: 'visible' });
    }
  },
  {
    key: 'inventory-item-detail', route: '/app/inventory',
    open: async page => {
      const trigger = page.getByRole('button', { name: 'تفاصيل الصنف', exact: true }).first();
      await trigger.waitFor({ state: 'visible', timeout: 15000 });
      await trigger.click();
      await page.getByRole('dialog', { name: 'تفاصيل الصنف' }).waitFor({ state: 'visible' });
    }
  },
  {
    key: 'supplier-add', route: '/app/suppliers',
    open: async page => {
      const trigger = page.getByRole('button', { name: 'إضافة مورد', exact: true });
      await trigger.waitFor({ state: 'visible', timeout: 15000 });
      await trigger.click();
      await page.getByRole('dialog', { name: 'إضافة مورد' }).waitFor({ state: 'visible' });
    }
  },
  {
    key: 'receiving-new', route: '/app/receiving',
    open: async page => {
      const trigger = page.getByRole('button', { name: 'سند جديد', exact: true });
      await trigger.waitFor({ state: 'visible', timeout: 15000 });
      await trigger.click();
      await page.getByRole('dialog', { name: 'سند استلام جديد' }).waitFor({ state: 'visible' });
    }
  },
  {
    key: 'receiving-detail', route: '/app/receiving',
    open: async page => {
      const trigger = page.getByRole('button', { name: /^(التفاصيل|متابعة السند)$/ }).first();
      await trigger.waitFor({ state: 'visible', timeout: 15000 });
      await trigger.click();
      await page.getByRole('dialog', { name: 'تفاصيل السند' }).waitFor({ state: 'visible' });
    }
  },
  {
    key: 'supplier-return', route: '/app/purchasing',
    open: async page => {
      const rows = page.getByRole('button', { name: 'التفاصيل', exact: true });
      await rows.first().waitFor({ state: 'visible', timeout: 15000 });
      const count = await rows.count();
      for (let i = 0; i < count; i++) {
        await rows.nth(i).click();
        const action = page.getByRole('button', { name: 'إرجاع بضاعة', exact: true });
        if (await action.isVisible()) {
          await action.click();
          await page.getByRole('dialog', { name: 'مرتجع للمورد' }).waitFor({ state: 'visible' });
          return;
        }
        await page.locator('dialog[open] .ui-dialog-close').click();
        await page.locator('dialog[open]').waitFor({ state: 'hidden' });
      }
      throw new Error('No posted supplier invoice with outstanding balance and return permission');
    }
  }
];

export async function auditOperationalDialogs({ suite, browser, ownerState, baseUrl, artifactDir }) {
  await mkdir(artifactDir, { recursive: true });
  const profiles = [
    { key: 'phone', width: 390, height: 844, mobile: true },
    { key: 'desktop', width: 1440, height: 900, mobile: false }
  ];
  for (const scenario of scenarios) for (const profile of profiles) for (const theme of ['light', 'dark']) {
    await suite.test([scenario.key, profile.key, theme].join(' / '), async () => {
      const context = await browser.newContext({
        storageState: ownerState,
        viewport: { width: profile.width, height: profile.height },
        isMobile: profile.mobile, hasTouch: profile.mobile,
        deviceScaleFactor: 1, locale: 'ar-YE', reducedMotion: 'reduce'
      });
      try {
        await context.addInitScript(value => localStorage.setItem('pharmacy-theme', value), theme);
        const page = await context.newPage();
        const errors = [];
        const writes = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/api/v1/**', async route => {
          const request = route.request();
          if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
            writes.push(request.method() + ' ' + new URL(request.url()).pathname);
            await route.abort();
          } else await route.continue();
        });
        await page.goto(baseUrl + scenario.route, { waitUntil: 'domcontentloaded' });
        await page.locator('h1').waitFor({ state: 'visible', timeout: 20000 });
        await scenario.open(page);
        const dialog = page.locator('dialog[open]');
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        assert.equal(await dialog.count(), 1, 'only one modal may be open');
        const heading = dialog.locator('h2').first();
        await heading.waitFor({ state: 'visible' });
        await page.evaluate(() => document.fonts.ready);
        const metrics = await dialog.evaluate(node => {
          const rect = node.getBoundingClientRect();
          const root = document.documentElement;
          const heading = node.querySelector('h2');
          const headingRect = heading?.getBoundingClientRect();
          const body = node.querySelector('.ui-dialog-body');
          const actions = node.querySelector('.ui-actions');
          const close = node.querySelector('.ui-dialog-close');
          const closeRect = close?.getBoundingClientRect();
          const controls = [...node.querySelectorAll('button,input,select,textarea')].filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && !el.disabled;
          });
          const clipped = controls.filter(el => {
            const r = el.getBoundingClientRect();
            return r.left < rect.left - 1 || r.right > rect.right + 1;
          }).map(el => el.textContent?.trim() || el.getAttribute('aria-label') || el.tagName);
          const overlap = headingRect && closeRect && headingRect.left < closeRect.right && headingRect.right > closeRect.left &&
            headingRect.top < closeRect.bottom && headingRect.bottom > closeRect.top;
          return {
            title: heading?.textContent?.trim(), width: rect.width, height: rect.height,
            left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
            viewportWidth: root.clientWidth, viewportHeight: root.clientHeight,
            scrollWidth: node.scrollWidth, direction: getComputedStyle(node).direction,
            labelled: !!node.getAttribute('aria-labelledby') && !!document.getElementById(node.getAttribute('aria-labelledby')),
            focusedInside: node.contains(document.activeElement), close: closeRect && { width: closeRect.width, height: closeRect.height },
            clipped, overlap
          };
        });
        const label = JSON.stringify(metrics);
        assert.ok(metrics.title, 'visible title: ' + label);
        assert.equal(metrics.labelled, true, 'accessible name: ' + label);
        assert.equal(metrics.direction, 'rtl', label);
        assert.ok(metrics.width > 0 && metrics.height > 0, label);
        assert.ok(metrics.left >= -1 && metrics.right <= metrics.viewportWidth + 1, 'horizontal bounds: ' + label);
        assert.ok(metrics.top >= -1 && metrics.bottom <= metrics.viewportHeight + 1, 'vertical bounds: ' + label);
        assert.ok(metrics.scrollWidth <= metrics.width + 2, 'horizontal overflow: ' + label);
        assert.ok(metrics.close?.width >= 40 && metrics.close?.height >= 40, 'close target: ' + label);
        assert.equal(metrics.overlap, false, 'title overlaps close: ' + label);
        assert.deepEqual(metrics.clipped, [], 'controls escape dialog: ' + label);
        assert.equal(metrics.focusedInside, true, 'initial focus: ' + label);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
        await page.screenshot({
          path: join(artifactDir, [scenario.key, profile.key, theme].join('-') + '.png'),
          animations: 'disabled', caret: 'hide'
        });
        for (let i = 0; i < 8; i++) {
          await page.keyboard.press('Tab');
          assert.ok(await dialog.evaluate(node => node.contains(document.activeElement) || document.activeElement === document.body),
            'keyboard escaped modal');
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden', timeout: 5000 });
        assert.deepEqual(writes, [], 'visual audit must not issue write requests');
        assert.deepEqual(errors, [], 'uncaught browser errors');
      } finally {
        await context.close();
      }
    });
  }
}
