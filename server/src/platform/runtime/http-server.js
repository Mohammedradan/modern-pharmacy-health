import { createServer } from 'node:http';
import { isIP } from 'node:net';

export function createPlatformHttpServer({
  handler,
  maxBodyBytes = 16 * 1024,
  maxBodyBytesForPath = () => maxBodyBytes,
  trustedProxyAddresses = [],
  logger = () => {}
}) {
  if (typeof handler !== 'function' || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1024 ||
      typeof maxBodyBytesForPath !== 'function' || !Array.isArray(trustedProxyAddresses) || trustedProxyAddresses.some(value => typeof value !== 'string' || !isIP(value))) {
    throw new TypeError('A request handler and a body limit of at least 1024 bytes are required.');
  }

  const trustedProxies = new Set(trustedProxyAddresses.map(normalizeIp));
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
        const contentType=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase();
        const binaryPrescriptionUpload=method==='POST'&&url.pathname==='/api/v1/customer/prescriptions';
        // Private treatment-request media (request attachment + in-chat images) is
        // streamed as raw bytes; the handler verifies the real file signature.
        const binaryTreatmentUpload=method==='POST'&&
          (url.pathname==='/api/v1/customer/treatment-requests/attachments'||
           url.pathname==='/api/v1/treatment-requests/attachments');
        const binaryUpload=binaryPrescriptionUpload||binaryTreatmentUpload;
        if(binaryPrescriptionUpload&&!['image/jpeg','image/png'].includes(contentType)){
          res.writeHead(415,{'content-type':'application/json; charset=utf-8'});
          res.end(JSON.stringify({error:'PRESCRIPTION_IMAGE_REQUIRED'}));
          return;
        }
        if(binaryTreatmentUpload&&!['image/jpeg','image/png','image/webp','application/pdf'].includes(contentType)){
          res.writeHead(415,{'content-type':'application/json; charset=utf-8'});
          res.end(JSON.stringify({error:'PRESCRIPTION_IMAGE_REQUIRED'}));
          return;
        }
        if(!binaryUpload&&contentType!=='application/json'){
          res.writeHead(415,{'content-type':'application/json; charset=utf-8'});
          res.end(JSON.stringify({error:'JSON_REQUIRED'}));
          return;
        }
        const requestLimit=maxBodyBytesForPath({method,path:url.pathname,headers:req.headers});
        if(!Number.isSafeInteger(requestLimit)||requestLimit<1024||requestLimit>10*1024*1024){
          throw new TypeError('Invalid request body limit.');
        }
        const chunks=[];
        let size=0;
        for await(const chunk of req){
          size+=chunk.length;
          if(size>requestLimit){
            res.writeHead(413,{'content-type':'application/json; charset=utf-8'});
            res.end(JSON.stringify({error:'BODY_TOO_LARGE'}));
            return;
          }
          chunks.push(chunk);
        }
        const raw=Buffer.concat(chunks);
        if(binaryUpload){
          body=raw;
        }else{
          try{
            body=JSON.parse(raw.toString('utf8'));
            if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Invalid object');
          }catch{
            res.writeHead(400,{'content-type':'application/json; charset=utf-8'});
            res.end(JSON.stringify({error:'INVALID_JSON'}));
            return;
          }
        }
      }

      const result = await handler({
        method, path: url.pathname, query: Object.fromEntries(url.searchParams),
        headers: req.headers, body,
        remoteAddress: resolveClientAddress(req, trustedProxies)
      });
      const headers = result.headers || {};
      res.writeHead(result.status || 500, headers);
      if (result.status === 204 || result.body === null || result.body === undefined) {
        res.end();
      } else {
        res.end(Buffer.isBuffer(result.body)?result.body:JSON.stringify(result.body));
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


function normalizeIp(value) {
  return value.startsWith('::ffff:') ? value.slice(7) : value;
}

/**
 * Trust X-Real-IP only when the direct TCP peer is explicitly configured as a proxy.
 * The proxy must overwrite X-Real-IP with the original client address.
 * X-Forwarded-For is intentionally not used because client-supplied chains are easy to spoof.
 */
function resolveClientAddress(req, trustedProxies) {
  const peer = normalizeIp(req.socket.remoteAddress || '');
  if (trustedProxies.has(peer)) {
    const forwarded = req.headers['x-real-ip'];
    if (typeof forwarded === 'string' && isIP(forwarded.trim())) {
      return normalizeIp(forwarded.trim());
    }
  }
  return peer || 'unknown';
}
