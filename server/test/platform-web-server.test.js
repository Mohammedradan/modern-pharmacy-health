import {fileURLToPath} from "node:url";
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readdirSync,mkdirSync,mkdtempSync,writeFileSync,symlinkSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createPlatformWebServer} from '../src/platform/runtime/web-server.js';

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

test('platform dashboard starts the authenticated shell, not the legacy demo application',()=>{
 const html=readFileSync(new URL('../public/admin.html',import.meta.url),'utf8');
 assert.match(html,/platform-home\.js/);
 assert.match(html,/platform-shell\.css/);
 assert.match(html,/id="shortcuts"/);
 assert.doesNotMatch(html,/app\.js|data-act=|demo-roles/);
});

test('platform launchers are syntactically valid and npm start no longer selects the legacy runtime',()=>{
 const root=new URL('../',import.meta.url);
 for(const file of ['start-platform.mjs','start-phone.mjs','src/platform/runtime/web-server.js']){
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

async function freePort(){
 const server=createServer();
 const url=await listen(server);
 const port=server.address().port;
 await close(server);
 return port;
}

test('platform launcher starts an isolated API and platform-only web origin end to end',async t=>{
 const webPort=await freePort();
 let apiPort=await freePort();
 while(apiPort===webPort)apiPort=await freePort();
 const runtimeDir=mkdtempSync(join(tmpdir(),'platform-runtime-e2e-'));
 const dbPath=join(runtimeDir,'platform.sqlite');
 const child=spawn(process.execPath,[new URL('../start-platform.mjs',import.meta.url).pathname],{
  env:{...process.env,PHARMACY_WEB_HOST:'127.0.0.1',PHARMACY_WEB_PORT:String(webPort),
   PHARMACY_PLATFORM_PORT:String(apiPort),PHARMACY_V1_DB:dbPath,PHARMACY_ALLOWED_ORIGINS:'',
   PHARMACY_AUTH_THROTTLE_SECRET:'test-runtime-secret-'.padEnd(40,'x'),PHARMACY_WEBHOOK_SECRET_KEY:'test-webhook-secret-'.padEnd(40,'x'),PHARMACY_SECURE_COOKIES:'false'},
  stdio:'ignore'
 });
 t.after(async()=>{
  if(child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),new Promise(resolve=>setTimeout(resolve,3000))]);}
  for(const suffix of ['', '-wal', '-shm'])rmSync(dbPath+suffix,{force:true});
  rmSync(runtimeDir,{recursive:true,force:true});
 });
 const base='http://127.0.0.1:'+webPort;
 let ready=false,lastError;
 const deadline=Date.now()+20000;
 while(Date.now()<deadline&&!ready&&child.exitCode===null){
  try{
   const home=await fetch(base+'/',{signal:AbortSignal.timeout(1000)});
   const health=await fetch(base+'/api/v1/health',{signal:AbortSignal.timeout(1000)});
   if(home.ok&&health.ok){
    const body=await health.json();
    ready=body.service==='modern-pharmacy-platform'&&body.version===1;
   }
  }catch(error){lastError=error;}
  if(!ready)await new Promise(resolve=>setTimeout(resolve,200));
 }
 assert.equal(ready,true,'platform launcher failed to become ready: '+(lastError?.message||'child exit '+child.exitCode));
 const hasDashboardBuild=existsSync(new URL('../../web/dist/index.html',import.meta.url));
 const legacyLogin=await fetch(base+'/login.html',{redirect:'manual'});
 if(hasDashboardBuild){
  assert.equal(legacyLogin.status,302);
  assert.equal(legacyLogin.headers.get('location'),'/app/login');
  const login=await fetch(base+'/app/login');
  assert.equal(login.status,200);
  assert.equal(login.headers.get('cache-control'),'no-cache, no-store, must-revalidate');
  // Signed-out staff navigation is answered before any bundle is sent.
  const signedOut=await fetch(base+'/app/dashboard',{redirect:'manual'});
  assert.equal(signedOut.status,302);
  assert.equal(signedOut.headers.get('location'),'/app/login?returnTo=%2Fapp%2Fdashboard');
  assert.match(login.headers.get('content-security-policy'),/script-src 'self'/);
  assert.match(await login.text(),/id="root"/);
 }else{
  assert.equal(legacyLogin.status,200);
  assert.match(await legacyLogin.text(),/تسجيل الدخول/);
  assert.equal((await fetch(base+'/app/login')).status,404);
 }
 const font=await fetch(base+'/alexandria-arabic.woff2');
 assert.equal(font.headers.get('content-type'),'font/woff2');
 const legacy=await fetch(base+'/api/orders');
 assert.equal(legacy.status,404);
});

