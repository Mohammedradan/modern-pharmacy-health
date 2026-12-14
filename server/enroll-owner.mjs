import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDatabaseReady } from './src/platform/runtime/readiness.js';
import { assertPermission } from './src/platform/services/authorization.js';
import { issueCredentialEnrollment } from './src/platform/auth/authentication.js';

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  throw new Error('Owner enrollment must be run interactively from a trusted local terminal.');
}
const userId = process.env.PHARMACY_OWNER_USER_ID;
if (!userId) throw new Error('Set PHARMACY_OWNER_USER_ID to the owner ID printed by the bootstrap command.');

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = resolve(process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite'));
const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  assertDatabaseReady(db);
  const ownerRole = db.prepare(`
    SELECT 1 FROM user_roles ur
    JOIN roles r ON r.id = ur.role_id AND r.code = 'owner' AND r.is_active = 1
    WHERE ur.user_id = ? AND ur.branch_id IS NULL LIMIT 1
  `).get(userId);
  if (!ownerRole) throw new Error('The selected user does not hold the global System Owner role.');
  const result = issueCredentialEnrollment(db, {
    actorUserId: userId,
    userId,
    authorize: ({ actorUserId, permissionCode }) =>
      assertPermission(db, { userId: actorUserId, permissionCode }),
    requestId: `local-owner-enrollment:${Date.now()}`
  });
  process.stdout.write('One-time owner enrollment token (valid for 15 minutes):\n');
  process.stdout.write(result.enrollmentToken + '\n');
  process.stdout.write('Use this token immediately in the trusted setup client. It is not stored in plaintext.\n');
} finally {
  db.close();
}
