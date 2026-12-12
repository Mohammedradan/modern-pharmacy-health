import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,symlinkSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {createPlatformWebServer} from '../src/platform/web-server.js';

function listen(server){
 return new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve('http://127.0.0.1:'+server.address().port);});
 });
}
function close(server){return new Promise(resolve=>server.close(()=>resolve()));}

test('platform web runtime serves only public platform pages and proxies only versioned API routes',async t=>{
 const root=mkdtempSync(join(tmpdir(),'platform-web-public-'));
 const outside=mkdtempSync(join(tmpdir(),'platform-web-outside-'));
 writeFileSync(join(root,'index.html'),'<main>platform landing</main>');
 writeFileSync(join(root,'storefront.html'),'<main>platform storefront</main>');
 writeFileSync(join(outside,'secret.js'),'must not be served');
 symlinkSync(join(outside,'secret.js'),join(root,'linked.js'));
 t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});});

 const upstream=createServer((req,res)=>{
  res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify({path:req.url,method:req.method}));
 });
 const upstreamUrl=await listen(upstream);
 const web=createPlatformWebServer({publicDir:root,platformUpstreamUrl:upstreamUrl});
 const base=await listen(web);
 t.after(async()=>{await close(web);await close(upstream);});

 const home=await fetch(base+'/');
 assert.equal(home.status,200);
 assert.match(await home.text(),/platform landing/);
 assert.equal(home.headers.get('x-content-type-options'),'nosniff');
 assert.match(home.headers.get('content-security-policy'),/blob:/);
 const page=await fetch(base+'/storefront.html');
 assert.equal(page.status,200);assert.match(await page.text(),/platform storefront/);
 const api=await fetch(base+'/api/v1/auth/session');
 assert.equal(api.status,200);assert.deepEqual(await api.json(),{path:'/api/v1/auth/session',method:'GET'});
 const legacy=await fetch(base+'/api/orders');
 assert.equal(legacy.status,404);
 const traversal=await fetch(base+'/..%2fsecret.js');
 assert.equal(traversal.status,404);
 const symlink=await fetch(base+'/linked.js');
 assert.equal(symlink.status,404);
 const unknown=await fetch(base+'/not-found.html');
 assert.equal(unknown.status,404);
 const mutation=await fetch(base+'/storefront.html',{method:'POST'});
 assert.equal(mutation.status,405);
 const unsupportedApi=await fetch(base+'/api/v1/auth/session',{method:'DELETE'});
 assert.equal(unsupportedApi.status,405);
});

test('platform landing page does not load the legacy demo application',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/storefront\.html/);
 assert.match(html,/operations\.html/);
 assert.match(html,/prescriptions\.html/);
 assert.doesNotMatch(html,/app\.js|data-act=|demo-roles/);
});

test('platform launchers are syntactically valid and npm start no longer selects the legacy runtime',()=>{
 const root=new URL('../',import.meta.url);
 for(const file of ['start-platform.mjs','start-phone.mjs','src/platform/web-server.js']){
  execFileSync(process.execPath,['--check',new URL(file,root).pathname],{stdio:'pipe'});
 }
 const packageJson=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 assert.equal(packageJson.scripts.start,'node start-platform.mjs');
 assert.equal(packageJson.scripts['start:phone'],'node start-phone.mjs');
 assert.equal(packageJson.scripts['start:legacy'],'node server.mjs');
 const launcher=readFileSync(new URL('../start-platform.mjs',import.meta.url),'utf8');
 assert.match(launcher,/api\/v1\/health/);
 assert.match(launcher,/PHARMACY_ALLOWED_ORIGINS/);
 assert.match(launcher,/PHARMACY_SECURE_COOKIES/);
});
