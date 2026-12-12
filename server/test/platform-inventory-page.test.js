import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../public/inventory.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/inventory.js',import.meta.url),'utf8');
const styles=readFileSync(new URL('../public/inventory.css',import.meta.url),'utf8');
const home=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');

test('inventory monitor reads branch balances, batches and locations through the shared platform client',()=>{
 assert.match(html,/id="login-form"/);
 assert.match(script,/from '\.\/platform-api\.js'/);
 assert.match(script,/api\.request\('\/inventory\/balances'/);
 assert.match(script,/api\.request\('\/inventory\/batches'/);
 assert.match(script,/api\.request\('\/inventory\/locations'/);
 assert.match(script,/BigInt/);
 assert.match(script,/reserved_base/);
 assert.match(script,/available_base/);
 assert.doesNotMatch(script,/localStorage|sessionStorage|sqlite|stock_movements/);
 assert.match(html,/id="transfer-form"/);
 assert.match(html,/id="adjust-form"/);
 assert.match(script,/\/inventory\/transfers/);
 assert.match(script,/\/inventory\/adjustments/);
 assert.match(script,/idempotencyKey/);
 assert.match(script,/method:'POST'/);
 assert.match(script,/renderCommands/);
 assert.match(styles,/\.table-scroll/);
 assert.match(home,/href="\/inventory\.html"/);
});
