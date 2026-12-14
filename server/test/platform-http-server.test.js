import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatformHttpServer } from '../src/platform/runtime/http-server.js';

async function withServer(t, options = {}) {
  const calls = [];
  const server = createPlatformHttpServer({
    maxBodyBytes: 1024,
    handler: async input => {
      calls.push(input);
      return { status: 200, headers: { 'content-type': 'application/json' }, body: { method: input.method, path: input.path, body: input.body } };
    },
    ...options
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, calls };
}

test('platform HTTP server parses bounded JSON and forwards normalized request data', async t => {
  const { url, calls } = await withServer(t);
  const result = await fetch(url + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://pharmacy.example.test' },
    body: JSON.stringify({ identifier: 'owner@example.test' })
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), {
    method: 'POST', path: '/api/v1/auth/login', body: { identifier: 'owner@example.test' }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.origin, 'https://pharmacy.example.test');
});

test('platform HTTP server rejects unsupported content type and malformed JSON', async t => {
  const { url, calls } = await withServer(t);
  const wrongType = await fetch(url + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello'
  });
  assert.equal(wrongType.status, 415);
  const malformed = await fetch(url + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad'
  });
  assert.equal(malformed.status, 400);
  assert.equal(calls.length, 0);
});

test('platform HTTP server rejects oversized bodies and paths outside the versioned API', async t => {
  const { url, calls } = await withServer(t);
  const oversized = await fetch(url + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: 'x'.repeat(2000) })
  });
  assert.equal(oversized.status, 413);
  const missing = await fetch(url + '/outside/v1/orders');
  assert.equal(missing.status, 404);
  assert.equal(calls.length, 0);
});


test('platform HTTP server accepts bounded JSON PATCH requests for identity lifecycle APIs', async t => {
  const { url, calls } = await withServer(t);
  const result = await fetch(url + '/api/v1/users/user-1/status', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: 'https://pharmacy.example.test' },
    body: JSON.stringify({ isActive: false })
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    method: 'PATCH', path: '/api/v1/users/user-1/status', body: { isActive: false }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'PATCH');
});


test('platform HTTP server ignores spoofed client IP headers from untrusted peers', async t => {
  const { url, calls } = await withServer(t);
  const response = await fetch(url + '/api/v1/auth/session', {
    headers: { 'x-real-ip': '198.51.100.77', 'x-forwarded-for': '203.0.113.55' }
  });
  assert.equal(response.status, 200);
  assert.notEqual(calls[0].remoteAddress, '198.51.100.77');
  assert.notEqual(calls[0].remoteAddress, '203.0.113.55');
});

test('platform HTTP server accepts X-Real-IP only from an explicitly trusted proxy', async t => {
  const { url, calls } = await withServer(t, { trustedProxyAddresses: ['127.0.0.1', '::1'] });
  const response = await fetch(url + '/api/v1/auth/session', {
    headers: { 'x-real-ip': '198.51.100.77', 'x-forwarded-for': '203.0.113.55' }
  });
  assert.equal(response.status, 200);
  assert.equal(calls[0].remoteAddress, '198.51.100.77');
});

test('platform HTTP server accepts only bounded raw JPEG/PNG on the customer prescription upload route and streams binary responses',async t=>{
 const calls=[];
 const server=createPlatformHttpServer({
  maxBodyBytes:1024,
  maxBodyBytesForPath:({method,path})=>method==='POST'&&path==='/api/v1/customer/prescriptions'?2048:1024,
  handler:async input=>{calls.push(input);return {status:200,headers:{'content-type':'image/png'},body:input.body};}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url='http://127.0.0.1:'+server.address().port;
 const bytes=Buffer.from([137,80,78,71,13,10,26,10,1,2,3]);
 const accepted=await fetch(url+'/api/v1/customer/prescriptions',{method:'POST',headers:{'content-type':'image/png'},body:bytes});
 assert.equal(accepted.status,200);assert.deepEqual(Buffer.from(await accepted.arrayBuffer()),bytes);
 assert.ok(Buffer.isBuffer(calls[0].body));assert.deepEqual(calls[0].body,bytes);
 const wrongPath=await fetch(url+'/api/v1/auth/login',{method:'POST',headers:{'content-type':'image/png'},body:bytes});
 assert.equal(wrongPath.status,415);
 const oversized=await fetch(url+'/api/v1/customer/prescriptions',{method:'POST',headers:{'content-type':'image/jpeg'},body:Buffer.alloc(2049)});
 assert.equal(oversized.status,413);
 assert.equal(calls.length,1);
});