test('missing optional dashboard leaves the public fallback pages available', async t => {
 const root=mkdtempSync(join(tmpdir(),'dashboard-missing-'));
 const dashboardDir=join(root,'dist');
 writeFileSync(join(root,'index.html'),'legacy store');
 writeFileSync(join(root,'admin.html'),'legacy admin');
 const web=createPlatformWebServer({publicDir:root,dashboardDir});
 const base=await listen(web);
 t.after(async()=>{await close(web);rmSync(root,{recursive:true,force:true});});
 const home=await fetch(base+'/',{redirect:'manual'});
 assert.equal(home.status,200);
 assert.equal(await home.text(),'legacy store');
 const admin=await fetch(base+'/admin.html',{redirect:'manual'});
 assert.equal(admin.status,200);
 assert.equal(await admin.text(),'legacy admin');
 for(const path of ['/app/store','/app/dashboard','/app/login','/app/unknown-route']) assert.equal((await fetch(base+path)).status,404,path);
});

test('empty optional dashboard directory leaves public fallback pages available', async t => {
 const root=mkdtempSync(join(tmpdir(),'dashboard-empty-'));
 const dashboardDir=join(root,'dist');
 mkdirSync(dashboardDir);
 writeFileSync(join(root,'index.html'),'public store');
 writeFileSync(join(root,'admin.html'),'public admin');
 const web=createPlatformWebServer({publicDir:root,dashboardDir});
 const base=await listen(web);
 t.after(async()=>{await close(web);rmSync(root,{recursive:true,force:true});});
 assert.equal(await (await fetch(base+'/')).text(),'public store');
 const admin=await fetch(base+'/admin.html',{redirect:'manual'});
 assert.equal(admin.status,200);
 assert.equal(await admin.text(),'public admin');
 assert.equal((await fetch(base+'/app/dashboard')).status,404);
});

