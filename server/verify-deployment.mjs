// Deployment preflight (M10.2): statically verifies the production posture
// documented in server/README.md and RELEASE-ACCEPTANCE.md §3 before the
// platform runtime starts. It cannot verify firewall rules, TLS certificates,
// log redaction or process supervision — those stay host checks.
//
//   node verify-deployment.mjs            # production mode (default)
//   node verify-deployment.mjs --lan-dev  # approved LAN development mode
//
// Exits non-zero when any required check fails; warnings never fail the run.
import { existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const publicDir = join(serverDir, 'public');
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function isPrivateIpv4(hostname) {
  return /^10\./.test(hostname)
    || /^192\.168\./.test(hostname)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname);
}

function isLinkLocalIpv4(hostname) {
  return /^169\.254\./.test(hostname);
}

function validateOrigin(origin, mode) {
  if (origin.includes('*')) return 'wildcards are not allowed';
  let url;
  try {
    url = new URL(origin);
  } catch {
    return 'not a valid origin';
  }
  if (url.origin !== origin) return 'must be scheme://host[:port] without path, query, fragment or trailing slash';
  if (url.username || url.password) return 'credentials are not allowed';
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'only https:// and http:// origins are allowed';
  const host = url.hostname;
  if (LOOPBACK_HOSTS.has(host) || host.startsWith('127.')) return 'loopback origins are not allowed';
  if (isLinkLocalIpv4(host)) return 'link-local origins are not allowed';
  if (mode === 'production') {
    if (url.protocol !== 'https:') return 'production origins must use https://';
  } else if (url.protocol === 'http:' && !isPrivateIpv4(host)) {
    return 'LAN development http:// origins must be private IPv4 (RFC1918)';
  }
  return null;
}

