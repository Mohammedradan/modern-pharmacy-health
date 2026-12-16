import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html=readFileSync(new URL('../public/courier.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/courier.js',import.meta.url),'utf8');
const styles=readFileSync(new URL('../public/courier.css',import.meta.url),'utf8');

test('courier page reads only the authenticated courier assignment feed and uses platform API mutations',()=>{
 assert.doesNotMatch(html, /id="login-form"/);
 assert.match(script,/from '\.\/platform-shell\.js'/);
 assert.match(script,/api\.request\('\/courier\/assignments'/);
 assert.match(script,/\/fulfillments\//);
 assert.match(script,/idempotencyKey:pendingKey\(/);
 assert.doesNotMatch(script,/idempotencyKey:\s*key\(\)/);
 assert.match(script,/action==='fail'\?body\.reason:'deliver'/);
 assert.match(script,/state\.pendingKeys\.delete\(id\+':deliver'\)/);
 assert.match(script,/لكن تعذر تحديث قائمة المهام/);
 assert.match(script,/data\.assignments/);
 assert.doesNotMatch(script,/\/orders\//);
 assert.doesNotMatch(script,/localStorage|sessionStorage|sqlite|stock_balances/);
 assert.doesNotMatch(script,/fetch\(/);
 assert.match(styles,/grid-template-columns:repeat\(2/);
});

test('courier can only record delivery outcomes and has no assignment or dispatch controls',()=>{
 assert.match(script,/action==='deliver'\?'deliver':'fail'/);
 assert.match(script,/تعذر التسليم/);
 assert.doesNotMatch(script,/assign-courier|\/dispatch|courierUserId/);
});
