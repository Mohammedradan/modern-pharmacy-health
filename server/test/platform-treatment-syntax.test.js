import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const files=[
 '../platform-server.mjs',
 '../src/platform/services/dispatcher.js',
 '../src/platform/treatment-requests/service.js',
 '../src/platform/treatment-requests/http-treatment-requests.js',
 '../public/platform-session.js',
 '../public/treatment-request.js',
 '../public/treatment-review.js',
 '../public/treatment-stages.js'
];

test('treatment request backend and browser modules pass node --check',()=>{
 for(const relative of files){
  const path=fileURLToPath(new URL(relative,import.meta.url));
  const result=spawnSync(process.execPath,['--check',path],{encoding:'utf8'});
  assert.equal(result.status,0,relative+'\n'+result.stderr);
 }
});
