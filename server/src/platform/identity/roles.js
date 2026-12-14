import { randomUUID } from 'node:crypto';
import { assertPermission } from '../services/authorization.js';
import { appendAuditEvent } from '../services/audit.js';

function withTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireActiveBranchUser(db, userId, branchId) {
  const member = db.prepare(`
    SELECT 1 FROM branch_users bu
    JOIN users u ON u.id = bu.user_id
    JOIN branches b ON b.id = bu.branch_id
    WHERE bu.user_id = ? AND bu.branch_id = ?
      AND bu.is_active = 1 AND u.is_active = 1 AND b.is_active = 1
  `).get(userId, branchId);
  if (!member) throw new Error('Target user is not an active member of this branch');
}

export function assignBranchRole(db, {
  actorUserId, targetUserId, roleCode, branchId, requestId,
  now = new Date().toISOString()
}) {
  if (!actorUserId || !targetUserId || !roleCode || !branchId || !requestId) {
    throw new TypeError('actorUserId, targetUserId, roleCode, branchId and requestId are required');
  }
  if (actorUserId === targetUserId) throw new Error('Self-assignment is not allowed');
  return withTransaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'roles.assign', branchId });
    requireActiveBranchUser(db, targetUserId, branchId);
    const role = db.prepare('SELECT id, code, is_active FROM roles WHERE code = ?').get(roleCode);
    if (!role || role.is_active !== 1) throw new Error('Role is unavailable');
    if (role.code === 'owner') throw new Error('System Owner role can only be assigned through controlled platform bootstrap');
    const existing = db.prepare('SELECT id FROM user_roles WHERE user_id = ? AND role_id = ? AND branch_id = ?')
      .get(targetUserId, role.id, branchId);
    if (existing) throw new Error('Role is already assigned to this user in this branch');

    const assignmentId = randomUUID();
    db.prepare(`INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by)
      VALUES(?,?,?,?,?,?)`).run(assignmentId, targetUserId, role.id, branchId, now, actorUserId);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'user.role.assigned', entityType: 'user_role',
      entityId: assignmentId, after: { targetUserId, roleCode, branchId }, requestId, occurredAt: now
    });
    return { assignmentId, targetUserId, roleCode, branchId };
  });
}

export function revokeBranchRole(db, {
  actorUserId, targetUserId, roleCode, branchId, requestId,
  now = new Date().toISOString()
}) {
  if (!actorUserId || !targetUserId || !roleCode || !branchId || !requestId) {
    throw new TypeError('actorUserId, targetUserId, roleCode, branchId and requestId are required');
  }
  if (actorUserId === targetUserId) throw new Error('Self-revocation is not allowed');
  return withTransaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'roles.assign', branchId });
    const role = db.prepare('SELECT id, code FROM roles WHERE code = ?').get(roleCode);
    if (!role) throw new Error('Role is unavailable');
    if (role.code === 'owner') throw new Error('System Owner role cannot be revoked through branch role management');
    const assignment = db.prepare(`
      SELECT id FROM user_roles
      WHERE user_id = ? AND role_id = ? AND branch_id = ?
    `).get(targetUserId, role.id, branchId);
    if (!assignment) throw new Error('Role assignment does not exist');

    db.prepare('DELETE FROM user_roles WHERE id = ?').run(assignment.id);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'user.role.revoked', entityType: 'user_role',
      entityId: assignment.id, before: { targetUserId, roleCode, branchId }, requestId, occurredAt: now
    });
    return { assignmentId: assignment.id, targetUserId, roleCode, branchId, revoked: true };
  });
}
