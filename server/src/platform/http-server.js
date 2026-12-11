import { createServer } from 'node:http';

export function createPlatformHttpServer({
  handler,
  maxBodyBytes = 16 * 1024,
  logger = () => {}
}) {
  if (typeof handler !== 'function' || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1024) {
    throw new TypeError('A request handler and a body limit of at least 1024 bytes are required.');
  }

  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");

    try {
      const method = req.method || 'GET';
      if (!['GET', 'POST', 'PATCH'].includes(method)) {
        res.writeHead(405, { allow: 'GET, POST, PATCH' });
        res.end();
        return;
      }
      const url = new URL(req.url || '/', 'http://platform.local');
      if (!url.pathname.startsWith('/api/v1/')) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'NOT_FOUND' }));
        return;
      }

      let body = {};
      if (method !== 'GET') {
        if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
          res.writeHead(415, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'JSON_REQUIRED' }));
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxBodyBytes) {
            res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'BODY_TOO_LARGE' }));
            return;
          }
          chunks.push(chunk);
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid object');
        } catch {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'INVALID_JSON' }));
          return;
        }
      }

      const result = await handler({
        method, path: url.pathname, headers: req.headers, body,
        remoteAddress: req.socket.remoteAddress || 'unknown'
      });
      const headers = result.headers || {};
      res.writeHead(result.status || 500, headers);
      if (result.status === 204 || result.body === null || result.body === undefined) {
        res.end();
      } else {
        res.end(JSON.stringify(result.body));
      }
    } catch (error) {
      logger(error);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'INTERNAL_ERROR' }));
      } else {
        res.destroy();
      }
    }
  });
}
