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
