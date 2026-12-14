import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession, hashPassword } from '../src/platform/auth/authentication.js';
import { createAuthHttpHandlers } from '../src/platform/auth/http-auth.js';
import { createPrescriptionsHttpHandlers } from '../src/platform/prescriptions/http-prescriptions.js';
import { createPlatformHttpServer } from '../src/platform/runtime/http-server.js';
import { createCustomer } from '../src/platform/orders/service.js';
import { linkCustomerAccount } from '../src/platform/customers/accounts.js';

const origin = 'https://pharmacy.example.test';
const now = '2026-06-01T00:00:00.000Z';

// Sentinels: values that must never reach a log line (RELEASE-ACCEPTANCE §3).
const PASSWORD = 'redaction-password-sentinel-2026';
const THROTTLE_SECRET = 'redaction-throttle-secret-0123456789abcdef';
const ENROLLMENT_TOKEN = randomBytes(24).toString('base64url');
const RX_MARKER = 'RX-BYTES-SENTINEL-9000';

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([name, data]);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function pngWithMarker() {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4);
  header[8] = 8; header[9] = 6;
  const text = Buffer.concat([Buffer.from('Comment\0'), Buffer.from(RX_MARKER)]);
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('tEXt', text),
    chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-redaction-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'db.sqlite');
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test', now });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  t.after(() => db.close());
  const passwordHash = await hashPassword(PASSWORD);
  db.prepare(`INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at)
    VALUES(?,?,?,?)`).run(boot.userId, passwordHash, 'scrypt', now);
  db.prepare(`INSERT INTO credential_enrollments(id,user_id,token_hash,created_at,expires_at)
    VALUES(?,?,?,?,?)`).run(
      'redaction-enrollment', boot.userId,
      createHash('sha256').update(ENROLLMENT_TOKEN).digest('hex'),
      now, '2026-06-01T00:15:00.000Z'
    );
  const authHandler = createAuthHttpHandlers(db, {
    allowedOrigins: [origin],
    throttleSecret: THROTTLE_SECRET,
    clock: () => new Date(now),
    limits: { identifierMax: 4, sourceMax: 8, windowMs: 900_000, idleLifetimeMs: 300_000 }
  });

  const storageDir = join(dir, 'private');
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir, { recursive: true });
  const prescriptionsHandler = createPrescriptionsHttpHandlers(db, {
    allowedOrigins: [origin], clock: () => new Date(now), storageDir, publicDir
  });
  const customer = createCustomer(db, {
    actorUserId: boot.userId, branchId: boot.branchId, displayName: 'Customer A',
    phone: '777123456', idempotencyKey: 'rx-customer-0001', now
  });
  const customerId = 'redaction-customer-user';
  db.prepare('INSERT INTO users(id,display_name,phone,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(customerId, 'Customer A', customer.phoneNormalized, now, now);
  linkCustomerAccount(db, {
    actorUserId: boot.userId, branchId: boot.branchId, customerId: customer.id, userId: customerId,
    verificationNote: 'Verified customer identity in person.', now
  });
  const customerSession = createSession(db, { userId: customerId, now });
  const customerHeaders = {
    origin,
    cookie: '__Host-pharmacy_session=' + customerSession.token,
    'x-csrf-token': customerSession.csrfToken
  };
  return { dir, db, ...boot, authHandler, prescriptionsHandler, customerHeaders, customerSession };
}

function captureConsole(t) {
  const lines = [];
  const original = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const key of ['log', 'error', 'warn', 'info']) {
    console[key] = (...args) => { lines.push(args.map(String).join(' ')); };
  }
  t.after(() => Object.assign(console, original));
  return lines;
}

