import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformApi, PlatformApiError, readPlatformCsrfCookie } from '../public/platform-api.js';

function jsonResponse(status, value) {
  return {
    status, ok: status >= 200 && status < 300,
    async json() { return value; }
  };
}

test('platform client sends same-origin credentials and disables caching', async () => {
  let received;
  const api = createPlatformApi({
    cookieReader: () => '',
    fetchImpl: async (url, options) => {
      received = { url, options };
      return jsonResponse(200, { products: [] });
    }
  });
  const result = await api.request('/catalog/products?search=para');
  assert.deepEqual(result, { products: [] });
  assert.equal(received.url, '/api/v1/catalog/products?search=para');
  assert.equal(received.options.credentials, 'same-origin');
  assert.equal(received.options.cache, 'no-store');
  assert.equal(received.options.redirect, 'error');
  assert.equal(received.options.method, 'GET');
  assert.equal(received.options.headers['X-CSRF-Token'], undefined);
});

test('platform client reads the shared CSRF cookie at mutation time and sends idempotency', async () => {
  let cookie = '__Host-pharmacy_csrf=csrf-token-123';
  let received;
  const api = createPlatformApi({
    cookieReader: () => cookie,
    fetchImpl: async (url, options) => {
      received = { url, options };
      return jsonResponse(201, { order: { id: 'order-1' } });
    }
  });
  const result = await api.request('/orders', {
    method: 'POST',
    body: { lines: [{ productId: 'p1', quantityNumerator: '2' }] },
    idempotencyKey: 'm9-client-order-0001'
  });
  assert.equal(result.order.id, 'order-1');
  assert.equal(received.options.headers['X-CSRF-Token'], 'csrf-token-123');
  assert.equal(received.options.headers['Content-Type'], 'application/json');
  assert.equal(received.options.headers['Idempotency-Key'], 'm9-client-order-0001');
  assert.deepEqual(JSON.parse(received.options.body), { lines: [{ productId: 'p1', quantityNumerator: '2' }] });

  cookie = 'pharmacy_csrf=next-tab-token';
  await api.logout();
  assert.equal(received.options.headers['X-CSRF-Token'], 'next-tab-token');
});

test('login and enrollment can start a session before a CSRF cookie exists', async () => {
  const calls = [];
  const api = createPlatformApi({
    cookieReader: () => assert.fail('pre-authentication must not rely on a session cookie'),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(200, { authenticated: true });
    }
  });
  await api.login('owner@example.test', 'test-password');
  await api.request('/auth/enroll', { method: 'POST', body: { userId: 'test-user' } });
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/auth/login', '/api/v1/auth/enroll']);
  for (const { options } of calls) {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal('X-CSRF-Token' in options.headers, false);
  }
});

test('only the two exact pre-authentication POSTs are exempt; other writes fail before fetch', async () => {
  let calls = 0;
  const api = createPlatformApi({
    cookieReader: () => '',
    fetchImpl: async () => { calls++; return jsonResponse(200, {}); }
  });
  const csrfMissing = error => error instanceof PlatformApiError && error.code === 'CSRF_TOKEN_MISSING';
  await assert.rejects(api.logout(), csrfMissing);
  await assert.rejects(api.refresh(), csrfMissing);
  for (const path of ['/auth/login/', '/auth/enroll/verify', '/auth/login?next=1', '/auth/session', '/orders']) {
    await assert.rejects(api.request(path, { method: 'POST' }), csrfMissing);
  }
  for (const path of ['/auth/login', '/auth/enroll', '/support/tickets/1']) {
    await assert.rejects(api.request(path, { method: 'PATCH' }), csrfMissing);
  }
  await assert.rejects(api.request('/customer/prescriptions', {
    method: 'POST', rawBody: new Blob(['test']), contentType: 'image/png'
  }), csrfMissing);
  assert.equal(calls, 0);
});

test('the workspace expiry hook notifies on 401 only and preserves the API error', async () => {
  let expired = 0;
  for (const status of [403, 404, 401]) {
    const api = createPlatformApi({
      onUnauthorized: () => expired++,
      fetchImpl: async () => jsonResponse(status, { error: 'DENIED' })
    });
    await assert.rejects(api.request('/orders'), { status, code: 'DENIED' });
    assert.equal(expired, status === 401 ? 1 : 0);
  }
});

