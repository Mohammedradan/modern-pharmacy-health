import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformApiHandler } from '../src/platform/dispatcher.js';

test('platform dispatcher routes auth namespace separately from identity APIs', async () => {
  const calls = [];
  const authHandler = async request => { calls.push(['auth', request.path]); return { status: 200, body: 'auth' }; };
  const catalogHandler = async request => { calls.push(['catalog', request.path]); return { status: 200, body: 'catalog' }; };
  const inventoryHandler = async request => { calls.push(['inventory', request.path]); return { status: 200, body: 'inventory' }; };
  const identityHandler = async request => { calls.push(['identity', request.path]); return { status: 200, body: 'identity' }; };
  const handler = createPlatformApiHandler({ authHandler, catalogHandler, inventoryHandler, identityHandler });
  const auth = await handler({ path: '/api/v1/auth/login' });
  const catalog = await handler({ path: '/api/v1/catalog/products' });
  const branchCatalog = await handler({ path: '/api/v1/branches/branch-1/catalog/products/product-1/prices' });
  const inventory = await handler({ path: '/api/v1/inventory/balances' });
  const identity = await handler({ path: '/api/v1/users/user-1/status' });
  assert.equal(auth.body, 'auth');
  assert.equal(catalog.body, 'catalog');
  assert.equal(branchCatalog.body, 'catalog');
  assert.equal(inventory.body, 'inventory');
  assert.equal(identity.body, 'identity');
  assert.deepEqual(calls, [
    ['auth', '/api/v1/auth/login'],
    ['catalog', '/api/v1/catalog/products'],
    ['catalog', '/api/v1/branches/branch-1/catalog/products/product-1/prices'],
    ['inventory', '/api/v1/inventory/balances'],
    ['identity', '/api/v1/users/user-1/status']
  ]);
});

test('platform dispatcher rejects missing handlers', () => {
  assert.throws(() => createPlatformApiHandler({ authHandler: () => ({}), catalogHandler: () => ({}), identityHandler: () => ({}) }), /required/);
});

test('platform dispatcher routes customer, order, fulfillment and courier APIs to M5 handler',async()=>{
  const calls=[];
  const ordersHandler=async request=>{calls.push(request.path);return {status:200,body:'orders'};};
  const handler=createPlatformApiHandler({authHandler:()=>({}),catalogHandler:()=>({}),inventoryHandler:()=>({}),
    identityHandler:()=>({}),ordersHandler});
  for(const route of ['/api/v1/customers','/api/v1/customers/c1/addresses','/api/v1/orders',
    '/api/v1/orders/o1/accept','/api/v1/fulfillments/f1/dispatch','/api/v1/fulfillments/f1/collect','/api/v1/courier/assignments']) {
    const result=await handler({path:route});
    assert.equal(result.body,'orders');
  }
  assert.equal(calls.length,7);
});

test('platform dispatcher routes POS and order conversion to M6 sales handler before M5 orders',async()=>{
  const calls=[];
  const salesHandler=async request=>{calls.push(['sales',request.path]);return {status:200,body:'sales'};};
  const ordersHandler=async request=>{calls.push(['orders',request.path]);return {status:200,body:'orders'};};
  const handler=createPlatformApiHandler({authHandler:()=>({}),catalogHandler:()=>({}),inventoryHandler:()=>({}),
    identityHandler:()=>({}),ordersHandler,salesHandler});
  for(const route of ['/api/v1/sales','/api/v1/sales/s1','/api/v1/sales/s1/post','/api/v1/orders/o1/convert-to-sale']) {
    const result=await handler({path:route});
    assert.equal(result.body,'sales');
  }
  assert.deepEqual(calls,[['sales','/api/v1/sales'],['sales','/api/v1/sales/s1'],
    ['sales','/api/v1/sales/s1/post'],['sales','/api/v1/orders/o1/convert-to-sale']]);
});

test('platform dispatcher routes invoice, payment and cashier endpoints to finance handler',async()=>{
  const calls=[];
  const financeHandler=async request=>{calls.push(request.path);return {status:200,body:'finance'};};
  const handler=createPlatformApiHandler({authHandler:()=>({}),catalogHandler:()=>({}),inventoryHandler:()=>({}),
    identityHandler:()=>({}),ordersHandler:()=>({}),salesHandler:()=>({}),financeHandler});
  for(const route of ['/api/v1/sales/s1/invoice','/api/v1/invoices/i1','/api/v1/payments/p1','/api/v1/payment-methods',
    '/api/v1/cashboxes','/api/v1/cash-shifts/open','/api/v1/cash-shifts/s1/close',
    '/api/v1/customer-accounts/a1','/api/v1/credit-overrides']) {
    const result=await handler({path:route});
    assert.equal(result.body,'finance');
  }
  assert.equal(calls.length,9);
});

test('platform dispatcher routes M8 accounting reports, valuation and FX rates to their handlers',async()=>{
  const financeCalls=[],accountingCalls=[];
  const financeHandler=async request=>{financeCalls.push(request.path);return {status:200,body:'finance'};};
  const accountingHandler=async request=>{accountingCalls.push(request.path);return {status:200,body:'accounting'};};
  const handler=createPlatformApiHandler({authHandler:()=>({}),catalogHandler:()=>({}),inventoryHandler:()=>({}),
    identityHandler:()=>({}),ordersHandler:()=>({}),salesHandler:()=>({}),financeHandler,accountingHandler});
  for(const route of ['/api/v1/finance/fx-rates','/api/v1/finance/fx-rates/r1/approve']) {
    const result=await handler({path:route});assert.equal(result.body,'finance');
  }
  for(const route of ['/api/v1/accounting/accounts','/api/v1/accounting/periods','/api/v1/accounting/journals',
    '/api/v1/accounting/trial-balance','/api/v1/accounting/reconciliation','/api/v1/inventory/valuation',
    '/api/v1/inventory/valuation/reconciliation','/api/v1/inventory/valuation/rebuild']) {
    const result=await handler({path:route});assert.equal(result.body,'accounting');
  }
  assert.equal(financeCalls.length,2);
  assert.equal(accountingCalls.length,8);
});
