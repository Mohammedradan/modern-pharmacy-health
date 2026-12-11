import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import {
  hashPassword, verifyPassword, issueCredentialEnrollment, consumeCredentialEnrollment, authenticatePassword,
  createSession, authenticateSession, rotateSession, rotateCsrfToken, verifyCsrfToken, revokeSession,
  revokeUserSessions, issueCredentialReset, setUserActive, AuthenticationError
} from '../src/platform/authentication.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-auth-'));
  const dbPath = join(dir, 'auth.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  const boot = bootstrapPlatform({ dbPath, ownerName: 'Owner', ownerEmail: 'owner@example.test' });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  return { db, ...boot };
}
const digest = value => createHash('sha256').update(value).digest('hex');

test('password verifier uses scrypt and never stores the plaintext password', async () => {
  const password = 'correct horse battery staple 2026';
  const encoded = await hashPassword(password);
  assert.equal(await verifyPassword(password, encoded), true);
  assert.equal(await verifyPassword('incorrect password', encoded), false);
  assert.equal(encoded.includes(password), false);
  await assert.rejects(hashPassword('short'), /12 and 1024 characters/);
});

test('enrollment issuance requires trusted authorization and stores only a digest', t => {
  const { db, userId } = setup(t);
  assert.throws(() => issueCredentialEnrollment(db, {
    actorUserId: userId, userId, authorize: () => { throw new Error('FORBIDDEN'); }
  }), /FORBIDDEN/);
  const issued = issueCredentialEnrollment(db, {
    actorUserId: userId, userId, authorize: context => {
      assert.equal(context.permissionCode, 'platform.setup.manage');
    },
    now: '2026-06-01T00:00:00.000Z', requestId: 'enroll-issue'
  });
  assert.ok(issued.enrollmentToken.length >= 32);
  const stored = db.prepare('SELECT token_hash,expires_at FROM credential_enrollments').get();
  assert.notEqual(stored.token_hash, issued.enrollmentToken);
  assert.equal(stored.expires_at, issued.expiresAt);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='auth.enrollment.issue'").get().n, 1);
  const rotated = issueCredentialEnrollment(db, {
    actorUserId: userId, userId, authorize: () => true,
    now: '2026-06-01T00:01:00.000Z', requestId: 'enroll-rotate'
  });
  assert.notEqual(rotated.enrollmentToken, issued.enrollmentToken);
  assert.equal(db.prepare('SELECT consumed_at FROM credential_enrollments WHERE token_hash = ?')
    .get(createHash('sha256').update(issued.enrollmentToken).digest('hex')).consumed_at,
    '2026-06-01T00:01:00.000Z');
});

