import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createSession } from '../src/platform/auth/authentication.js';
import { authorizePlatformRequest, PlatformPolicyError } from '../src/platform/runtime/request-policy.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-request-policy-'));
  const dbPath = join(dir, 'policy.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  return { db, ...boot };
}

const allowedOrigins = ['https://pharmacy.example.test'];

test('shared policy derives identity from session and resolves the default branch', t => {
  const { db, userId, branchId } = setup(t);
  const session = createSession(db, { userId, now: '2026-06-01T00:00:00.000Z' });
  const result = authorizePlatformRequest(db, {
    method: 'GET',
    headers: { cookie: `__Host-pharmacy_session=${session.token}` },
    allowedOrigins,
    permissionCode: 'sales.sale.post',
    now: '2026-06-01T00:01:00.000Z'
  });
  assert.equal(result.identity.userId, userId);
  assert.equal(result.branch.id, branchId);
});

test('shared policy rejects missing session, foreign branch, and missing CSRF', t => {
  const { db, userId } = setup(t);
  assert.throws(() => authorizePlatformRequest(db, {
    method: 'GET', headers: {}, allowedOrigins,
    permissionCode: 'sales.sale.post'
  }), error => error instanceof PlatformPolicyError && error.status === 401);

  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES('isolated','ISOLATED','Isolated',0,1,?,?)`)
    .run('2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
  const session = createSession(db, { userId, now: '2026-06-01T00:00:00.000Z' });
  assert.throws(() => authorizePlatformRequest(db, {
    method: 'GET',
    headers: { cookie: `__Host-pharmacy_session=${session.token}` },
    allowedOrigins, permissionCode: 'sales.sale.post',
    requestedBranchId: 'isolated', now: '2026-06-01T00:01:00.000Z'
  }), error => error instanceof PlatformPolicyError && error.code === 'BRANCH_FORBIDDEN');

  assert.throws(() => authorizePlatformRequest(db, {
    method: 'POST',
    headers: {
      origin: allowedOrigins[0],
      cookie: `__Host-pharmacy_session=${session.token}`
    },
    allowedOrigins, permissionCode: 'sales.sale.post',
    now: '2026-06-01T00:01:00.000Z'
  }), error => error instanceof PlatformPolicyError && error.code === 'CSRF_REJECTED');
});

test('shared policy enforces record-level access and masks inaccessible records', t => {
  const { db, userId } = setup(t);
  const session = createSession(db, { userId, now: '2026-06-01T00:00:00.000Z' });
  const headers = {
    origin: allowedOrigins[0],
    cookie: `__Host-pharmacy_session=${session.token}`,
    'x-csrf-token': session.csrfToken
  };
  assert.throws(() => authorizePlatformRequest(db, {
    method: 'POST', headers, allowedOrigins,
    permissionCode: 'sales.sale.post',
    requireResourceCheck: true,
    resourceCheck: () => false,
    now: '2026-06-01T00:01:00.000Z'
  }), error => error instanceof PlatformPolicyError &&
    error.status === 404 && error.code === 'RESOURCE_NOT_FOUND');

  const allowed = authorizePlatformRequest(db, {
    method: 'POST', headers, allowedOrigins,
    permissionCode: 'sales.sale.post',
    requireResourceCheck: true,
    resourceCheck: ({ userId: actor }) => actor === userId,
    now: '2026-06-01T00:02:00.000Z'
  });
  assert.equal(allowed.identity.userId, userId);
});


test('shared policy fails closed when record-level checks are required but absent or not strictly true', t => {
  const { db, userId } = setup(t);
  const session = createSession(db, { userId, now: '2026-06-01T00:00:00.000Z' });
  const headers = { cookie: `__Host-pharmacy_session=${session.token}` };
  assert.throws(() => authorizePlatformRequest(db, {
    method: 'GET', headers, allowedOrigins,
    permissionCode: 'sales.sale.post', requireResourceCheck: true,
    now: '2026-06-01T00:01:00.000Z'
  }), /resource-level authorization callback is required/);

  assert.throws(() => authorizePlatformRequest(db, {
    method: 'GET', headers, allowedOrigins,
    permissionCode: 'sales.sale.post', requireResourceCheck: true,
    resourceCheck: () => 1,
    now: '2026-06-01T00:01:00.000Z'
  }), error => error instanceof PlatformPolicyError &&
    error.status === 404 && error.code === 'RESOURCE_NOT_FOUND');
});
