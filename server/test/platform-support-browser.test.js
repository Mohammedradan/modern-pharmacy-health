import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const customerHtml=readFileSync(new URL('../public/customer-support.html',import.meta.url),'utf8');
const customerScript=readFileSync(new URL('../public/customer-support.js',import.meta.url),'utf8');
const staffHtml=readFileSync(new URL('../public/staff-support.html',import.meta.url),'utf8');
const staffScript=readFileSync(new URL('../public/staff-support.js',import.meta.url),'utf8');
const styles=readFileSync(new URL('../public/support.css',import.meta.url),'utf8');

test('customer support portal uses verified platform session and customer-owned support endpoints',()=>{
 assert.doesNotMatch(customerHtml, /id="login-form"/);
 assert.match(customerHtml,/id="ticket-form"/);
 assert.match(customerHtml,/id="order-id"/);
 assert.match(customerHtml,/id="ticket-message"/);
 assert.match(customerScript,/from '\.\/platform-shell\.js'/);
 assert.match(customerScript,/api\.request\('\/customer\/support\/tickets'/);
 assert.match(customerScript,/api\.request\('\/customer\/support\/tickets\//);
 assert.match(customerScript,/function commandKey\(form\)/);
 assert.match(customerScript,/ticketForm\.addEventListener\('input',resetTicketKey\);/);
 assert.match(customerScript,/ticketForm\.addEventListener\('change',resetTicketKey\);/);
 assert.match(customerScript,/idempotencyKey:commandKey\(form\)/);
 assert.match(customerScript,/resetCommandKey\(form\);form\.reset\(\)/);
 assert.doesNotMatch(customerScript,/idempotencyKey:crypto\.randomUUID\(\)/);
 assert.match(customerScript,/تم إرسال التذكرة بنجاح، لكن تعذر تحديث السجل/);
 assert.match(customerScript,/textContent/);
 assert.doesNotMatch(customerScript,/localStorage|sessionStorage|\/api\/support/);
});

test('staff support desk selects only the permission-authorized general or clinical queue',()=>{
 assert.doesNotMatch(staffHtml, /id="login-form"/);
 assert.match(staffHtml,/id="queue"/);
 assert.match(staffScript,/api\.request\('\/support\/tickets'/);
 assert.match(staffScript,/api\.request\('\/support\/clinical-tickets'/);
 assert.match(staffScript,/state\.selected\.category==='clinical'/);
 assert.match(staffScript,/method:'PATCH'/);
 assert.match(staffScript,/textContent/);
 assert.doesNotMatch(staffScript,/localStorage|sessionStorage|\/api\/support/);
 assert.match(styles,/\.support-layout/);
 assert.match(styles,/@media/);
});