test('optional dashboard serves SPA routes and immutable fingerprinted assets with platform CSP', async t => {
 const root=mkdtempSync(join(tmpdir(),'dashboard-build-'));
 const dashboardDir=join(root,'dist');
 mkdirSync(dashboardDir);
 writeFileSync(join(root,'index.html'),'store');
 writeFileSync(join(dashboardDir,'index.html'),'pilot');
 const web=createPlatformWebServer({publicDir:root,dashboardDir});
 const base=await listen(web);
 t.after(async()=>{await close(web);rmSync(root,{recursive:true,force:true});});
 writeFileSync(join(dashboardDir,'index-123.js'),'export {}');
 writeFileSync(join(dashboardDir,'index-123.css'),'body{}');
 writeFileSync(join(dashboardDir,'index-123.woff2'),'font-bytes');
 writeFileSync(join(dashboardDir,'private.js'),'not public');
 symlinkSync(join(root,'index.html'),join(dashboardDir,'index-link.js'));
 // A signed-in browser keeps receiving the SPA shell for every app route.
 const session={headers:{cookie:'pharmacy_session=active'}};
 const publicPages=new Set(['store','care','help','login','enroll','register']);
 for(const name of ['customers','suppliers','branches','staff','orders','courier','purchasing','receiving','pos','reports','accounting','store','care','review','help','support','settings','audit','login','enroll','register','categories','publishing','entities','entity','guide']) {
  assert.equal(await (await fetch(base+'/app/'+name,session)).text(),'pilot');
  assert.equal((await fetch(base+'/app/'+name+'/other')).status,404);
  if(publicPages.has(name)){
   assert.equal((await fetch(base+'/app/'+name,{redirect:'manual'})).status,200,name);
  }else{
   // Signed-out staff navigation is redirected before any bundle is downloaded.
   const signedOut=await fetch(base+'/app/'+name,{redirect:'manual'});
   assert.equal(signedOut.status,302,name);
   assert.equal(signedOut.headers.get('location'),'/app/login?returnTo='+encodeURIComponent('/app/'+name),name);
  }
 }
 // The `__Host-` production cookie is accepted as well.
 assert.equal((await fetch(base+'/app/dashboard',{redirect:'manual',headers:{cookie:'__Host-pharmacy_session=prod'}})).status,200);
 const deepLink=await fetch(base+'/app/pos?tab=shift&x=1',{redirect:'manual'});
 assert.equal(deepLink.status,302);
 assert.equal(deepLink.headers.get('location'),'/app/login?returnTo='+encodeURIComponent('/app/pos?tab=shift&x=1'));
 assert.equal(await (await fetch(base+'/app/inventory',session)).text(),'pilot');
 assert.equal(await (await fetch(base+'/app/catalog',session)).text(),'pilot');
 const page=await fetch(base+'/app/dashboard?direct=1',session);
 assert.equal(await page.text(),'pilot');
 assert.equal(page.headers.get('cache-control'),'no-cache, no-store, must-revalidate');
 assert.match(page.headers.get('content-security-policy'),/script-src 'self';/);
 assert.equal((await fetch(base+'/app/unknown/administrative/path',session)).status,404);
 const unknownRoute=await fetch(base+'/app/not-a-real-screen',session);
 assert.equal(unknownRoute.status,200);
 assert.equal(unknownRoute.headers.get('content-type'),'text/html; charset=utf-8');
 assert.equal(unknownRoute.headers.get('cache-control'),'no-cache, no-store, must-revalidate');
 assert.equal(await unknownRoute.text(),'pilot');
 assert.equal((await fetch(base+'/app/not-a-real-screen.html')).status,404);
 const rootRedirect=await fetch(base+'/',{redirect:'manual'});
 assert.equal(rootRedirect.status,302);assert.equal(rootRedirect.headers.get('location'),'/app/store');
 const legacyRoutes={
  '/admin.html':'/app/dashboard','/audit-logs.html':'/app/audit','/branches-admin.html':'/app/branches',
  '/catalog-browser.html':'/app/catalog','/categories-admin.html':'/app/categories','/courier.html':'/app/courier',
  '/customer-account-admin.html':'/app/customers','/customer-prescriptions.html':'/app/care',
  '/customer-support.html':'/app/help','/enroll.html':'/app/enroll','/entities-admin.html':'/app/entities',
  '/entity-portal.html':'/app/entity','/index.html':'/app/store','/inventory.html':'/app/inventory',
  '/login.html':'/app/login','/operations.html':'/app/orders','/pos.html':'/app/pos',
  '/prescriptions.html':'/app/review','/publishing-admin.html':'/app/publishing',
  '/purchasing.html':'/app/purchasing','/receiving.html':'/app/receiving',
  '/register.html':'/app/register','/reports.html':'/app/reports','/settings-admin.html':'/app/settings',
  '/staff-admin.html':'/app/staff','/staff-support.html':'/app/support','/storefront.html':'/app/store',
  '/treatment-request.html':'/app/care'
 };
 for(const [legacy,target] of Object.entries(legacyRoutes)){
  const response=await fetch(base+legacy+'?returnTo=orders',{redirect:'manual'});
  assert.equal(response.status,302,legacy);
  assert.equal(response.headers.get('location'),target+'?returnTo=orders',legacy);
 }
 assert.equal(await (await fetch(base+'/')).text(),'pilot');
 for(const path of ['/app/index.html','/app/private.js','/app/index-link.js','/app/index-123.js.map','/app/sub/index-123.js','/app/index-missing.js','/app/index-missing.css','/app/index-missing.woff2']){
  const missing=await fetch(base+path);
  assert.equal(missing.status,404,path);
  assert.equal((missing.headers.get('content-type') || '').includes('text/html'), false, path);
 }
 for(const ext of ['js','css','woff2']) {
  const bundle=await fetch(base+'/app/index-123.'+ext);
  assert.equal(bundle.status,200);
  assert.equal(bundle.headers.get('cache-control'),'public, max-age=31536000, immutable');
 }
 // Fonts, the icon sprite and the brand mark are revalidated weekly instead of
 // being re-fetched on every boot with `no-store`.
 writeFileSync(join(root,'icons.svg'),'<svg xmlns=\"http://www.w3.org/2000/svg\"/>');
 writeFileSync(join(root,'Cairo-Variable.woff2'),'font-bytes');
 for(const path of ['/icons.svg','/Cairo-Variable.woff2']){
  const asset=await fetch(base+path);
  assert.equal(asset.status,200,path);
  assert.equal(asset.headers.get('cache-control'),'public, max-age=604800, stale-while-revalidate=86400',path);
 }
 // Text assets are compressed for clients that negotiate it, once per file.
 const longCss='body{color:#000}\n'.repeat(400);
 writeFileSync(join(dashboardDir,'index-long.css'),longCss);
 const brotli=await fetch(base+'/app/index-long.css',{headers:{'accept-encoding':'br'}});
 assert.equal(brotli.status,200);
 assert.equal(brotli.headers.get('content-encoding'),'br');
 assert.equal(brotli.headers.get('vary'),'Accept-Encoding');
 assert.match(brotli.headers.get('cache-control'),/immutable/);
 assert.equal(await brotli.text(),longCss);
 const gzip=await fetch(base+'/app/index-long.css',{headers:{'accept-encoding':'gzip'}});
 assert.equal(gzip.headers.get('content-encoding'),'gzip');
 assert.equal(await gzip.text(),longCss);
 const identity=await fetch(base+'/app/index-long.css',{headers:{'accept-encoding':'identity'}});
 assert.equal(identity.headers.get('content-encoding'),null);
 assert.equal(await identity.text(),longCss);
 // API responses are never cached.
 const api=await fetch(base+'/api/v1/auth/session');
 assert.equal(api.headers.get('cache-control'),'no-store');
});

