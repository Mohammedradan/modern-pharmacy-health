import {createServer} from 'node:http';
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {resolve,extname,sep} from 'node:path';
import {createPlatformProxy} from './http-proxy.js';

const MIME=Object.freeze({
 '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
 '.css':'text/css; charset=utf-8','.jpg':'image/jpeg','.jpeg':'image/jpeg',
 '.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml',
 '.ico':'image/x-icon','.woff2':'font/woff2'
});

const APP_PAGES=new Set([
 '/app/dashboard','/app/catalog','/app/inventory','/app/customers','/app/suppliers',
 '/app/branches','/app/staff','/app/orders','/app/courier','/app/purchasing',
 '/app/receiving','/app/pos','/app/reports','/app/accounting','/app/store',
 '/app/care','/app/review','/app/help','/app/support','/app/settings','/app/audit',
 '/app/categories','/app/publishing','/app/entities','/app/entity',
 '/app/login','/app/enroll','/app/register'
]);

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

export function createPlatformWebServer({
 publicDir,dashboardDir,platformUpstreamUrl='http://127.0.0.1:3211',logger=()=>{}
}={}){
 if(typeof publicDir!=='string'||!publicDir)throw new TypeError('A public directory is required.');
 const root=realpathSync(resolve(publicDir)),dashboardRoot=builtDashboardRoot(dashboardDir);
 const proxy=createPlatformProxy({upstreamUrl:platformUpstreamUrl,logger});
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
   }
   let staticRoot=root;
   // Known routes and unknown extensionless one-segment routes use the SPA entry.
   // Fingerprinted bundles remain exact files; a missing JS/CSS asset must stay 404.
   const appPage=APP_PAGES.has(filename);
   const appRouteFallback=filename.startsWith('/app/') && !/\.[^/]+$/.test(filename);
   const fingerprintedBundle=/^\/app\/index-[a-zA-Z0-9_-]+\.(js|css|jpg|jpeg|png|webp|svg|ico|woff2)$/i.test(filename);
   if(dashboardRoot && (appPage||appRouteFallback||fingerprintedBundle)){
    staticRoot=dashboardRoot;
    filename=(appPage||appRouteFallback)?'index.html':filename.slice(5);
   }else if(filename==='/')filename='index.html';
   else filename=filename.slice(1);
   if(!filename||filename.includes('/')||filename.includes('\\')||filename==='.'||filename==='..'){
    res.writeHead(404);res.end();return;
   }
   const type=MIME[extname(filename).toLowerCase()];
   if(!type){res.writeHead(404);res.end();return;}
   const file=resolve(staticRoot,filename);
   if(!file.startsWith(staticRoot+sep)){res.writeHead(404);res.end();return;}
   let bytes;
   try{
    const info=lstatSync(file),actual=realpathSync(file);
    if(info.isSymbolicLink()||!actual.startsWith(staticRoot+sep))throw new Error('Static path escaped public root.');
    bytes=readFileSync(actual);
   }catch{res.writeHead(404);res.end();return;}
   const cacheControl=staticRoot===dashboardRoot && fingerprintedBundle
    ? 'public, max-age=31536000, immutable'
    : 'no-store';
   res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length,'Cache-Control':cacheControl});
   res.end(method==='HEAD'?undefined:bytes);
  }catch(error){
   logger(error);
   if(!res.headersSent){res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});res.end('Internal Server Error');}
   else res.destroy();
  }
 });
}
