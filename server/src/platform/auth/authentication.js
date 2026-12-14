import {
  createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual
} from 'node:crypto';
import { promisify } from 'node:util';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';

const scrypt = promisify(scryptCallback);
const PASSWORD = Object.freeze({ N: 1 << 15, r: 8, p: 1, keyLength: 64, maxmem: 64 * 1024 * 1024 });
const TOKEN_BYTES = 32;
const DEFAULT_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
const DEFAULT_IDLE_MS = 30 * 60 * 1000;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
function isoAfter(now, milliseconds) {
  return new Date(Date.parse(now) + milliseconds).toISOString();
}
function constantTimeHexEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
function validatePassword(password, minimumLength = 12) {
  if (typeof password !== 'string' || password.length < minimumLength || password.length > 1024) {
    throw new TypeError(`Password must contain between ${minimumLength} and 1024 characters.`);
  }
}

async function derivePasswordHash(password, minimumLength) {
  validatePassword(password, minimumLength);
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, PASSWORD.keyLength, {
    N: PASSWORD.N, r: PASSWORD.r, p: PASSWORD.p, maxmem: PASSWORD.maxmem
  });
  return JSON.stringify({
    version: 1, algorithm: 'scrypt', N: PASSWORD.N, r: PASSWORD.r, p: PASSWORD.p,
    salt: salt.toString('base64url'), hash: Buffer.from(derived).toString('base64url')
  });
}

// Staff and owner credentials retain the 12-character minimum.
export async function hashPassword(password) {
  return derivePasswordHash(password, 12);
}

// Customer self-registration uses an 8-character minimum without weakening staff enrollment.
export async function hashCustomerPassword(password) {
  return derivePasswordHash(password, 8);
}

export async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || typeof encoded !== 'string') return false;
  let record;
  try { record = JSON.parse(encoded); } catch { return false; }
  if (record.version !== 1 || record.algorithm !== 'scrypt' ||
      record.N !== PASSWORD.N || record.r !== PASSWORD.r || record.p !== PASSWORD.p) return false;
  let salt, expected;
  try {
    salt = Buffer.from(record.salt, 'base64url');
    expected = Buffer.from(record.hash, 'base64url');
  } catch { return false; }
  if (salt.length !== 16 || expected.length !== PASSWORD.keyLength) return false;
  const actual = Buffer.from(await scrypt(password, salt, PASSWORD.keyLength, {
    N: PASSWORD.N, r: PASSWORD.r, p: PASSWORD.p, maxmem: PASSWORD.maxmem
  }));
  return timingSafeEqual(actual, expected);
}

// Keep the phone alias used for lookup and for throttling identical. Existing
// accounts with a literal local phone or email continue to work as before.
export function loginIdentifier(value) {
  const raw = value.trim().toLowerCase();
  const compact = raw.replace(/[() .-]/g, '');
  const local = /^(?:0|(?:\+|00)?967)?(\d{9})$/.exec(compact);
  return local ? '+967' + local[1] : raw;
}

export function resolveAccountIdentifier(db, identifier) {
  const raw = identifier.trim().toLowerCase();
  return db.prepare(`SELECT id FROM users
    WHERE lower(email)=? OR phone=? OR phone=?
    ORDER BY (phone=?) DESC LIMIT 1`).get(raw, raw, loginIdentifier(raw), raw)?.id;
}