const pilotBuild = new URL('../../web/dist/', import.meta.url);
test('built dashboard uses only accessible same-origin bundles', {
 skip: !existsSync(new URL('index.html', pilotBuild)) && !process.env.REQUIRE_DASHBOARD_BUILD
}, async t => {
 const web=createPlatformWebServer({publicDir:fileURLToPath(new URL('../public/',import.meta.url)),dashboardDir:fileURLToPath(pilotBuild)});
 const base=await listen(web);
 t.after(()=>close(web));
 const html=await (await fetch(base+'/app/dashboard')).text();
 const assets=[...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match=>match[1]).filter(path=>path!=='/admin.html');
 assert.ok(assets.some(path=>path.endsWith('.js')));
 assert.ok(assets.some(path=>path.endsWith('.css')));
 // The Cairo woff2 subset is preloaded from the document and is not fingerprinted.
 assert.match(html,/rel="preload" href="\/Cairo-Variable\.woff2" as="font" type="font\/woff2" crossorigin/);
 assert.equal((await fetch(base+'/Cairo-Variable.woff2')).status,200);
 // Include lazy route chunks that the HTML does not preload.
 for(const file of readdirSync(pilotBuild).filter(name=>/\.(css|js)$/.test(name))) assets.push('/app/'+file);
 for(const path of assets.filter((asset)=>!asset.endsWith('.woff2'))){
  assert.match(path,/^\/app\/index-[\w-]+\.(css|js)$/);
  assert.equal((await fetch(base+path)).status,200);
 }
});
