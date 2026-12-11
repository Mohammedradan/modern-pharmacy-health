import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformApiHandler } from '../src/platform/dispatcher.js';

test('platform dispatcher routes auth namespace separately from identity APIs', async () => {
  const calls = [];
  const authHandler = async request => { calls.push(['auth', request.path]); return { status: 200, body: 'auth' }; };
  const identityHandler = async request => { calls.push(['identity', request.path]); return { status: 200, body: 'identity' }; };
  const handler = createPlatformApiHandler({ authHandler, identityHandler });
  const auth = await handler({ path: '/api/v1/auth/login' });
  const identity = await handler({ path: '/api/v1/users/user-1/status' });
  assert.equal(auth.body, 'auth');
  assert.equal(identity.body, 'identity');
  assert.deepEqual(calls, [
    ['auth', '/api/v1/auth/login'],
    ['identity', '/api/v1/users/user-1/status']
  ]);
});

test('platform dispatcher rejects missing handlers', () => {
  assert.throws(() => createPlatformApiHandler({ authHandler: () => ({}) }), /required/);
});
