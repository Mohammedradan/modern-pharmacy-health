import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/operations.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/operations.js', import.meta.url), 'utf8');
const orderListRenderer = script.slice(script.indexOf('function renderOrders()'), script.indexOf('function actionButton('));
const styles = readFileSync(new URL('../public/operations.css', import.meta.url), 'utf8');

test('operations workspace uses the shared platform API and does not call legacy routes', () => {
  assert.doesNotMatch(html, /id="login-form"/);
  assert.match(html, /id="orders"/);
  assert.match(html, /id="detail"/);
  assert.match(script, /from '\.\/platform-shell\.js'/);
  assert.match(script, /startWorkspace\(/);
  assert.doesNotMatch(script, /api\.(login|logout|session)\(/);
  assert.match(script, /api\.request\('\/orders/);
  assert.match(orderListRenderer, /escapeHtml\(order\.contactName \|\| 'عميل'\)/);
  assert.match(orderListRenderer, /order\.deliveryMethod==='delivery'/);
  assert.doesNotMatch(orderListRenderer, /order\.contact_name|order\.delivery_method/);
  assert.match(script, /\/fulfillments\//);
  assert.match(script, /idempotencyKey:pendingKey\(/);
  assert.doesNotMatch(script, /idempotencyKey:\s*key\(\)/);
  assert.match(script, /#courier-select'\)\?\.addEventListener\('change'/);
  assert.match(script, /state\.pendingKeys\.delete\(path\)/);
  assert.match(script, /لكن تعذر تحديث القائمة أو التفاصيل/);
  assert.doesNotMatch(script, /fetch\(['"`]\/api\/(?!v1)/);
  assert.doesNotMatch(script, /localStorage|sessionStorage|sqlite|stock_balances/);
  assert.match(styles, /@media\(max-width:760px\)/);
});

test('ready delivery orders require a server-listed courier assignment before dispatch', () => {
  assert.match(script, /api\.request\('\/couriers'/);
  assert.match(script, /courierUserId/);
  assert.match(script, /assign-courier/);
  assert.match(script, /actionButton\('إطلاق التوصيل','dispatch'\)/);
  assert.match(script, /fulfillment\.courierUserId/);
});
