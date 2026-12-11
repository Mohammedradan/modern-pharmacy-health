import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, access, rename, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const home=resolve(process.env.PHARMACY_AI_HOME || fileURLToPath(new URL('../ai-runtime/',import.meta.url)));
const runtimeUrl='https://github.com/ggml-org/llama.cpp/releases/download/b7581/llama-b7581-bin-win-cpu-x64.zip';
const modelUrl='https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/dd26da440ef0330c47919d1ecae0966d24022222/qwen2.5-1.5b-instruct-q4_k_m.gguf';
const runtimeHash='72a1ff3cb5c345ff5b473780e6405f2cfbcdab8e611eacf3cfc4cb411e5af246';
const modelHash='6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e';
const port=process.env.PHARMACY_AI_PORT||'8087';
const health='http://127.0.0.1:'+port+'/health';
const phone=process.argv[2]==='--phone';

async function healthy() {
  try { return (await fetch(health,{signal:AbortSignal.timeout(1000)})).ok; }
  catch { return false; }
}
async function hash(file) {
  const sha=createHash('sha256');
  for await (const bytes of createReadStream(file)) sha.update(bytes);
  return sha.digest('hex');
}
async function download(url,file,expected) {
  try { if (await hash(file)===expected) return; } catch (error) { if(error.code!=='ENOENT') throw error; }
  const temp=file+'.'+process.pid+'.part';
  console.log('Downloading '+basename(file)+' ...');
  try {
    const response=await fetch(url,{signal:AbortSignal.timeout(30*60*1000)});
    if (!response.ok || !response.body) throw Error('Download returned HTTP '+response.status);
    await pipeline(response.body,createWriteStream(temp,{flags:'wx'}));
    if (await hash(temp)!==expected) throw Error('Checksum failed for '+basename(file));
    await rename(temp,file);
  } finally { await rm(temp,{force:true}); }
}
async function localModel() {
  if (await healthy()) return null;
  if (process.platform!=='win32' || process.arch!=='x64') throw Error('Start a llama.cpp server manually on 127.0.0.1:'+port+' on this platform.');
  await mkdir(home,{recursive:true});
  const archive=join(home,'llama.zip'), runtime=join(home,'llama-b7581');
  const gguf=join(home,basename(modelUrl)), executable=join(runtime,'llama-server.exe');
  await Promise.all([download(runtimeUrl,archive,runtimeHash),download(modelUrl,gguf,modelHash)]);
  try { await access(executable); }
  catch {
    await mkdir(runtime,{recursive:true});
    execFileSync('tar.exe',['-xf',archive,'-C',runtime],{stdio:'inherit',windowsHide:true});
  }
  let startError;
  const threads=String(Math.min(6,Math.max(2,availableParallelism()-1)));
  const child=spawn(executable,['-m',gguf,'--host','127.0.0.1','--port',port,
    '--alias',process.env.PHARMACY_AI_MODEL||'pharmacy-support','-c','6144','-np','1','-t',threads,'--log-disable'],
    {cwd:runtime,windowsHide:true,stdio:'inherit'});
  child.once('error',error=>{startError=error;});
  try {
    for(let attempt=0;attempt<90;attempt++){
      if (startError) throw startError;
      if (child.exitCode!==null) throw Error('The local AI runtime exited.');
      if (await healthy()) return child;
      await new Promise(done=>setTimeout(done,1000));
    }
    throw Error('The local AI did not finish loading.');
  } catch (error) { child.kill(); throw error; }
}

const child=await localModel();
if (child) {
  const stop=()=>{child.kill();process.exit();};
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  process.on('exit',()=>child.kill());
}
console.log('Local AI model ready.');
if (phone) {
  process.argv.splice(2,1);
  await import('./start-phone.mjs');
} else {
  await import('./server.mjs');
}