async function withServer(t, handler) {
  const logged = [];
  const server = createPlatformHttpServer({
    maxBodyBytes: 1 << 20,
    handler,
    logger: error => logged.push(String(error?.message ?? error))
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, logged };
}

test('production logger wiring forwards only the error message, never stacks or request data', () => {
  const serverSource = readFileSync(new URL('../platform-server.mjs', import.meta.url), 'utf8');
  assert.match(
    serverSource,
    /logger:\s*error\s*=>\s*console\.error\('Platform HTTP request failed:',\s*error\.message\)/,
    'platform-server must log only error.message'
  );
  assert.ok(!/error\.stack/.test(serverSource), 'platform-server must not log stacks');
  assert.ok(!/JSON\.stringify\(\s*error/.test(serverSource), 'platform-server must not serialize errors');
  assert.ok(!/console\.error\([^)]*\b(body|headers|cookie|password|token)\b/.test(serverSource),
    'platform-server must not console.error request data');

  for (const file of ['http-server.js', 'web-server.js', 'http-proxy.js']) {
    const source = readFileSync(new URL(`../src/platform/runtime/${file}`, import.meta.url), 'utf8');
    const calls = source.match(/logger\([^)]*\)/g) || [];
    assert.ok(calls.length > 0, `${file} must route failures through logger`);
    for (const call of calls) {
      assert.equal(call, 'logger(error)', `${file} must pass the bare error: ${call}`);
    }
  }
});

test('sensitive flows through the real HTTP server emit no secrets to any log sink', async t => {
  const f = await fixture(t);
  const consoleLines = captureConsole(t);
  const handler = async input => {
    if (input.path === '/api/v1/_synthetic-failure') throw new Error('synthetic downstream failure');
    if (input.path.startsWith('/api/v1/customer/prescriptions')) return f.prescriptionsHandler(input);
    return f.authHandler(input);
  };
  const { url, logged } = await withServer(t, handler);
  const headers = { 'content-type': 'application/json', origin };

  // 1) Failed login with the sentinel password.
  const failed = await fetch(url + '/api/v1/auth/login', {
    method: 'POST', headers,
    body: JSON.stringify({ identifier: 'owner@example.test', password: 'wrong-password-attempt' })
  });
  assert.equal(failed.status, 401);

  // 2) Enrollment consumes the sentinel token and starts a session.
  const enrolled = await fetch(url + '/api/v1/auth/enroll', {
    method: 'POST', headers,
    body: JSON.stringify({ userId: f.userId, enrollmentToken: ENROLLMENT_TOKEN, password: PASSWORD })
  });
  assert.equal(enrolled.status, 201);
  const sessionCookie = /__Host-pharmacy_session=([^;,]+)/.exec(String(enrolled.headers.get('set-cookie')))?.[1];
  const csrfCookie = /__Host-pharmacy_csrf=([^;,]+)/.exec(String(enrolled.headers.get('set-cookie')))?.[1];
  assert.ok(sessionCookie && csrfCookie);

  // 3) Successful login with the sentinel password.
  const login = await fetch(url + '/api/v1/auth/login', {
    method: 'POST', headers,
    body: JSON.stringify({ identifier: 'owner@example.test', password: PASSWORD })
  });
  assert.ok(login.status >= 200 && login.status < 300, `login status ${login.status}`);
  const loginCookie = /__Host-pharmacy_session=([^;,]+)/.exec(String(login.headers.get('set-cookie')))?.[1];
  assert.ok(loginCookie);

  // 4) Prescription upload carrying the sentinel bytes.
  const upload = await fetch(url + '/api/v1/customer/prescriptions', {
    method: 'POST',
    headers: { ...f.customerHeaders, 'content-type': 'image/png', 'idempotency-key': 'rx-redaction-001' },
    body: pngWithMarker()
  });
  assert.equal(upload.status, 201);

  // Normal sensitive flows must be completely silent: no logger calls at all.
  assert.equal(logged.length, 0, `unexpected log lines: ${JSON.stringify(logged)}`);

  // 5) A thrown error is the only thing that reaches the logger — and it must
  //    carry no request secrets (http-server forwards the bare error object).
  const forced = await fetch(url + '/api/v1/_synthetic-failure', {
    method: 'POST', headers, body: JSON.stringify({ password: PASSWORD, token: ENROLLMENT_TOKEN })
  });
  assert.equal(forced.status, 500);
  assert.deepEqual(logged, ['synthetic downstream failure']);

  const sinks = [...logged, ...consoleLines].join('\n');
  const sentinels = [
    PASSWORD, THROTTLE_SECRET, ENROLLMENT_TOKEN, sessionCookie, csrfCookie, loginCookie,
    RX_MARKER, Buffer.from(pngWithMarker()).toString('base64')
  ];
  for (const sentinel of sentinels) {
    assert.ok(!sinks.includes(sentinel), `secret leaked into logs: ${sentinel.slice(0, 16)}…`);
  }
});