export function runPreflight(env = process.env, { mode = 'production' } = {}) {
  if (mode !== 'production' && mode !== 'lan-dev') {
    throw new TypeError(`Unknown preflight mode: ${mode}`);
  }
  const checks = [];
  const record = (id, level, ok, detail) => checks.push({ id, level, ok, detail });

  if (mode === 'production') {
    record('node-env', 'fail',
      env.NODE_ENV === 'production',
      env.NODE_ENV === 'production'
        ? 'NODE_ENV=production'
        : `NODE_ENV must be "production" (got ${JSON.stringify(env.NODE_ENV ?? null)}); platform-server gates production rules on it`);
  }

  const origins = String(env.PHARMACY_ALLOWED_ORIGINS || '')
    .split(',').map(value => value.trim()).filter(Boolean);
  record('origins-present', 'fail', origins.length > 0,
    origins.length > 0
      ? `${origins.length} origin(s) configured`
      : 'set PHARMACY_ALLOWED_ORIGINS to an explicit comma-separated origin allowlist');
  if (origins.length > 0) {
    const bad = origins.map(origin => ({ origin, error: validateOrigin(origin, mode) })).filter(entry => entry.error);
    record('origins-valid', 'fail', bad.length === 0,
      bad.length === 0
        ? `all origins valid for ${mode}`
        : bad.map(entry => `${entry.origin}: ${entry.error}`).join('; '));
  }

  const throttleSecret = String(env.PHARMACY_AUTH_THROTTLE_SECRET || '');
  record('throttle-secret', 'fail', throttleSecret.length >= 32,
    throttleSecret.length >= 32
      ? `secret length ${throttleSecret.length} >= 32`
      : 'PHARMACY_AUTH_THROTTLE_SECRET must be a random secret of at least 32 characters');

  const webhookSecretKey = String(env.PHARMACY_WEBHOOK_SECRET_KEY || '');
  record('webhook-secret', 'fail', webhookSecretKey.length >= 32,
    webhookSecretKey.length >= 32
      ? `webhook secret length ${webhookSecretKey.length} >= 32`
      : 'PHARMACY_WEBHOOK_SECRET_KEY must be a random secret of at least 32 characters');

  if (mode === 'production') {
    record('secure-cookies', 'fail', env.PHARMACY_SECURE_COOKIES === 'true',
      env.PHARMACY_SECURE_COOKIES === 'true'
        ? 'PHARMACY_SECURE_COOKIES=true'
        : 'PHARMACY_SECURE_COOKIES must be explicitly "true" in production');
    record('private-files-dir-set', 'fail',
      String(env.PHARMACY_PRIVATE_FILES_DIR || '').trim().length > 0,
      String(env.PHARMACY_PRIVATE_FILES_DIR || '').trim().length > 0
        ? 'PHARMACY_PRIVATE_FILES_DIR set'
        : 'set PHARMACY_PRIVATE_FILES_DIR explicitly; the default under server/ is a development convenience');
  }

  const privateFilesDir = resolve(
    String(env.PHARMACY_PRIVATE_FILES_DIR || '').trim() || join(serverDir, 'data', 'private'));
  const insidePublic = privateFilesDir === publicDir || privateFilesDir.startsWith(publicDir + sep);
  record('private-files-dir-layout', 'fail', !insidePublic,
    !insidePublic
      ? `${privateFilesDir} is outside the web root`
      : `${privateFilesDir} is inside server/public and must be moved outside the web root`);
  const privateFilesExists = existsSync(privateFilesDir) && statSync(privateFilesDir).isDirectory();
  record('private-files-dir-exists', 'fail', privateFilesExists,
    privateFilesExists
      ? 'directory exists'
      : `${privateFilesDir} does not exist; create it with least-privilege permissions before go-live`);

  const rawDbPath = String(env.PHARMACY_V1_DB || '').trim() || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
  const dbPath = resolve(rawDbPath);
  const networkShare = /^(\\\\|\/\/)/.test(rawDbPath);
  record('db-path-local', 'fail', !networkShare,
    !networkShare
      ? `${dbPath} is not a UNC/network path`
      : `${rawDbPath} looks like a network share; keep the live database on a supported local filesystem`);

  const platformHost = String(env.PHARMACY_PLATFORM_HOST || '127.0.0.1').trim();
  record('api-listener-loopback', 'fail', LOOPBACK_HOSTS.has(platformHost),
    LOOPBACK_HOSTS.has(platformHost)
      ? `API listener ${platformHost} stays on loopback`
      : `PHARMACY_PLATFORM_HOST=${platformHost} exposes the API listener; bind loopback and let the reverse proxy front it`);

  if (mode === 'production') {
    const trustedProxy = String(env.PHARMACY_TRUSTED_PROXY_ADDRESSES || '').trim();
    record('trusted-proxy', 'warn', trustedProxy.length > 0,
      trustedProxy.length > 0
        ? 'PHARMACY_TRUSTED_PROXY_ADDRESSES set'
        : 'set PHARMACY_TRUSTED_PROXY_ADDRESSES to the reverse-proxy addresses (RELEASE-ACCEPTANCE §3)');
  }

  record('backup-target', 'warn',
    String(env.PHARMACY_V1_BACKUP || '').trim().length > 0,
    String(env.PHARMACY_V1_BACKUP || '').trim().length > 0
      ? 'PHARMACY_V1_BACKUP set'
      : 'PHARMACY_V1_BACKUP defaults next to the database; keep a copy off the host (M10 layer 3)');

  const failures = checks.filter(check => check.level === 'fail' && !check.ok);
  const warnings = checks.filter(check => check.level === 'warn' && !check.ok);
  return { mode, checks, failures, warnings, ok: failures.length === 0 };
}

function formatReport(result) {
  const lines = [`Deployment preflight (${result.mode})`];
  for (const check of result.checks) {
    const status = check.ok ? 'PASS' : check.level === 'warn' ? 'WARN' : 'FAIL';
    lines.push(`${status}  ${check.id}  ${check.detail}`);
  }
  lines.push(`${result.failures.length} failure(s), ${result.warnings.length} warning(s)`);
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const mode = process.argv.includes('--lan-dev') ? 'lan-dev' : 'production';
  const result = runPreflight(process.env, { mode });
  console.log(formatReport(result));
  process.exit(result.ok ? 0 : 1);
}
