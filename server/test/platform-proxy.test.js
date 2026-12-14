import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { createPlatformProxy } from '../src/platform/runtime/http-proxy.js';

function listen(server) {
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => server.address().port);
}
function close(server) {
  return new Promise(resolve => server.close(resolve));
}
function request(port, { method = 'GET', path = '/', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('same-origin platform proxy preserves security context and multi-cookie responses', async t => {
  let received;
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = {
      method: req.method, url: req.url, origin: req.headers.origin,
      cookie: req.headers.cookie, csrf: req.headers['x-csrf-token'],
      idempotency: req.headers['idempotency-key'], forwardedIp: req.headers['x-real-ip'],
      body: Buffer.concat(chunks).toString('utf8')
    };
    res.writeHead(201, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': ['session=opaque; HttpOnly; Path=/', 'csrf=readable; Path=/']
    });
    res.end(JSON.stringify({ ok: true }));
  });
  const upstreamPort = await listen(upstream);
  t.after(() => close(upstream));

  const proxyServer = createServer(createPlatformProxy({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`
  }));
  const proxyPort = await listen(proxyServer);
  t.after(() => close(proxyServer));

  const result = await request(proxyPort, {
    method: 'POST',
    path: '/api/v1/orders?status=submitted',
    headers: {
      origin: 'http://pharmacy.local.test',
      cookie: 'session=opaque; csrf=readable',
      'x-csrf-token': 'readable',
      'idempotency-key': 'm9-proxy-key-0001',
      'x-real-ip': '203.0.113.99',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ lines: [] })
  });

  assert.equal(result.status, 201);
  assert.deepEqual(JSON.parse(result.body), { ok: true });
  assert.deepEqual(result.headers['set-cookie'], [
    'session=opaque; HttpOnly; Path=/',
    'csrf=readable; Path=/'
  ]);
  assert.equal(received.method, 'POST');
  assert.equal(received.url, '/api/v1/orders?status=submitted');
  assert.equal(received.origin, 'http://pharmacy.local.test');
  assert.equal(received.cookie, 'session=opaque; csrf=readable');
  assert.equal(received.csrf, 'readable');
  assert.equal(received.idempotency, 'm9-proxy-key-0001');
  assert.equal(received.forwardedIp, '127.0.0.1');
  assert.deepEqual(JSON.parse(received.body), { lines: [] });
});

test('proxy rejects non-platform paths and unsupported methods without contacting upstream', async t => {
  const upstream = createServer((_req, res) => res.end('unexpected'));
  const upstreamPort = await listen(upstream);
  t.after(() => close(upstream));
  const proxyServer = createServer(createPlatformProxy({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`
  }));
  const proxyPort = await listen(proxyServer);
  t.after(() => close(proxyServer));

  const missing = await request(proxyPort, { path: '/api/orders' });
  assert.equal(missing.status, 404);
  const method = await request(proxyPort, { method: 'DELETE', path: '/api/v1/orders/1' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.allow, 'GET, POST, PATCH');
});

test('proxy reports a bounded upstream failure as 502 JSON', async t => {
  const upstream = createServer((_req, res) => res.end('unused'));
  const port = await listen(upstream);
  await close(upstream);
  const proxyServer = createServer(createPlatformProxy({
    upstreamUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 1000
  }));
  const proxyPort = await listen(proxyServer);
  t.after(() => close(proxyServer));

  const result = await request(proxyPort, { path: '/api/v1/auth/session' });
  assert.equal(result.status, 502);
  assert.deepEqual(JSON.parse(result.body), { error: 'PLATFORM_UNAVAILABLE' });
});

test('proxy refuses non-loopback or non-HTTP upstreams', () => {
  assert.throws(() => createPlatformProxy({ upstreamUrl: 'http://example.com:3211' }), /loopback/);
  assert.throws(() => createPlatformProxy({ upstreamUrl: 'https://127.0.0.1:3211' }), /loopback/);
});