test('only login, enrollment and public registration may start without a CSRF cookie', async () => {
  const calls = [];
  const api = createPlatformApi({
    cookieReader: () => '',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(201, { authenticated: true });
    }
  });
  for (const path of ['/auth/login', '/auth/enroll', '/auth/register', '/auth/register-entity']) {
    await api.request(path, { method: 'POST', body: {} });
  }
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(call.options.headers['X-CSRF-Token'], undefined);
    assert.equal(call.options.credentials, 'same-origin');
  }
  await assert.rejects(api.request('/auth/refresh', { method: 'POST', body: {} }), error =>
    error instanceof PlatformApiError && error.code === 'CSRF_TOKEN_MISSING');
  await assert.rejects(api.request('/orders', { method: 'POST', body: {} }), error =>
    error instanceof PlatformApiError && error.code === 'CSRF_TOKEN_MISSING');
  for (const [path, method] of [['/entity/profile', 'PATCH'], ['/entity/offers', 'POST'], ['/entity/offers/draft-1', 'DELETE'], ['/auth/register-entity', 'PATCH']]) {
    await assert.rejects(api.request(path, { method, body: {} }), error =>
      error instanceof PlatformApiError && error.code === 'CSRF_TOKEN_MISSING');
  }
  assert.equal(calls.length, 4);
});


test('platform client sends draft deletion as a CSRF-protected same-origin DELETE', async () => {
  let received;
  const api = createPlatformApi({
    cookieReader: () => '__Host-pharmacy_csrf=delete-token-123',
    fetchImpl: async (url, options) => {
      received = { url, options };
      return jsonResponse(200, { offerId: 'draft-1', deleted: true });
    }
  });
  const result = await api.request('/entity/offers/draft-1', { method: 'DELETE' });
  assert.deepEqual(result, { offerId: 'draft-1', deleted: true });
  assert.equal(received.url, '/api/v1/entity/offers/draft-1');
  assert.equal(received.options.method, 'DELETE');
  assert.equal(received.options.headers['X-CSRF-Token'], 'delete-token-123');
  assert.equal(received.options.credentials, 'same-origin');
  assert.equal(received.options.cache, 'no-store');
  assert.equal(received.options.redirect, 'error');
  assert.equal(received.options.body, undefined);
});

test('platform client surfaces server conflicts without retrying', async () => {
  let calls = 0;
  const api = createPlatformApi({
    cookieReader: () => 'pharmacy_csrf=csrf-token-123',
    fetchImpl: async () => { calls++; return jsonResponse(409, { error: 'ORDER_CONFLICT', message: 'Conflict' }); }
  });
  await assert.rejects(api.request('/orders/1/accept', {
    method: 'POST', body: {}, idempotencyKey: 'm9-order-accept-01'
  }), error => error instanceof PlatformApiError &&
    error.status === 409 && error.code === 'ORDER_CONFLICT' && error.message === 'Conflict');
  assert.equal(calls, 1);
});

test('platform client normalizes network errors and rejects unsafe paths or methods', async () => {
  const api = createPlatformApi({
    cookieReader: () => 'pharmacy_csrf=csrf-token-123',
    fetchImpl: async () => { throw new Error('offline'); }
  });
  await assert.rejects(api.request('/catalog/products'), error =>
    error instanceof PlatformApiError && error.code === 'NETWORK_ERROR');
  await assert.rejects(api.request('https://attacker.example/api'), TypeError);
  await assert.rejects(api.request('../auth/session'), TypeError);
  await assert.rejects(api.request('/auth/session', { method: 'PUT' }), TypeError);
});

test('CSRF cookie parser supports secure and local development cookie names', () => {
  assert.equal(readPlatformCsrfCookie('other=x; __Host-pharmacy_csrf=secure-token'), 'secure-token');
  assert.equal(readPlatformCsrfCookie('pharmacy_csrf=local-token'), 'local-token');
  assert.equal(readPlatformCsrfCookie('pharmacy_csrf='), null);
});

test('platform client sends raw prescription image bytes with CSRF and returns private image blobs',async()=>{
 let received;
 const api=createPlatformApi({
  cookieReader:()=> 'pharmacy_csrf=prescription-csrf',
  fetchImpl:async(url,options)=>{
   received={url,options};
   return {status:201,ok:true,async json(){return {prescription:{id:'rx-1'}};},
    async blob(){return new Blob(['private-image'],{type:'image/png'});}};
  }
 });
 const file=new Blob(['png-bytes'],{type:'image/png'});
 const result=await api.request('/customer/prescriptions',{method:'POST',rawBody:file,contentType:'image/png',
  idempotencyKey:'prescription-upload-001'});
 assert.equal(result.prescription.id,'rx-1');
 assert.equal(received.options.headers['Content-Type'],'image/png');
 assert.equal(received.options.headers['X-CSRF-Token'],'prescription-csrf');
 assert.equal(received.options.body,file);
 const image=await api.request('/customer/prescriptions/rx-1/image',{responseType:'blob'});
 assert.equal(await image.text(),'private-image');
 assert.equal(image.type,'image/png');
 await assert.rejects(api.request('/customer/prescriptions',{method:'POST',rawBody:file,contentType:'text/plain'}),TypeError);
});
