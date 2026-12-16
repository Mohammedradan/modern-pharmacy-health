import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/pos.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../public/pos.js', import.meta.url), 'utf8');

test('pos workspace reuses pending idempotency keys across retries and isolates post-success refresh failures', () => {
  assert.match(html, /id="draft"/);
  assert.match(script, /from '\.\/platform-shell\.js'/);
  assert.match(script, /const pendingKeys = new Map\(\);/);
  assert.match(script, /function pendingKey\(slot, signature = ''\)/);
  assert.match(script, /if \(!draftKey\) draftKey = key\(\);/);
  assert.match(script, /draftKey = null;/);
  assert.match(script, /pendingKey\(slot, JSON\.stringify\(payment\)\)/);
  assert.match(script, /pendingKey\('post:' \+ id\)/);
  assert.match(script, /pendingKey\('cancel:' \+ id, trimmed\)/);
  assert.doesNotMatch(script, /write\([^;]+,\s*key\(\)\)/);
  assert.match(script, /async function reloadSale\(id, fallbackMessage\)/);
  assert.match(script, /تم حفظ مسودة البيع .* لكن تعذر فتح المستند/);
  assert.match(script, /تم تسجيل التحصيل وإصدار الفاتورة، لكن تعذر تحديث العرض/);
  assert.match(script, /تم ترحيل البيع وخصم المخزون، لكن تعذر تحديث العرض/);
  assert.match(script, /تم إلغاء المسودة، لكن تعذر تحديث العرض/);
  assert.doesNotMatch(script, /localStorage|sessionStorage/);
});