test('one-time enrollment token creates a credential and cannot be reused', async t => {
  const { db, userId } = setup(t);
  const token = randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO credential_enrollments(id,user_id,token_hash,created_at,expires_at)
    VALUES(?,?,?,?,?)`).run('enroll-1', userId, digest(token), '2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');
  await consumeCredentialEnrollment(db, { userId, enrollmentToken: token, password: 'a-long-secure-passphrase-2026', now: '2026-06-01T00:00:00.000Z' });
  assert.equal((await authenticatePassword(db, { identifier: 'owner@example.test', password: 'a-long-secure-passphrase-2026' })).userId, userId);
  await assert.rejects(
    consumeCredentialEnrollment(db, { userId, enrollmentToken: token, password: 'another-long-secure-passphrase', now: '2026-06-01T00:00:01.000Z' }),
    error => error instanceof AuthenticationError && error.code === 'ENROLLMENT_INVALID'
  );
});

test('invalid enrollment tokens are rejected before password hashing', async t => {
  const { db, userId } = setup(t);
  await assert.rejects(
    consumeCredentialEnrollment(db, {
      userId, enrollmentToken: randomBytes(32).toString('base64url'),
      password: 'short', now: '2026-06-01T00:00:00.000Z'
    }),
    error => error instanceof AuthenticationError && error.code === 'ENROLLMENT_INVALID'
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM credentials WHERE user_id=?').get(userId).n, 0);
});

test('login failures do not distinguish unknown users from incorrect passwords', async t => {
  const { db, userId } = setup(t);
  const encoded = await hashPassword('a-long-secure-passphrase-2026');
  db.prepare(`INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at)
    VALUES(?,?,?,?)`).run(userId, encoded, 'scrypt', '2026-01-01T00:00:00.000Z');
  await assert.rejects(authenticatePassword(db, { identifier: 'missing@example.test', password: 'wrong-password' }),
    e => e.code === 'INVALID_CREDENTIALS');
  await assert.rejects(authenticatePassword(db, { identifier: 'owner@example.test', password: 'wrong-password' }),
    e => e.code === 'INVALID_CREDENTIALS');
});

test('sessions store only token digests, enforce expiry, CSRF and revocation', t => {
  const { db, userId } = setup(t);
  const now = '2026-06-01T00:00:00.000Z';
  const session = createSession(db, { userId, now, absoluteLifetimeMs: 60_000, idleLifetimeMs: 30_000 });
  const stored = db.prepare('SELECT token_hash, csrf_token_hash FROM sessions WHERE id = ?').get(session.sessionId);
  assert.equal(stored.token_hash, digest(session.token));
  assert.notEqual(stored.token_hash, session.token);
  assert.equal(verifyCsrfToken(db, { sessionId: session.sessionId, csrfToken: session.csrfToken }), true);
  assert.equal(verifyCsrfToken(db, { sessionId: session.sessionId, csrfToken: 'invalid-csrf-token-value-000000000000' }), false);
  assert.equal(authenticateSession(db, { token: session.token, now: '2026-06-01T00:00:10.000Z', touch: false }).userId, userId);
  assert.throws(() => authenticateSession(db, { token: session.token, now: '2026-06-01T00:01:01.000Z' }),
    e => e instanceof AuthenticationError && e.code === 'SESSION_INVALID');
  assert.equal(revokeSession(db, { sessionId: session.sessionId, now }), true);
  assert.throws(() => authenticateSession(db, { token: session.token, now }), e => e.code === 'SESSION_INVALID');
});

test('session rotation atomically invalidates old session and CSRF tokens', t => {
  const { db, userId } = setup(t);
  const now = '2026-06-01T00:00:00.000Z';
  const original = createSession(db, { userId, now });
  const rotated = rotateSession(db, {
    token: original.token, now: '2026-06-01T00:01:00.000Z', idleLifetimeMs: 10 * 60 * 1000
  });
  assert.equal(rotated.userId, userId);
  assert.notEqual(rotated.token, original.token);
  assert.notEqual(rotated.csrfToken, original.csrfToken);
  assert.throws(() => authenticateSession(db, {
    token: original.token, now: '2026-06-01T00:01:01.000Z'
  }), error => error.code === 'SESSION_INVALID');
  assert.equal(authenticateSession(db, {
    token: rotated.token, now: '2026-06-01T00:01:01.000Z', touch: false
  }).userId, userId);
  assert.equal(verifyCsrfToken(db, {
    sessionId: rotated.sessionId, csrfToken: original.csrfToken
  }), false);
  assert.equal(verifyCsrfToken(db, {
    sessionId: rotated.sessionId, csrfToken: rotated.csrfToken
  }), true);
});

test('user-wide revocation invalidates all active sessions', t => {
  const { db, userId } = setup(t);
  const first = createSession(db, { userId });
  const second = createSession(db, { userId });
  assert.equal(revokeUserSessions(db, { userId }), 2);
  assert.throws(() => authenticateSession(db, { token: first.token }), e => e.code === 'SESSION_INVALID');
  assert.throws(() => authenticateSession(db, { token: second.token }), e => e.code === 'SESSION_INVALID');
});


test('trusted credential recovery resets the password once and revokes existing sessions', async t => {
  const { db, userId } = setup(t);
  const oldPassword = 'initial-secure-passphrase-2026';
  const newPassword = 'recovered-secure-passphrase-2026';
  const encoded = await hashPassword(oldPassword);
  db.prepare(`INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at)
    VALUES(?,?,?,?)`).run(userId, encoded, 'scrypt', '2026-01-01T00:00:00.000Z');
  const session = createSession(db, { userId, now: '2026-06-01T00:00:00.000Z' });
  const reset = issueCredentialReset(db, {
    actorUserId: userId, userId,
    authorize: ({ permissionCode }) => assert.equal(permissionCode, 'users.account.manage'),
    now: '2026-06-01T00:01:00.000Z', requestId: 'credential-reset-1'
  });
  const stored = db.prepare('SELECT token_hash FROM credential_enrollments ORDER BY created_at DESC LIMIT 1').get();
  assert.equal(stored.token_hash, digest(reset.resetToken));
  const completed = await consumeCredentialEnrollment(db, {
    userId, enrollmentToken: reset.resetToken, password: newPassword,
    now: '2026-06-01T00:02:00.000Z'
  });
  assert.equal(completed.revokedSessions, 1);
  await assert.rejects(authenticatePassword(db, { identifier: 'owner@example.test', password: oldPassword }),
    error => error.code === 'INVALID_CREDENTIALS');
  assert.equal((await authenticatePassword(db, { identifier: 'owner@example.test', password: newPassword })).userId, userId);
  assert.throws(() => authenticateSession(db, {
    token: session.token, now: '2026-06-01T00:03:00.000Z'
  }), error => error.code === 'SESSION_INVALID');
  await assert.rejects(consumeCredentialEnrollment(db, {
    userId, enrollmentToken: reset.resetToken, password: 'another-secure-passphrase-2026',
    now: '2026-06-01T00:03:00.000Z'
  }), error => error.code === 'ENROLLMENT_INVALID');
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action IN ('auth.credential_reset.issue','auth.credential.changed')").get().n, 2);
});


test('global account deactivation cannot orphan a branch with no other active member', t => {
  const { db, userId } = setup(t);
  const now = '2026-06-01T00:00:00.000Z';
  const targetUserId = 'solo-branch-user';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run(targetUserId, 'Solo Branch User', now, now);
  db.prepare(`INSERT INTO branches(id,code,name,created_at,updated_at)
    VALUES(?,?,?,?,?)`).run('solo-branch','SOLO','Solo Branch',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run('solo-branch',targetUserId,now);

  assert.throws(() => setUserActive(db, {
    actorUserId: userId, userId: targetUserId, isActive: false, now
  }), error => error instanceof AuthenticationError && error.code === 'LAST_ACTIVE_BRANCH_MEMBER');
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id=?').get(targetUserId).is_active,1);

  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('second-branch-user','Second Branch User',now,now);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run('solo-branch','second-branch-user',now);
  const result = setUserActive(db, {
    actorUserId: userId, userId: targetUserId, isActive: false, now
  });
  assert.equal(result.changed,true);
  assert.equal(db.prepare('SELECT is_active FROM users WHERE id=?').get(targetUserId).is_active,0);
});


test('expired enrollment token is rejected at its expiry boundary', async t => {
  const { db, userId } = setup(t);
  const token = randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO credential_enrollments(id,user_id,token_hash,created_at,expires_at)
    VALUES(?,?,?,?,?)`).run(
      'expired-enroll', userId, digest(token),
      '2026-06-01T00:00:00.000Z', '2026-06-01T00:15:00.000Z'
    );
  await assert.rejects(consumeCredentialEnrollment(db, {
    userId, enrollmentToken: token, password: 'expired-token-secure-passphrase',
    now: '2026-06-01T00:15:00.000Z'
  }), error => error instanceof AuthenticationError && error.code === 'ENROLLMENT_INVALID');
  assert.equal(db.prepare('SELECT count(*) AS n FROM credentials WHERE user_id=?').get(userId).n, 0);
});


test('CSRF bootstrap rotates only the CSRF token for an active session', t => {
  const { db, userId } = setup(t);
  const now = '2026-06-01T00:00:00.000Z';
  const session = createSession(db, { userId, now });
  const nextCsrf = rotateCsrfToken(db, { sessionId: session.sessionId, now: '2026-06-01T00:01:00.000Z' });
  assert.notEqual(nextCsrf, session.csrfToken);
  assert.equal(verifyCsrfToken(db, { sessionId: session.sessionId, csrfToken: session.csrfToken }), false);
  assert.equal(verifyCsrfToken(db, { sessionId: session.sessionId, csrfToken: nextCsrf }), true);
  assert.equal(authenticateSession(db, { token: session.token, now: '2026-06-01T00:01:00.000Z', touch: false }).userId, userId);
  assert.throws(() => rotateCsrfToken(db, { sessionId: 'missing-session', now }),
    error => error instanceof AuthenticationError && error.code === 'SESSION_INVALID');
});
