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

export function listBranchMembers(db, { actorUserId, branchId }) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'users.read', branchId });
  return db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName, u.phone, u.email,
      bu.is_active AS isActive, bu.assigned_at AS assignedAt,
      COALESCE(group_concat(r.code, ','), '') AS roleCodes
    FROM branch_users bu
    JOIN users u ON u.id = bu.user_id
    LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.branch_id = bu.branch_id
    LEFT JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
    WHERE bu.branch_id = ?
    GROUP BY u.id, u.display_name, u.phone, u.email, bu.is_active, bu.assigned_at
    ORDER BY u.display_name COLLATE NOCASE, u.id
  `).all(branchId).map(row => ({
    userId: row.userId,
    displayName: row.displayName,
    phone: row.phone,
    email: row.email,
    isActive: row.isActive === 1,
    assignedAt: row.assignedAt,
    roleCodes: row.roleCodes ? row.roleCodes.split(',') : []
  }));
}

export function addBranchMember(db, {
  actorUserId, branchId, targetUserId, requestId = randomUUID(),
  now = new Date().toISOString()
}) {
  if (!actorUserId || !branchId || !targetUserId || !requestId) {
    throw new TypeError('Actor, branch, target user and request ID are required.');
  }
  return withTransaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'users.manage', branchId });
    const branch = db.prepare('SELECT id,is_active FROM branches WHERE id=?').get(branchId);
    const user = db.prepare('SELECT id,is_active FROM users WHERE id=?').get(targetUserId);
    if (!branch || branch.is_active !== 1) throw new Error('Branch is unavailable');
    if (!user || user.is_active !== 1) throw new Error('Target user is unavailable');
    const existing = db.prepare('SELECT is_active FROM branch_users WHERE branch_id=? AND user_id=?')
      .get(branchId, targetUserId);
    if (existing?.is_active === 1) throw new Error('User is already an active member of this branch');
    if (existing) {
      db.prepare('UPDATE branch_users SET is_active=1, assigned_at=?, assigned_by=? WHERE branch_id=? AND user_id=?')
        .run(now, actorUserId, branchId, targetUserId);
    } else {
      db.prepare('INSERT INTO branch_users(branch_id,user_id,is_active,assigned_at,assigned_by) VALUES(?,?,1,?,?)')
        .run(branchId, targetUserId, now, actorUserId);
    }
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'branch.member.added',
      entityType: 'branch_user', entityId: `${branchId}:${targetUserId}`,
      after: { targetUserId, active: true }, requestId, occurredAt: now
    });
    return { branchId, userId: targetUserId, active: true };
  });
}

export function setBranchMemberActive(db, {
  actorUserId, branchId, targetUserId, isActive,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!actorUserId || !branchId || !targetUserId || typeof isActive !== 'boolean' || !requestId) {
    throw new TypeError('Actor, branch, target user, boolean status and request ID are required.');
  }
  return withTransaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'users.manage', branchId });
    const member = db.prepare(`
      SELECT bu.is_active, u.is_active AS user_active, b.is_active AS branch_active
      FROM branch_users bu
      JOIN users u ON u.id=bu.user_id
      JOIN branches b ON b.id=bu.branch_id
      WHERE bu.branch_id=? AND bu.user_id=?
    `).get(branchId, targetUserId);
    if (!member || member.branch_active !== 1 || member.user_active !== 1) {
      throw new Error('Branch membership is unavailable');
    }
    if ((member.is_active === 1) === isActive) {
      return { branchId, userId: targetUserId, active: isActive, changed: false };
    }
    if (!isActive) {
      const activeCount = db.prepare(`
        SELECT count(*) AS n
        FROM branch_users bu
        JOIN users u ON u.id=bu.user_id
        WHERE bu.branch_id=? AND bu.is_active=1 AND u.is_active=1
      `).get(branchId).n;
      if (activeCount <= 1) throw new Error('Cannot deactivate the last active branch member');
    }
    const before = { active: member.is_active === 1 };
    db.prepare('UPDATE branch_users SET is_active=? WHERE branch_id=? AND user_id=?')
      .run(isActive ? 1 : 0, branchId, targetUserId);

    if (!isActive) {
      const assignments = db.prepare('SELECT ur.id,r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.branch_id=? AND ur.user_id=?')
        .all(branchId, targetUserId);
      for (const assignment of assignments) {
        db.prepare('DELETE FROM user_roles WHERE id=?').run(assignment.id);
        appendAuditEvent(db, {
          actorUserId, branchId, action: 'user.role.revoked.membership_deactivated',
          entityType: 'user_role', entityId: assignment.id,
          before: { targetUserId, roleCode: assignment.code },
          reason: 'Branch membership deactivated', requestId, occurredAt: now
        });
      }
    }

    appendAuditEvent(db, {
      actorUserId, branchId,
      action: isActive ? 'branch.member.reactivated' : 'branch.member.deactivated',
      entityType: 'branch_user', entityId: `${branchId}:${targetUserId}`,
      before, after: { active: isActive }, requestId, occurredAt: now
    });
    return { branchId, userId: targetUserId, active: isActive, changed: true };
  });
}