/** Issue a short-lived one-time token only after explicit authorization. */
export function issueCredentialEnrollment(db, input) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const issued = issueEnrollmentWithinTransaction(db, input);
    db.exec('COMMIT');
    return issued;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function issueEnrollmentWithinTransaction(db, {
  actorUserId, userId, authorize, requestId = randomUUID(),
  now = new Date().toISOString(), lifetimeMs = 15 * 60 * 1000
}) {
  if (!actorUserId || !userId || typeof authorize !== 'function' ||
      !Number.isSafeInteger(lifetimeMs) || lifetimeMs < 60_000 || lifetimeMs > 30 * 60 * 1000) {
    throw new TypeError('Actor, target, authorization callback and a 1-30 minute lifetime are required.');
  }
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const id = randomUUID();
  const expiresAt = isoAfter(now, lifetimeMs);
  authorize({ actorUserId, userId, permissionCode: 'platform.setup.manage' });
  const target = db.prepare('SELECT id,is_active FROM users WHERE id = ?').get(userId);
  if (!target || target.is_active !== 1) throw new AuthenticationError('USER_NOT_ENROLLABLE');
  // Recheck inside the write transaction to prevent two concurrent enrollment tokens.
  if (db.prepare('SELECT 1 FROM credentials WHERE user_id = ?').get(userId)) {
    throw new AuthenticationError('CREDENTIAL_ALREADY_EXISTS');
  }
  db.prepare(`UPDATE credential_enrollments SET consumed_at = ?
    WHERE user_id = ? AND consumed_at IS NULL`).run(now, userId);
  db.prepare(`INSERT INTO credential_enrollments(id,user_id,token_hash,created_at,expires_at)
    VALUES(?,?,?,?,?)`).run(id, userId, sha256(token), now, expiresAt);
  appendAuditEvent(db, {
    actorUserId, action: 'auth.enrollment.issue', entityType: 'user',
    entityId: userId, after: { enrollmentId: id, expiresAt },
    requestId, occurredAt: now
  });
  return { enrollmentToken: token, expiresAt };
}

