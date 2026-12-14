import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

export function bootstrapPlatform({ dbPath, ...options }) {
  if (!dbPath) throw new TypeError('dbPath is required');
  const db = new DatabaseSync(resolve(dbPath));
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    return bootstrapWithConnection(db, options);
  } finally {
    db.close();
  }
}

// Used by the explicit demo command to include initial setup in its transaction.
export function bootstrapWithConnection(db, { ownerName, ownerPhone = null, ownerEmail = null, branchCode = 'MAIN', branchName = 'الفرع الرئيسي', now = new Date().toISOString() }) {
  if (typeof ownerName !== 'string' || !ownerName.trim()) throw new TypeError('ownerName is required');
  if (!ownerPhone && !ownerEmail) throw new TypeError('At least one owner contact (phone or email) is required');

  const migration = db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get();
  if (!migration) throw new Error('Database is not migrated; run npm run migrate first');
  const counts = db.prepare(`SELECT
    (SELECT count(*) FROM branches) AS branches,
    (SELECT count(*) FROM users) AS users
  `).get();
  if (counts.branches !== 0 || counts.users !== 0) {
    throw new Error('Bootstrap refused: database already contains a branch or user');
  }
  const branchId = randomUUID();
  const userId = randomUUID();
  const requestId = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`INSERT INTO branches
      (id, code, name, is_default, is_active, created_at, updated_at)
      VALUES (?, ?, ?, 1, 1, ?, ?)`)
      .run(branchId, branchCode.trim().toUpperCase(), branchName.trim(), now, now);
    db.prepare(`INSERT INTO users
      (id, display_name, phone, email, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)`)
      .run(userId, ownerName.trim(), ownerPhone, ownerEmail, now, now);
    let ownerRole = db.prepare("SELECT id FROM roles WHERE code = 'owner'").get();
    if (!ownerRole) {
      const roleId = randomUUID();
      db.prepare(`INSERT INTO roles(id, code, name, is_system, is_active)
        VALUES (?, 'owner', 'System Owner', 1, 1)`).run(roleId);
      ownerRole = { id: roleId };
    }
    const roleId = ownerRole.id;
    db.prepare(`INSERT INTO branch_users(branch_id, user_id, is_active, assigned_at, assigned_by)
      VALUES (?, ?, 1, ?, ?)`).run(branchId, userId, now, userId);
    // The global assignment grants only explicit global-scope permissions.
    db.prepare(`INSERT INTO user_roles(id, user_id, role_id, branch_id, assigned_at, assigned_by)
      VALUES (?, ?, ?, NULL, ?, ?)`).run(randomUUID(), userId, roleId, now, userId);
    db.prepare(`INSERT INTO user_roles(id, user_id, role_id, branch_id, assigned_at, assigned_by)
      VALUES (?, ?, ?, ?, ?, ?)`).run(randomUUID(), userId, roleId, branchId, now, userId);
    db.prepare(`INSERT INTO audit_logs
      (id, actor_user_id, branch_id, action, entity_type, entity_id, after_json, reason, request_id, occurred_at)
      VALUES (?, ?, ?, 'platform.bootstrap', 'platform', ?, ?, 'Initial platform bootstrap', ?, ?)`)
      .run(randomUUID(), userId, branchId, userId, JSON.stringify({ branchId, userId, roleId }), requestId, now);
    db.exec('COMMIT');
    return { branchId, userId, roleId, defaultBranchCreated: true, credentialCreated: false };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
