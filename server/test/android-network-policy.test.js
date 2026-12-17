import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inAndroidApp} from '../public/platform-session.js';

const standard=readFileSync(new URL('../../android/AndroidManifest.xml',import.meta.url),'utf8');
const lan=readFileSync(new URL('../../android/AndroidManifest.lan.xml',import.meta.url),'utf8');
const build=readFileSync(new URL('../../android/build.ps1',import.meta.url),'utf8');
const activity=readFileSync(new URL('../../android/src/com/modernpharmacy/app/MainActivity.java',import.meta.url),'utf8');
const fileProvider=readFileSync(new URL('../../android/src/com/modernpharmacy/app/PrescriptionFileProvider.java',import.meta.url),'utf8');
const fileProvider=readFileSync(new URL('../../android/src/com/modernpharmacy/app/PrescriptionFileProvider.java',import.meta.url),'utf8');
const policy=readFileSync(new URL('../../android/src/com/modernpharmacy/app/NetworkPolicy.java',import.meta.url),'utf8');
const policyTests=readFileSync(new URL('../../android/test/com/modernpharmacy/app/NetworkPolicyTest.java',import.meta.url),'utf8');
const guide=readFileSync(new URL('../../android/README.md',import.meta.url),'utf8');
const workflow=readFileSync(new URL('../../.github/workflows/android-build.yml',import.meta.url),'utf8');

test('Android default build disables cleartext while LAN HTTP requires an explicit development switch',()=>{
 assert.match(standard,/usesCleartextTraffic="false"/);
 assert.match(lan,/usesCleartextTraffic="true"/);
 assert.match(build,/\[switch\]\$AllowLanHttp/);
 assert.match(build,/if \(\$AllowLanHttp\)/);
 assert.match(build,/AndroidManifest\.lan\.xml/);
 assert.match(build,/NetworkPolicyTest\.java/);
 assert.match(build,/PrescriptionFileProvider\.java/);
 assert.match(build,/NetworkPolicyTest/);
 assert.match(guide,/build\.ps1 -AllowLanHttp/);
});

test('Android WebView remains origin restricted and disables file access and mixed content',()=>{
 assert.match(activity,/NetworkPolicy\.normalizeAddress\(raw\)/);
 assert.match(policy,/privateIpv4\(host\)/);
 assert.match(policy,/RFC/);
 assert.match(policyTests,/public HTTP/);
 assert.match(activity,/setAllowFileAccess\(false\)/);
 assert.match(activity,/MIXED_CONTENT_NEVER_ALLOW/);
 assert.match(activity,/shouldInterceptRequest/);
 assert.match(activity,/sameOrigin\(resource\)/);
 assert.match(activity,/isApprovedExternalLink\(link\)/);
 assert.match(activity,/setDomStorageEnabled\(true\)/);
 assert.match(activity,/\"wa\.me\"/);
 assert.match(activity,/\"api\.whatsapp\.com\"/);
});


test('WebView camera capture and gallery picker use a narrow private content provider', () => {
 assert.match(activity,/params\\.isCaptureEnabled\\(\\)/);
 assert.match(activity,/MediaStore\\.ACTION_IMAGE_CAPTURE/);
 assert.match(activity,/MediaStore\\.EXTRA_OUTPUT/);
 assert.match(activity,/Intent\\.ACTION_OPEN_DOCUMENT/);
 assert.match(activity,/ClipData\\.newUri/);
 assert.match(activity,/cancelPendingPicker\\(\\)/);
 assert.match(activity,/completePicker\\(null\\)/);
 assert.match(activity,/clearCameraCache\\(this\\)/);
 assert.doesNotMatch(activity,/takePersistableUriPermission/);
 assert.match(activity,/pendingCameraUri/);
 assert.match(standard,/android:name="\\.PrescriptionFileProvider"[^>]*android:exported="false"[^>]*android:grantUriPermissions="true"/s);
 assert.match(lan,/android:name="\\.PrescriptionFileProvider"[^>]*android:exported="false"[^>]*android:grantUriPermissions="true"/s);
 assert.match(fileProvider,/getCacheDir\\(\\)/);
 assert.match(fileProvider,/getCanonicalPath\\(\\)/);
 assert.match(fileProvider,/clearCameraCache\\(Context context\\)/);
 assert.match(fileProvider,/cleanupExpired\\(directory\\)/);
 assert.match(fileProvider,/24L \\* 60L \\* 60L \* 1000L/);
 assert.match(fileProvider,/segments\\.size\\(\\) != 2/);
 assert.match(fileProvider,/throw new UnsupportedOperationException/);
 assert.doesNotMatch(fileProvider,/Environment\\.getExternalStorageDirectory|\\/sdcard/);
});

test('WebView shares the right-aligned drawer header without changing regular Android Chrome',()=>{
 const styles=readFileSync(new URL('../public/platform-shell.css',import.meta.url),'utf8');
 assert.match(activity,/setUserAgentString\(webSettings\.getUserAgentString\(\) \+ " ModernPharmacyApp"\)/);
 assert.equal(inAndroidApp('Mozilla/5.0 Chrome/120 Mobile Safari/537.36 ModernPharmacyApp'),true);
 assert.equal(inAndroidApp('Mozilla/5.0 (Linux; Android 10; Device Build/A; wv) Chrome/120'),true);
 assert.equal(inAndroidApp('Mozilla/5.0 (Linux; Android 14; Device) Chrome/120 Mobile Safari/537.36'),false);
 assert.match(styles,/\.mobile-bar \{\s*justify-content: flex-start;/);
 assert.match(styles,/right: 0;/);
 assert.doesNotMatch(styles,/\.in-app \.mobile-bar \{ display: contents;/);
 assert.doesNotMatch(styles,/\.in-app \.open-nav \{\s*position: fixed;/);
});

test('Android CI builds both secure and opt-in LAN APKs on Windows',()=>{
 assert.match(workflow,/runs-on: windows-latest/);
 assert.match(workflow,/build\.ps1/);
 assert.match(workflow,/-AllowLanHttp/);
 assert.match(workflow,/modern-pharmacy-android-secure/);
 assert.match(workflow,/modern-pharmacy-android-lan-development/);
});
