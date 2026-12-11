import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/storefront.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/storefront.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../public/storefront.css', import.meta.url), 'utf8');

test('customer storefront page is a standalone platform-API page with no legacy API fallback', () => {
  assert.match(html, /href="\/storefront\.css"/);
  assert.match(html, /src="\/storefront\.js"/);
  assert.match(html, /id="login-form"/);
  assert.match(html, /id="submit-order"/);
  assert.match(script, /from '\.\/platform-api\.js'/);
  assert.match(script, /api\.request\('\/storefront\/quote'/);
  assert.match(script, /api\.request\('\/storefront\/orders'/);
  assert.match(script, /api\.request\('\/customer\/orders'/);
  assert.doesNotMatch(script, /\/api\/(?:login|register|orders|products|me)(?:['"?/])/);
  assert.doesNotMatch(script, /localStorage|sessionStorage/);
  assert.match(styles, /\.product-grid/);
  assert.match(styles, /\.quote-summary/);
});
