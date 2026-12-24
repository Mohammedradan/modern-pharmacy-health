import {spawn} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {migrateDatabase} from './src/platform/data/migrations.js';
import {createPlatformWebServer} from './src/platform/runtime/web-server.js';

const serverDir=fileURLToPath(new URL('.',import.meta.url));
const args=process.argv.slice(2);
const phoneMode=args.includes('--phone');
const requested=args.find(value=>value!=='--phone'&&!value.startsWith('--'));
const privateIpv4=/^(10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.(?:\d{1,3}\.)\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.(?:\d{1,3}\.)\d{1,3})$/;
function chooseLanAddress(){
 const entries=Object.entries(networkInterfaces()).flatMap(([name,items])=>(items||[])
  .filter(item=>item.family==='IPv4'&&!item.internal&&privateIpv4.test(item.address))
  .map(item=>({name,host:item.address})));
 const selected=requested?entries.find(item=>item.host===requested):
  entries.find(item=>/wi.?fi|wlan|ethernet/i.test(item.name)&&!/virtual|vethernet/i.test(item.name))||entries[0];
 if(!selected)throw new Error('Connect this computer to a private Wi-Fi/Ethernet network. Available addresses: '+entries.map(x=>x.host).join(', '));
 return selected;
}
if(phoneMode&&process.env.NODE_ENV==='production')throw new Error('LAN HTTP mode is development-only and cannot run in production.');
const lan=phoneMode?chooseLanAddress():null;
const webHost=phoneMode?lan.host:(process.env.PHARMACY_WEB_HOST||'127.0.0.1');
const webPort=Number(process.env.PHARMACY_WEB_PORT||'3210');
const apiHost='127.0.0.1';
const apiPort=Number(process.env.PHARMACY_PLATFORM_PORT||'3211');
if(!Number.isInteger(webPort)||webPort<1||webPort>65535||!Number.isInteger(apiPort)||apiPort<1||apiPort>65535)
 throw new Error('Web/API ports must be between 1 and 65535.');
if(webPort===apiPort)throw new Error('Web and platform API ports must be different.');
process.env.PHARMACY_WEB_HOST=webHost;
process.env.PHARMACY_WEB_PORT=String(webPort);
process.env.PHARMACY_PLATFORM_HOST=apiHost;
process.env.PHARMACY_PLATFORM_PORT=String(apiPort);
if(!phoneMode&&!['127.0.0.1','localhost','::1'].includes(webHost))
 throw new Error('This launcher serves local development only; use a trusted HTTPS reverse proxy for remote hosting.');
if(phoneMode||webHost==='127.0.0.1'||webHost==='localhost'||webHost==='::1'){
 process.env.PHARMACY_SECURE_COOKIES='false';
}else if(process.env.PHARMACY_SECURE_COOKIES!=='true'){
 throw new Error('Non-loopback web hosting requires secure cookies and HTTPS termination.');
}
const origin='http://'+webHost+':'+webPort;
const origins=new Set(String(process.env.PHARMACY_ALLOWED_ORIGINS||'').split(',').map(value=>value.trim()).filter(Boolean));
origins.add(origin);
if(webHost==='127.0.0.1')origins.add('http://localhost:'+webPort);
process.env.PHARMACY_ALLOWED_ORIGINS=[...origins].join(',');
if(!process.env.PHARMACY_AUTH_THROTTLE_SECRET)process.env.PHARMACY_AUTH_THROTTLE_SECRET=randomBytes(32).toString('hex');
if(!process.env.PHARMACY_WEBHOOK_SECRET_KEY)process.env.PHARMACY_WEBHOOK_SECRET_KEY=randomBytes(32).toString('hex');
const dbPath=process.env.PHARMACY_V1_DB||join(serverDir,'data','modern-pharmacy-v1.sqlite');
const migration=migrateDatabase({dbPath});
console.log('Platform database migrations checked: '+migration.currentVersion);
console.log('Platform database: '+dbPath);

async function waitForPlatformApi(child){
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  if(child.exitCode!==null)throw new Error('Platform API process exited before becoming ready.');
  try{
   const response=await fetch('http://'+apiHost+':'+apiPort+'/api/v1/health',{signal:AbortSignal.timeout(1000)});
   if(response.ok){
    const health=await response.json();
    if(health.service==='modern-pharmacy-platform'&&health.version===1)return;
   }
  }catch{}
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 throw new Error('The expected platform API did not become ready on '+apiHost+':'+apiPort);
}
const api=spawn(process.execPath,[join(serverDir,'platform-server.mjs')],{
 cwd:serverDir,env:process.env,stdio:'inherit',windowsHide:true
});
let stopping=false,web;
api.once('error',error=>{console.error('Unable to start platform API:',error.message);process.exitCode=1;});
api.once('exit',code=>{
 if(!stopping){console.error('Platform API stopped unexpectedly.');if(web)web.close();process.exitCode=code||1;}
});
try{
 await waitForPlatformApi(api);
 web=createPlatformWebServer({publicDir:join(serverDir,'public'),dashboardDir:join(serverDir,'..','web','dist'),
  platformUpstreamUrl:'http://'+apiHost+':'+apiPort,
  logger:error=>console.error('Platform web request failed:',error.message)});
 await new Promise((resolve,reject)=>{
  web.once('error',reject);
  web.listen(webPort,webHost,()=>{web.removeListener('error',reject);resolve();});
 });
 console.log('Platform web client: '+origin);
 if(phoneMode)console.log('Android connection address: '+origin+' (interface '+lan.name+')');
 console.log('The legacy demo API is not exposed by this runtime. Use synthetic data only.');
}catch(error){
 stopping=true;api.kill();throw error;
}
function shutdown(){
 if(stopping)return;stopping=true;
 if(web)web.close(()=>api.kill());
 else api.kill();
}
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
