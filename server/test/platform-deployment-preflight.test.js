// M10.2: the deployment preflight must accept the documented production
// posture, reject each documented misconfiguration on its own, and keep LAN
// development mode aligned with the Android origin policy (private IPv4 only,
// no loopback/link-local/wildcard origins).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPreflight } from '../verify-deployment.mjs';

const privateFiles = mkdtempSync(join(tmpdir(), 'pharmacy-preflight-'));
after(() => rmSync(privateFiles, { recursive: true, force: true }));

const productionEnv = (overrides = {}) => ({
  NODE_ENV: 'production',
  PHARMACY_ALLOWED_ORIGINS: 'https://pharmacy.example.com',
  PHARMACY_AUTH_THROTTLE_SECRET: 's'.repeat(48),
  PHARMACY_WEBHOOK_SECRET_KEY: 'w'.repeat(48),
  PHARMACY_SECURE_COOKIES: 'true',
  PHARMACY_PRIVATE_FILES_DIR: privateFiles,
  PHARMACY_V1_BACKUP: '/var/backups/modern-pharmacy/primary.sqlite',
  PHARMACY_TRUSTED_PROXY_ADDRESSES: '127.0.0.1',
  ...overrides
});

const failureIds = result => result.failures.map(check => check.id);

test('production posture passes with the documented environment', () => {
  const result = runPreflight(productionEnv());
  assert.equal(result.ok, true, JSON.stringify(result.failures));
  assert.deepEqual(result.warnings, []);
  assert.equal(result.mode, 'production');
});

test('missing origin allowlist fails', () => {
  const result = runPreflight(productionEnv({ PHARMACY_ALLOWED_ORIGINS: ' , ' }));
  assert.equal(result.ok, false);
  assert.ok(failureIds(result).includes('origins-present'));
});

test('production rejects http, wildcard, loopback and path-bearing origins', () => {
  for (const origin of [
    'http://pharmacy.example.com',
    'https://*.example.com',
    'http://127.0.0.1:3210',
    'https://pharmacy.example.com/app',
    'https://user:pass@pharmacy.example.com'
  ]) {
    const result = runPreflight(productionEnv({ PHARMACY_ALLOWED_ORIGINS: origin }));
    assert.equal(result.ok, false, origin);
    assert.ok(failureIds(result).includes('origins-valid'), origin);
  }
});

test('short throttle secret fails', () => {
  const result = runPreflight(productionEnv({ PHARMACY_AUTH_THROTTLE_SECRET: 'too-short' }));
  assert.equal(result.ok, false);
  assert.ok(failureIds(result).includes('throttle-secret'));
});

test('production requires NODE_ENV and explicit secure cookies', () => {
  const missingEnv = runPreflight(productionEnv({ NODE_ENV: undefined }));
  assert.ok(failureIds(missingEnv).includes('node-env'));
  const insecure = runPreflight(productionEnv({ PHARMACY_SECURE_COOKIES: 'false' }));
  assert.ok(failureIds(insecure).includes('secure-cookies'));
});

test('private files must be explicitly configured, outside the web root and present', () => {
  const unset = runPreflight(productionEnv({ PHARMACY_PRIVATE_FILES_DIR: '' }));
  assert.ok(failureIds(unset).includes('private-files-dir-set'));
  const insidePublic = runPreflight(productionEnv({
    PHARMACY_PRIVATE_FILES_DIR: join(process.cwd(), 'public', 'uploads')
  }));
  assert.ok(failureIds(insidePublic).includes('private-files-dir-layout'));
  const missing = runPreflight(productionEnv({
    PHARMACY_PRIVATE_FILES_DIR: join(privateFiles, 'not-created-yet')
  }));
  assert.ok(failureIds(missing).includes('private-files-dir-exists'));
});

test('network-share database paths and non-loopback API listeners fail', () => {
  const networkDb = runPreflight(productionEnv({ PHARMACY_V1_DB: '//fileserver/share/pharmacy.sqlite' }));
  assert.ok(failureIds(networkDb).includes('db-path-local'));
  const exposed = runPreflight(productionEnv({ PHARMACY_PLATFORM_HOST: '0.0.0.0' }));
  assert.ok(failureIds(exposed).includes('api-listener-loopback'));
});

test('trusted-proxy and off-box backup gaps warn without failing the run', () => {
  const result = runPreflight(productionEnv({
    PHARMACY_TRUSTED_PROXY_ADDRESSES: '',
    PHARMACY_V1_BACKUP: ''
  }));
  assert.equal(result.ok, true, JSON.stringify(result.failures));
  assert.deepEqual(result.warnings.map(check => check.id), ['trusted-proxy', 'backup-target']);
});

test('LAN development mode allows private http origins but keeps the Android origin policy', () => {
  const ok = runPreflight({
    PHARMACY_ALLOWED_ORIGINS: 'http://192.168.1.10:3210',
    PHARMACY_AUTH_THROTTLE_SECRET: 's'.repeat(48),
  PHARMACY_WEBHOOK_SECRET_KEY: 'w'.repeat(48),
    PHARMACY_SECURE_COOKIES: 'false',
    PHARMACY_PRIVATE_FILES_DIR: privateFiles,
    PHARMACY_V1_BACKUP: '/tmp/lan-backup.sqlite'
  }, { mode: 'lan-dev' });
  assert.equal(ok.ok, true, JSON.stringify(ok.failures));

  for (const origin of ['http://pharmacy.example.com', 'http://localhost:3210', 'http://169.254.1.5:3210']) {
    const result = runPreflight({
      PHARMACY_ALLOWED_ORIGINS: origin,
      PHARMACY_AUTH_THROTTLE_SECRET: 's'.repeat(48),
  PHARMACY_WEBHOOK_SECRET_KEY: 'w'.repeat(48),
      PHARMACY_PRIVATE_FILES_DIR: privateFiles
    }, { mode: 'lan-dev' });
    assert.equal(result.ok, false, origin);
    assert.ok(failureIds(result).includes('origins-valid'), origin);
  }
});

test('unknown modes are rejected', () => {
  assert.throws(() => runPreflight({}, { mode: 'staging' }), TypeError);
});
