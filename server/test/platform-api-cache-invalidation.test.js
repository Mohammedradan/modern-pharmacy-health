import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlatformApi} from '../public/platform-api.js';

test('successful writes publish a non-sensitive cross-tab dashboard cache invalidation', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const events = [];
  const stored = new Map();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent(event) { events.push(event.type); return true; },
      localStorage: { setItem(key, value) { stored.set(key, value); } }
    }
  });
  try {
    const api = createPlatformApi({
      fetchImpl: async () => new Response(null, {status: 204}),
      cookieReader: () => 'pharmacy_csrf=test-token'
    });
    await api.request('/orders', {method:'POST', body:{}});
    assert.deepEqual(events, ['pharmacy:platform-mutated']);
    assert.equal(stored.size, 1);
    assert.match(stored.get('pharmacy.platform.cache.invalidate'), /^\d+$/);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  }
});
