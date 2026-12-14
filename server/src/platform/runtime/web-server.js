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

export function createPlatformWebServer({
 publicDir,dashboardDir,platformUpstreamUrl='http://127.0.0.1:3211',logger=()=>{}
}={}){
 if(typeof publicDir!=='string'||!publicDir)throw new TypeError('A public directory is required.');
 const root=realpathSync(resolve(publicDir)),proxy=createPlatformProxy({upstreamUrl:platformUpstreamUrl,logger});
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
   let staticRoot=root;
   // Only the optional Vite entry point and its flat, fingerprinted bundles.
   const appPage=filename==='/app/dashboard'||filename==='/app/catalog'||filename==='/app/inventory'||filename==='/app/customers'||filename==='/app/suppliers'||filename==='/app/branches'||filename==='/app/staff'||filename==='/app/orders'||filename==='/app/courier'||filename==='/app/purchasing'||filename==='/app/receiving'||filename==='/app/pos'||filename==='/app/reports'||filename==='/app/accounting'||filename==='/app/store'||filename==='/app/care'||filename==='/app/review'||filename==='/app/help'||filename==='/app/support'||filename==='/app/settings'||filename==='/app/audit'||filename==='/app/login'||filename==='/app/enroll'||filename==='/app/register';
   if(dashboardDir && (appPage||/^\/app\/index-[a-zA-Z0-9_-]+\.(js|css)$/.test(filename))){
    staticRoot=resolve(dashboardDir);
    filename=appPage?'index.html':filename.slice(5);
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
   res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length});
   res.end(method==='HEAD'?undefined:bytes);
  }catch(error){
   logger(error);
   if(!res.headersSent){res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});res.end('Internal Server Error');}
   else res.destroy();
  }
 });
}
