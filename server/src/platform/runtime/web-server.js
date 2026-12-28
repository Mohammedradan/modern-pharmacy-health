import {createServer} from 'node:http';
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
import {brotliCompressSync,gzipSync,constants as zlibConstants} from 'node:zlib';
import {createPlatformProxy} from './http-proxy.js';

const MIME=Object.freeze({
 '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
 '.css':'text/css; charset=utf-8','.jpg':'image/jpeg','.jpeg':'image/jpeg',
 '.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml',
 '.ico':'image/x-icon','.woff2':'font/woff2','.ttf':'font/ttf'
});

const APP_PAGES=new Set([
 '/app/dashboard','/app/catalog','/app/inventory','/app/customers','/app/suppliers',
 '/app/branches','/app/staff','/app/orders','/app/courier','/app/purchasing',
 '/app/receiving','/app/pos','/app/reports','/app/accounting','/app/store',
 '/app/care','/app/review','/app/help','/app/support','/app/settings','/app/audit',
 '/app/categories','/app/publishing','/app/entities','/app/entity',
 '/app/guide','/app/login','/app/enroll','/app/register'
]);

// Public screens: reachable without a session, so they must never be redirected
// away from the platform entry. Everything else under /app is staff (or entity)
// only and gets the early 302 below.
const PUBLIC_APP_PAGES=new Set([
 '/app/login','/app/enroll','/app/register','/app/store','/app/care','/app/help'
]);

// Session cookie names: `__Host-` in production (secure cookies), plain in the
// loopback development launcher. Presence only — the platform API stays the
// single authority on whether the session is still valid.
const SESSION_COOKIES=Object.freeze(['__Host-pharmacy_session','pharmacy_session']);

// Cache policies. Fingerprinted bundles are immutable; fonts and the shared SVG
// sprite were previously served with `no-store` (the `/icons.svg` sprite was
// re-fetched four times per boot); documents and API responses never cache.
const IMMUTABLE='public, max-age=31536000, immutable';
const REVALIDATE='public, max-age=604800, stale-while-revalidate=86400';
const DOCUMENT='no-cache, no-store, must-revalidate';

const COMPRESSIBLE=new Set(['.html','.js','.css','.svg','.json','.txt','.ttf']);
const COMPRESSION_MIN_BYTES=860;

const LEGACY_APP_REDIRECTS=Object.freeze({
 '/admin.html':'/app/dashboard','/audit-logs.html':'/app/audit',
 '/branches-admin.html':'/app/branches','/catalog-browser.html':'/app/catalog',
 '/categories-admin.html':'/app/categories','/courier.html':'/app/courier',
 '/customer-account-admin.html':'/app/customers','/customer-prescriptions.html':'/app/care',
 '/customer-support.html':'/app/help','/enroll.html':'/app/enroll',
 '/entities-admin.html':'/app/entities','/entity-portal.html':'/app/entity',
 '/index.html':'/app/store','/inventory.html':'/app/inventory','/login.html':'/app/login',
 '/operations.html':'/app/orders','/pos.html':'/app/pos','/prescriptions.html':'/app/review',
 '/publishing-admin.html':'/app/publishing','/purchasing.html':'/app/purchasing',
 '/receiving.html':'/app/receiving','/register.html':'/app/register','/reports.html':'/app/reports',
 '/settings-admin.html':'/app/settings','/staff-admin.html':'/app/staff',
 '/staff-support.html':'/app/support','/storefront.html':'/app/store',
 '/treatment-request.html':'/app/care'
});

function builtDashboardRoot(directory){
 if(typeof directory!=='string'||!directory)return null;
 const root=resolve(directory);
 try{
  const entry=resolve(root,'index.html'),info=lstatSync(entry),actual=realpathSync(entry);
  if(info.isSymbolicLink()||!info.isFile()||!actual.startsWith(root+sep))return null;
  return root;
 }catch{return null;}
}

function hasSessionCookie(header){
 const cookies=String(header||'');
 for(const name of SESSION_COOKIES){
  const pattern=new RegExp('(?:^|;\\s*)'+name+'=[^;]+');
  if(pattern.test(cookies))return true;
 }
 return false;
}

/** Longest matching negotiated encoding. Returns null when the client is identity-only. */
function negotiateEncoding(header){
 const value=String(header||'').toLowerCase();
 if(/\bbr\b/.test(value))return 'br';
 if(/\bgzip\b/.test(value))return 'gzip';
 return null;
}

/**
 * §Performance budget: text assets are compressed once and reused, so a repeat
 * visit transfers the 44 kB entry stylesheet as ~9 kB.
 */
function compress(bytes, encoding){
 return encoding==='br'
  ? brotliCompressSync(bytes,{params:{[zlibConstants.BROTLI_PARAM_QUALITY]:9}})
  : gzipSync(bytes,{level:9});
}

