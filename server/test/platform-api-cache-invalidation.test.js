import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformApi } from '../public/platform-api.js';

test('successful writes publish a non-sensitive cross-tab dashboard cache invalidation', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const events = [];
  const stored = new Map();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent(event) { events.push(event.type); return true; },
      localStorage: { setItem(key, value) { stored.set(key, value); } },
    },
  });
  try {
    const api = createPlatformApi({
      fetchImpl: async () => new Response(null, { status: 204 }),
      cookieReader: () => 'pharmacy_csrf=test-token',
    });
    await api.request('/orders', { method: 'POST', body: {} });
    assert.deepEqual(events, ['pharmacy:platform-mutated']);
    assert.equal(stored.size, 1);
    assert.equal(stored.has('pharmacy.platform.cache.invalidate'), true);
    assert.ok(/^[0-9]+$/.test(stored.get('pharmacy.platform.cache.invalidate')));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  }
});

test('failed writes do not publish a successful-mutation invalidation signal', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const events = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent(event) { events.push(event.type); return true; },
      localStorage: { setItem() { throw new Error('not expected'); } },
    },
  });
  try {
    const api = createPlatformApi({
      fetchImpl: async () => new Response(JSON.stringify({ error: 'FORBIDDEN' }), {
        status: 403, headers: { 'Content-Type': 'application/json' },
      }),
      cookieReader: () => 'pharmacy_csrf=test-token',
    });
    await assert.rejects(api.request('/orders', { method: 'POST', body: {} }));
    assert.deepEqual(events, []);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  }
});
