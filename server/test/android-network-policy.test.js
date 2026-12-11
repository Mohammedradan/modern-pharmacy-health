import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const standard=readFileSync(new URL('../../android/AndroidManifest.xml',import.meta.url),'utf8');
const lan=readFileSync(new URL('../../android/AndroidManifest.lan.xml',import.meta.url),'utf8');
const build=readFileSync(new URL('../../android/build.ps1',import.meta.url),'utf8');
const activity=readFileSync(new URL('../../android/src/com/modernpharmacy/app/MainActivity.java',import.meta.url),'utf8');
const guide=readFileSync(new URL('../../android/README.md',import.meta.url),'utf8');
const workflow=readFileSync(new URL('../../.github/workflows/android-build.yml',import.meta.url),'utf8');

test('Android default build disables cleartext while LAN HTTP requires an explicit development switch',()=>{
 assert.match(standard,/usesCleartextTraffic="false"/);
 assert.match(lan,/usesCleartextTraffic="true"/);
 assert.match(build,/\[switch\]\$AllowLanHttp/);
 assert.match(build,/if \(\$AllowLanHttp\)/);
 assert.match(build,/AndroidManifest\.lan\.xml/);
 assert.match(guide,/build\.ps1 -AllowLanHttp/);
});

test('Android WebView remains origin restricted and disables file access and mixed content',()=>{
 assert.match(activity,/privateIpv4\(host\)/);
 assert.match(activity,/setAllowFileAccess\(false\)/);
 assert.match(activity,/MIXED_CONTENT_NEVER_ALLOW/);
 assert.match(activity,/shouldInterceptRequest/);
 assert.match(activity,/sameOrigin\(resource\)/);
 assert.match(activity,/isHealthSource\(link\)/);
});


test('Android CI builds both secure and opt-in LAN APKs on Windows',()=>{
 assert.match(workflow,/runs-on: windows-latest/);
 assert.match(workflow,/build\.ps1/);
 assert.match(workflow,/-AllowLanHttp/);
 assert.match(workflow,/modern-pharmacy-android-secure/);
 assert.match(workflow,/modern-pharmacy-android-lan-development/);
});