export function createPlatformWebServer({
 publicDir,dashboardDir,platformUpstreamUrl='http://127.0.0.1:3211',logger=()=>{},
 compressAssets=true
}={}){
 if(typeof publicDir!=='string'||!publicDir)throw new TypeError('A public directory is required.');
 const root=realpathSync(resolve(publicDir)),dashboardRoot=builtDashboardRoot(dashboardDir);
 const proxy=createPlatformProxy({upstreamUrl:platformUpstreamUrl,logger});
 // Bounded cache of compressed variants keyed by path:mtime:encoding.
 const compressed=new Map();
 const COMPRESSED_CACHE_LIMIT=180;
 function cachedCompressed(key,bytes,encoding){
  const hit=compressed.get(key);
  if(hit)return hit;
  const body=compress(bytes,encoding);
  if(compressed.size>=COMPRESSED_CACHE_LIMIT)compressed.clear();
  compressed.set(key,body);
  return body;
 }
 return createServer((req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Cache-Control','no-store');
  try{
   const method=String(req.method||'GET').toUpperCase();
   const url=new URL(req.url||'/', 'http://pharmacy.local');
   if(url.pathname.startsWith('/api/v1/')){
    if(!['GET','POST','PATCH'].includes(method)){
     res.writeHead(405,{allow:'GET, POST, PATCH'});res.end();return;
    }
    proxy(req,res);return;
   }
   if(method!=='GET'&&method!=='HEAD'){
    res.writeHead(405,{allow:'GET, HEAD'});res.end();return;
   }
   let filename;
   try{filename=decodeURIComponent(url.pathname==='/' ? '/' : url.pathname);}
   catch{res.writeHead(400);res.end();return;}
   if(dashboardRoot){
    const destination=filename==='/'?'/app/store':LEGACY_APP_REDIRECTS[filename];
    if(destination){
     res.writeHead(302,{Location:destination+url.search});res.end();return;
    }
    // Signed-out staff navigation is answered before a single bundle is sent.
    // `returnTo` keeps the deep link so the login screen can restore it.
    if(!PUBLIC_APP_PAGES.has(filename)&&
       (APP_PAGES.has(filename)||/^\/app\/[^/]+$/.test(filename))&&
       !/\.[^/]+$/.test(filename)&&
       !hasSessionCookie(req.headers.cookie)){
     const returnTo=filename+(url.search||'');
     res.writeHead(302,{
      Location:'/app/login?returnTo='+encodeURIComponent(returnTo),
      'Cache-Control':DOCUMENT
     });
     res.end();
     return;
    }
   }
   let staticRoot=root;
   // Known pages and flat extensionless staff routes use the SPA entry.
   // Nested unknown paths and missing fingerprinted assets remain 404.
   const appPage=APP_PAGES.has(filename);
   const appRouteFallback=/^\/app\/[^/]+$/.test(filename) && !/\.[^/]+$/.test(filename);
   const fingerprintedBundle=/^\/app\/index-[a-zA-Z0-9_-]+\.(js|css|jpg|jpeg|png|webp|svg|ico|woff2)$/i.test(filename);
   if(dashboardRoot && (appPage||appRouteFallback||fingerprintedBundle)){
    staticRoot=dashboardRoot;
    filename=(appPage||appRouteFallback)?'index.html':filename.slice(5);
   }else if(filename==='/')filename='index.html';
   else filename=filename.slice(1);
   if(!filename||filename.includes('/')||filename.includes('\\')||filename==='.'||filename==='..'){
    res.writeHead(404);res.end();return;
   }
   const extension=extname(filename).toLowerCase();
   const type=MIME[extension];
   if(!type){res.writeHead(404);res.end();return;}
   const file=resolve(staticRoot,filename);
   if(!file.startsWith(staticRoot+sep)){res.writeHead(404);res.end();return;}
   let bytes,version;
   try{
    const info=lstatSync(file),actual=realpathSync(file);
    if(info.isSymbolicLink()||!actual.startsWith(staticRoot+sep))throw new Error('Static path escaped public root.');
    bytes=readFileSync(actual);
    version=info.mtimeMs;
   }catch{res.writeHead(404);res.end();return;}
   const cacheControl=staticRoot===dashboardRoot && fingerprintedBundle
    ? IMMUTABLE
    : extension==='.html'
     ? DOCUMENT
     : REVALIDATE;
   const headers={
    'Content-Type':type,
    'Cache-Control':cacheControl,
    'Vary':'Accept-Encoding'
   };
   // Only the platform entry document is served from the build root as HTML;
   // public pages are documents too and follow the same no-store policy.
   const compressible=compressAssets&&COMPRESSIBLE.has(extension)&&bytes.length>=COMPRESSION_MIN_BYTES;
   const encoding=compressible?negotiateEncoding(req.headers['accept-encoding']):null;
   if(encoding){
    const body=cachedCompressed(actualKey(staticRoot,filename,version,encoding),bytes,encoding);
    headers['Content-Encoding']=encoding;
    headers['Content-Length']=body.length;
    res.writeHead(200,headers);
    res.end(method==='HEAD'?undefined:body);
    return;
   }
   headers['Content-Length']=bytes.length;
   res.writeHead(200,headers);
   res.end(method==='HEAD'?undefined:bytes);
  }catch(error){
   logger(error);
   if(!res.headersSent){res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});res.end('Internal Server Error');}
   else res.destroy();
  }
 });
}

function actualKey(staticRoot,filename,version,encoding){
 return staticRoot+':'+filename+':'+version+':'+encoding;
}