// Passwords are hashed before acquiring a write lock. The caller must check
// authority and target identity under the same lock as this write.
export function savePasswordWithinTransaction(db, {
  userId, passwordHash, now, actorUserId = userId, branchId = null,
  action = 'auth.credential.changed', requestId = randomUUID()
}) {
  db.prepare(`INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at,must_change_password)
    VALUES(?,?,'scrypt',?,0)
    ON CONFLICT(user_id) DO UPDATE SET password_hash=excluded.password_hash,
      hash_algorithm=excluded.hash_algorithm, changed_at=excluded.changed_at, must_change_password=0
  `).run(userId, passwordHash, now);
  db.prepare('UPDATE credential_enrollments SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
    .run(now, userId);
  const revokedSessions = revokeUserSessions(db, { userId, now });
  appendAuditEvent(db, {
    actorUserId, branchId, action, entityType: 'user', entityId: userId,
    after: { credentialUpdated: true, revokedSessions }, requestId, occurredAt: now
  });
  return { userId, credentialCreated: true, revokedSessions };
}

export async function changeOwnPassword(db, { userId, currentPassword, password, authorize, now }) {
  const previous = db.prepare('SELECT password_hash FROM credentials WHERE user_id=?').get(userId);
  if (!previous || !await verifyPassword(currentPassword, previous.password_hash)) {
    throw new AuthenticationError('CURRENT_PASSWORD_INVALID');
  }
  const passwordHash = await hashPassword(password);
  db.exec('BEGIN IMMEDIATE');
  try {
    authorize();
    if (!db.prepare('SELECT 1 FROM credentials WHERE user_id=? AND password_hash=?').get(userId, previous.password_hash)) {
      throw new AuthenticationError('SESSION_INVALID');
    }
    const result = savePasswordWithinTransaction(db, { userId, passwordHash, now });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function consumeCredentialEnrollment(db, { userId, enrollmentToken, password, now = new Date().toISOString() }) {
  if (!userId || typeof enrollmentToken !== 'string' || enrollmentToken.length < 32) {
    throw new TypeError('A user ID and valid enrollment token are required.');
  }
  // Reject invalid tokens before the deliberately expensive scrypt operation. Recheck
  // under the write lock below because another request may consume the token meanwhile.
  const tokenHash = sha256(enrollmentToken);
  const eligible = db.prepare(`
    SELECT 1 FROM credential_enrollments
    WHERE user_id = ? AND token_hash = ? AND consumed_at IS NULL AND expires_at > ?
  `).get(userId, tokenHash, now);
  if (!eligible) throw new AuthenticationError('ENROLLMENT_INVALID', 'Enrollment token is invalid or expired.');

  const passwordHash = await hashPassword(password);
  db.exec('BEGIN IMMEDIATE');
  try {
    const enrollment = db.prepare(`
      SELECT id FROM credential_enrollments
      WHERE user_id IN (SELECT id FROM users WHERE id=? AND is_active=1) AND token_hash = ? AND consumed_at IS NULL AND expires_at > ?
    `).get(userId, tokenHash, now);
    if (!enrollment) throw new AuthenticationError('ENROLLMENT_INVALID', 'Enrollment token is invalid or expired.');
    const result = savePasswordWithinTransaction(db, { userId, passwordHash, now });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class AuthenticationError extends Error {
  constructor(code, message = 'Authentication failed.') {
    super(message);
    this.name = 'AuthenticationError';
    this.code = code;
  }
}

export async function authenticatePassword(db, { identifier, password, now = new Date().toISOString() }) {
  if (typeof identifier !== 'string' || !identifier.trim() || typeof password !== 'string') {
    throw new AuthenticationError('INVALID_CREDENTIALS');
  }
  const id = resolveAccountIdentifier(db, identifier);
  const user = id && db.prepare(`SELECT u.id, u.is_active, c.password_hash
    FROM users u JOIN credentials c ON c.user_id = u.id WHERE u.id=?`).get(id);

  // Unknown users perform a dummy scrypt operation to reduce account-enumeration timing differences.
  if (!user) {
    const dummySalt = Buffer.alloc(16, 7);
    await scrypt(password, dummySalt, PASSWORD.keyLength, {
      N: PASSWORD.N, r: PASSWORD.r, p: PASSWORD.p, maxmem: PASSWORD.maxmem
    });
    throw new AuthenticationError('INVALID_CREDENTIALS');
  }
  const valid = await verifyPassword(password, user.password_hash);
  if (!valid || user.is_active !== 1 || !db.prepare(`SELECT 1 FROM credentials
      WHERE user_id=? AND password_hash=?`).get(user.id, user.password_hash)) throw new AuthenticationError('INVALID_CREDENTIALS');
  return { userId: user.id };
}

export function createSession(db, {
  userId, now = new Date().toISOString(),
  absoluteLifetimeMs = DEFAULT_ABSOLUTE_MS, idleLifetimeMs = DEFAULT_IDLE_MS
}) {
  if (!userId || absoluteLifetimeMs <= 0 || idleLifetimeMs <= 0) throw new TypeError('Valid session parameters are required.');
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const csrfToken = randomBytes(TOKEN_BYTES).toString('base64url');
  const id = randomUUID();
  const expiresAt = isoAfter(now, absoluteLifetimeMs);
  db.exec('BEGIN IMMEDIATE');
  try {
    const user = db.prepare('SELECT is_active FROM users WHERE id = ?').get(userId);
    if (!user || user.is_active !== 1) throw new AuthenticationError('INVALID_CREDENTIALS');
    db.prepare(`
      INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at,idle_expires_at,csrf_token_hash,last_seen_at)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(id, userId, sha256(token), now, expiresAt,
      isoAfter(now, idleLifetimeMs), sha256(csrfToken), now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { sessionId: id, token, csrfToken, expiresAt };
}

export function authenticateSession(db, {
  token, now = new Date().toISOString(), touch = true,
  idleLifetimeMs = DEFAULT_IDLE_MS
}) {
  if (typeof token !== 'string' || token.length < 32 ||
      !Number.isSafeInteger(idleLifetimeMs) || idleLifetimeMs <= 0) {
    throw new AuthenticationError('SESSION_INVALID');
  }
  const row = db.prepare(`
    SELECT s.id, s.user_id, s.expires_at, s.idle_expires_at, u.is_active
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.revoked_at IS NULL
  `).get(sha256(token));
  if (!row || row.is_active !== 1 || row.expires_at <= now || !row.idle_expires_at || row.idle_expires_at <= now) {
    throw new AuthenticationError('SESSION_INVALID');
  }
  if (touch) {
    db.prepare('UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(now, isoAfter(now, idleLifetimeMs), row.id);
  }
  return { sessionId: row.id, userId: row.user_id };
}

/**
 * Rotates both opaque session and CSRF tokens while preserving the absolute expiry.
 * The old token becomes invalid in the same write transaction.
 */
export function rotateSession(db, {
  token, now = new Date().toISOString(), idleLifetimeMs = DEFAULT_IDLE_MS
}) {
  if (typeof token !== 'string' || token.length < 32 ||
      !Number.isSafeInteger(idleLifetimeMs) || idleLifetimeMs <= 0) {
    throw new AuthenticationError('SESSION_INVALID');
  }
  const replacementToken = randomBytes(TOKEN_BYTES).toString('base64url');
  const csrfToken = randomBytes(TOKEN_BYTES).toString('base64url');
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`
      SELECT s.id,s.user_id,s.expires_at,s.idle_expires_at,u.is_active
      FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.revoked_at IS NULL
    `).get(sha256(token));
    if (!row || row.is_active !== 1 || row.expires_at <= now ||
        !row.idle_expires_at || row.idle_expires_at <= now) {
      throw new AuthenticationError('SESSION_INVALID');
    }
    db.prepare(`
      UPDATE sessions SET token_hash=?,csrf_token_hash=?,last_seen_at=?,idle_expires_at=?
      WHERE id=? AND revoked_at IS NULL
    `).run(sha256(replacementToken), sha256(csrfToken), now,
      isoAfter(now, idleLifetimeMs), row.id);
    db.exec('COMMIT');
    return {
      sessionId: row.id, userId: row.user_id, token: replacementToken,
      csrfToken, expiresAt: row.expires_at
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function verifyCsrfToken(db, { sessionId, csrfToken }) {
  if (!sessionId || typeof csrfToken !== 'string') return false;
  const row = db.prepare('SELECT csrf_token_hash FROM sessions WHERE id = ? AND revoked_at IS NULL').get(sessionId);
  return Boolean(row?.csrf_token_hash && constantTimeHexEqual(row.csrf_token_hash, sha256(csrfToken)));
}

export function revokeSession(db, { sessionId, now = new Date().toISOString() }) {
  return db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, sessionId).changes === 1;
}

export function revokeUserSessions(db, { userId, now = new Date().toISOString() }) {
  return db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, userId).changes;
}


/**
 * Account-wide activation is restricted to the global users.account.manage permission.
 * Deactivation revokes every active session atomically and protects the final active System Owner.
 */
export function setUserActive(db, {
  actorUserId, userId, isActive, requestId = randomUUID(), authorizeTarget,
  now = new Date().toISOString()
}) {
  if (!actorUserId || !userId || typeof isActive !== 'boolean' || !requestId) {
    throw new TypeError('Actor, user, boolean account status and request ID are required.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    assertPermission(db, {
      userId: actorUserId,
      permissionCode: 'users.account.manage'
    });
    authorizeTarget?.();
    const target = db.prepare('SELECT id,is_active FROM users WHERE id=?').get(userId);
    if (!target) throw new AuthenticationError('USER_NOT_FOUND');
    if ((target.is_active === 1) === isActive) {
      db.exec('COMMIT');
      return { userId, isActive, changed: false, revokedSessions: 0 };
    }

    if (!isActive) {
      const activeBranches = db.prepare(`
        SELECT bu.branch_id
        FROM branch_users bu
        JOIN branches b ON b.id=bu.branch_id
        WHERE bu.user_id=? AND bu.is_active=1 AND b.is_active=1
      `).all(userId);
      for (const membership of activeBranches) {
        const activeMembers = db.prepare(`
          SELECT count(*) AS n
          FROM branch_users bu
          JOIN users u ON u.id=bu.user_id
          WHERE bu.branch_id=? AND bu.is_active=1 AND u.is_active=1
        `).get(membership.branch_id).n;
        if (activeMembers <= 1) {
          throw new AuthenticationError('LAST_ACTIVE_BRANCH_MEMBER');
        }
      }

      const isSystemOwner = db.prepare(`
        SELECT 1 FROM user_roles ur
        JOIN roles r ON r.id=ur.role_id
        WHERE ur.user_id=? AND ur.branch_id IS NULL AND r.code='owner' AND r.is_active=1
        LIMIT 1
      `).get(userId);
      if (isSystemOwner) {
        const activeOwners = db.prepare(`
          SELECT count(DISTINCT u.id) AS n
          FROM users u
          JOIN user_roles ur ON ur.user_id=u.id AND ur.branch_id IS NULL
          JOIN roles r ON r.id=ur.role_id AND r.code='owner' AND r.is_active=1
          WHERE u.is_active=1
        `).get().n;
        if (activeOwners <= 1) throw new AuthenticationError('LAST_ACTIVE_SYSTEM_OWNER');
      }
    }

    db.prepare('UPDATE users SET is_active=?,updated_at=? WHERE id=?')
      .run(isActive ? 1 : 0, now, userId);
    if (!isActive) {
      db.prepare('UPDATE credential_enrollments SET consumed_at=? WHERE user_id=? AND consumed_at IS NULL')
        .run(now, userId);
    }
    const revokedSessions = isActive ? 0 : revokeUserSessions(db, { userId, now });
    appendAuditEvent(db, {
      actorUserId,
      action: isActive ? 'user.account.reactivated' : 'user.account.deactivated',
      entityType: 'user',
      entityId: userId,
      before: { isActive: target.is_active === 1 },
      after: { isActive, revokedSessions },
      requestId,
      occurredAt: now
    });
    db.exec('COMMIT');
    return { userId, isActive, changed: true, revokedSessions };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}


/**
 * Issues a one-time password-reset token to a trusted administrator.
 * The plaintext token must be delivered out-of-band; only its digest is stored.
 */
export function issueCredentialReset(db, {
  actorUserId, userId, authorize, requestId = randomUUID(),
  now = new Date().toISOString(), lifetimeMs = 15 * 60 * 1000
}) {
  if (!actorUserId || !userId || typeof authorize !== 'function' ||
      !Number.isSafeInteger(lifetimeMs) || lifetimeMs < 60_000 || lifetimeMs > 30 * 60 * 1000) {
    throw new TypeError('Actor, target, authorization callback and a 1-30 minute lifetime are required.');
  }
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const id = randomUUID();
  const expiresAt = isoAfter(now, lifetimeMs);
  db.exec('BEGIN IMMEDIATE');
  try {
    authorize({ actorUserId, userId, permissionCode: 'users.account.manage' });
    const target = db.prepare('SELECT id,is_active FROM users WHERE id=?').get(userId);
    if (!target || target.is_active !== 1) throw new AuthenticationError('USER_NOT_ENROLLABLE');
    if (!db.prepare('SELECT 1 FROM credentials WHERE user_id=?').get(userId)) {
      throw new AuthenticationError('CREDENTIAL_NOT_FOUND');
    }
    db.prepare(`UPDATE credential_enrollments SET consumed_at=?
      WHERE user_id=? AND consumed_at IS NULL`).run(now, userId);
    db.prepare(`INSERT INTO credential_enrollments(id,user_id,token_hash,created_at,expires_at)
      VALUES(?,?,?,?,?)`).run(id, userId, sha256(token), now, expiresAt);
    appendAuditEvent(db, {
      actorUserId, action: 'auth.credential_reset.issue',
      entityType: 'user', entityId: userId,
      after: { resetId: id, expiresAt }, requestId, occurredAt: now
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { resetToken: token, expiresAt };
}
