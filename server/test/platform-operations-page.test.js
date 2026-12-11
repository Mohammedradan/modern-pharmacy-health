import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/operations.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/operations.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../public/operations.css', import.meta.url), 'utf8');
const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('operations workspace uses the shared platform API and does not call legacy routes', () => {
  assert.match(html, /id="login-form"/);
  assert.match(html, /id="orders"/);
  assert.match(html, /id="detail"/);
  assert.match(script, /from '\.\/platform-api\.js'/);
  assert.match(script, /createPlatformApi/);
  assert.match(script, /api\.login\(/);
  assert.match(script, /api\.session\(/);
  assert.match(script, /api\.request\('\/orders/);
  assert.match(script, /\/fulfillments\//);
  assert.match(script, /idempotencyKey:\s*key\(\)/);
  assert.doesNotMatch(script, /fetch\(['"`]\/api\/(?!v1)/);
  assert.doesNotMatch(script, /localStorage|sessionStorage|sqlite|stock_balances/);
  assert.match(styles, /@media\(max-width:760px\)/);
  assert.match(home, /href="\/operations\.html"/);
});

test('ready delivery orders require a server-listed courier assignment before dispatch', () => {
  assert.match(script, /api\.request\('\/couriers'/);
  assert.match(script, /courierUserId/);
  assert.match(script, /assign-courier/);
  assert.match(script, /actionButton\('إطلاق التوصيل','dispatch'\)/);
  assert.match(script, /fulfillment\.courierUserId/);
});
