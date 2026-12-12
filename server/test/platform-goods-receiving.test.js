import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../public/receiving.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/receiving.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/receiving.css',import.meta.url),'utf8');
const catalog=readFileSync(new URL('../src/platform/catalog/http-catalog.js',import.meta.url),'utf8');
const inventory=readFileSync(new URL('../src/platform/inventory/http-inventory.js',import.meta.url),'utf8');
const docs=readFileSync(new URL('../../docs/planning/phase-2/m9/screen-api-contract.md',import.meta.url),'utf8');

test('goods receiving page uses authenticated platform reads and idempotent server commands',()=>{
 assert.doesNotMatch(html, /id="login-form"/);
 assert.match(html,/id="post-receipt"/);
 assert.match(script,/from '\.\/platform-shell\.js'/);
 assert.match(script,/api\.request\('\/inventory\/receiving-context'/);
 assert.match(script,/api\.request\('\/catalog\/products\?limit=100'/);
 assert.match(script,/\/catalog\/products\/'\+encodeURIComponent\(p\.id\)\+'\/units/);
 assert.match(script,/\/inventory\/receipts/);
 assert.match(script,/\/lines/);
 assert.match(script,/\/post/);
 assert.match(script,/idempotencyKey/);
 assert.match(script,/BigInt/);
 assert.match(script,/roundHalfUp/);
 assert.doesNotMatch(script,/localStorage|sessionStorage|sqlite|stock_movements|inventory_balances/);
 assert.match(catalog,/permissionCode:'catalog\.product\.read'[\s\S]*?can_purchase=1/);
 assert.match(inventory,/receiving-context[\s\S]*?permissionCode:'inventory\.receipt\.post'[\s\S]*?location_type='saleable'/);
 assert.match(css,/\.receiving-grid/);
 assert.match(docs,/## 21\. Controlled goods receiving/);
});
