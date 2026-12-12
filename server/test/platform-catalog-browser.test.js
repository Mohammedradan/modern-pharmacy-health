import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../public/catalog-browser.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/catalog-browser.js',import.meta.url),'utf8');
const styles=readFileSync(new URL('../public/catalog-browser.css',import.meta.url),'utf8');
const home=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');

test('catalog browser uses authorized platform catalog reads and server-side search pagination',()=>{
 assert.match(html,/id="login-form"/);
 assert.match(script,/from '\.\/platform-api\.js'/);
 assert.match(script,/api\.request\('\/catalog\/products\?/);
 assert.match(script,/api\.request\('\/catalog\/categories'/);
 assert.match(script,/api\.request\('\/catalog\/units'/);
 assert.match(script,/afterSku/);
 assert.match(script,/trackingPolicy/);
 assert.doesNotMatch(script,/localStorage|sessionStorage|sqlite|stock_movements/);
 assert.match(html,/id="product-detail"/);
 assert.match(script,/api\.request\('\/catalog\/products\/'\+encodeURIComponent\(productId\)\)/);
 assert.match(script,/detail-barcodes/);
 assert.match(script,/detail-prices/);
 assert.match(script,/formatMinor/);
 assert.doesNotMatch(script,/method:\s*'POST'|method:\s*'PATCH'/);
 assert.match(styles,/\.product-grid/);
 assert.match(home,/href="\/catalog-browser\.html"/);
});
