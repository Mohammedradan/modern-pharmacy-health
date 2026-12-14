import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformApiHandler } from '../src/platform/services/dispatcher.js';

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
    '/api/v1/orders/o1/accept','/api/v1/fulfillments/f1/dispatch','/api/v1/fulfillments/f1/collect','/api/v1/courier/assignments','/api/v1/couriers']) {
    const result=await handler({path:route});
    assert.equal(result.body,'orders');
  }
  assert.equal(calls.length,8);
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
    '/api/v1/customer-accounts/a1','/api/v1/credit-overrides',
    '/api/v1/supplier-payments','/api/v1/supplier-returns']) {
    const result=await handler({path:route});
    assert.equal(result.body,'finance');
  }
  assert.equal(calls.length,11);
});


test('platform dispatcher routes customer storefront catalog, quote, checkout and branch settings to storefront handler', async () => {
  const calls = [];
  const storefrontHandler = async request => {
    calls.push(request.path);
    return { status: 200, body: 'storefront' };
  };
  const handler = createPlatformApiHandler({
    authHandler: () => ({}), catalogHandler: () => ({}), inventoryHandler: () => ({}),
    identityHandler: () => ({}), storefrontHandler
  });
  for (const route of [
    '/api/v1/storefront/branches',
    '/api/v1/storefront/branches/branch-1/products',
    '/api/v1/storefront/quote',
    '/api/v1/storefront/orders',
    '/api/v1/branches/branch-1/storefront',
    '/api/v1/branches/branch-1/storefront/products/product-1'
  ]) {
    const result = await handler({ path: route });
    assert.equal(result.body, 'storefront');
  }
  assert.equal(calls.length, 6);
});

test('platform health identity endpoint is stable and does not depend on business handlers',async()=>{
 const handler=createPlatformApiHandler({authHandler:()=>({}),catalogHandler:()=>({}),inventoryHandler:()=>({}),identityHandler:()=>({})});
 const result=await handler({method:'GET',path:'/api/v1/health'});
 assert.equal(result.status,200);
 assert.deepEqual(result.body,{service:'modern-pharmacy-platform',version:1});
});

test('register-entity routes to the entity handler, not the customer auth handler', async () => {
  const calls = [];
  const authHandler = async request => { calls.push(['auth', request.path]); return { status: 200, body: 'auth' }; };
  const entityHandler = async request => { calls.push(['entity', request.path]); return { status: 202, body: 'entity' }; };
  const handler = createPlatformApiHandler({
    authHandler,
    catalogHandler: () => ({}), inventoryHandler: () => ({}), identityHandler: () => ({}),
    entityHandler
  });
  const customer = await handler({ path: '/api/v1/auth/register', method: 'POST' });
  assert.equal(customer.body, 'auth');
  const entity = await handler({ path: '/api/v1/auth/register-entity', method: 'POST' });
  assert.equal(entity.body, 'entity');
  assert.deepEqual(calls, [
    ['auth', '/api/v1/auth/register'],
    ['entity', '/api/v1/auth/register-entity']
  ]);
});
