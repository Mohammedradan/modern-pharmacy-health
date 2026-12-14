import { request as httpRequest } from 'node:http';
import { isIP } from 'node:net';

const METHODS = new Set(['GET', 'POST', 'PATCH']);
const REQUEST_HEADERS = [
  'accept', 'content-type', 'content-length', 'cookie', 'origin',
  'x-csrf-token', 'idempotency-key', 'x-expected-viewer', 'x-expected-branch'
];

function normalizeIp(value) {
  return String(value || '').replace(/^::ffff:/, '');
}

function sendError(res, status, code) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify({ error: code });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

/**
 * Same-origin reverse proxy for the isolated platform API.
 * The upstream is deliberately restricted to loopback to avoid turning this into an SSRF proxy.
 */
export function createPlatformProxy({
  upstreamUrl = 'http://127.0.0.1:3211',
  timeoutMs = 15_000,
  logger = () => {}
} = {}) {
  if (typeof upstreamUrl !== 'string' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000) {
    throw new TypeError('A loopback upstream URL and timeout of at least one second are required.');
  }
  const target = new URL(upstreamUrl);
  if (target.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(target.hostname) ||
      target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new TypeError('The platform proxy upstream must be a plain HTTP loopback origin.');
  }

  return function proxyPlatformRequest(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://proxy.local').pathname;
    } catch {
      sendError(res, 400, 'INVALID_PATH');
      return;
    }
    if (!pathname.startsWith('/api/v1/')) {
      sendError(res, 404, 'NOT_FOUND');
      return;
    }
    const method = String(req.method || 'GET').toUpperCase();
    if (!METHODS.has(method)) {
      res.setHeader('allow', 'GET, POST, PATCH');
      sendError(res, 405, 'METHOD_NOT_ALLOWED');
      return;
    }

    const headers = {};
    for (const name of REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    // Never trust a client-supplied forwarding header. The platform only trusts this
    // value when the direct peer is explicitly configured as a trusted loopback proxy.
    const clientIp = normalizeIp(req.socket?.remoteAddress);
    if (isIP(clientIp)) headers['x-real-ip'] = clientIp;

    const upstream = httpRequest({
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port ? Number(target.port) : 3211,
      method,
      path: req.url || pathname,
      headers
    }, upstreamRes => {
      const responseHeaders = {
        'cache-control': upstreamRes.headers['cache-control'] || 'no-store'
      };
      for (const name of ['content-type', 'set-cookie', 'retry-after']) {
        const value = upstreamRes.headers[name];
        if (value !== undefined) responseHeaders[name] = value;
      }
      res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
      upstreamRes.pipe(res);
    });

    upstream.setTimeout(timeoutMs, () => upstream.destroy(new Error('Platform upstream timed out.')));
    upstream.on('error', error => {
      logger(error);
      sendError(res, 502, 'PLATFORM_UNAVAILABLE');
    });
    req.on('aborted', () => upstream.destroy(new Error('Client request aborted.')));
    req.pipe(upstream);
  };
}
