import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const customerHtml=readFileSync(new URL('../public/customer-prescriptions.html',import.meta.url),'utf8');
const customerScript=readFileSync(new URL('../public/customer-prescriptions.js',import.meta.url),'utf8');
const staffHtml=readFileSync(new URL('../public/prescriptions.html',import.meta.url),'utf8');
const staffScript=readFileSync(new URL('../public/prescriptions.js',import.meta.url),'utf8');
const storefront=readFileSync(new URL('../public/storefront.html',import.meta.url),'utf8');
const operations=readFileSync(new URL('../public/operations.html',import.meta.url),'utf8');

test('customer prescription page uploads only bounded JPEG/PNG bytes and reads only private customer images',()=>{
 assert.match(customerHtml,/accept="image\/jpeg,image\/png"/);
 assert.match(customerHtml,/id="order-id"/);
 assert.match(customerScript,/rawBody:file/);
 assert.match(customerScript,/contentType:file\.type/);
 assert.match(customerScript,/5\*1024\*1024/);
 assert.match(customerScript,/responseType:'blob'/);
 assert.match(customerScript,/URL\.revokeObjectURL/);
 assert.match(customerScript,/\/customer\/prescriptions/);
 assert.doesNotMatch(customerScript,/localStorage|sessionStorage|data:image|\/api\/orders/);
 assert.match(storefront,/href="\/customer-prescriptions\.html"/);
});

test('pharmacist review page uses the separate permission-protected queue and requires a rejection reason',()=>{
 assert.match(staffHtml,/id="queue"/);
 assert.match(staffScript,/api\.request\('\/prescriptions'/);
 assert.match(staffScript,/\/review\//);
 assert.match(staffScript,/\/review\//);
 assert.match(staffScript,/decision==='rejected'&&note\.length<8/);
 assert.match(staffScript,/responseType:'blob'/);
 assert.match(staffScript,/if\(item\.order\)/);
 assert.match(staffScript,/item\.order\.lines/);
 assert.match(staffScript,/قارن الوصفة المرفقة/);
 assert.match(staffScript,/URL\.revokeObjectURL/);
 assert.match(operations,/href="\/prescriptions\.html"/);
 assert.doesNotMatch(staffScript,/localStorage|sessionStorage|\/api\/orders/);
});
