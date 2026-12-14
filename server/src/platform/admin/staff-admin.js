import { randomUUID } from 'node:crypto';
import { assertPermission, hasPermission, AuthorizationError } from '../services/authorization.js';
import { appendAuditEvent } from '../services/audit.js';
import { hashPassword, savePasswordWithinTransaction, AuthenticationError } from '../auth/authentication.js';

export class StaffAdminError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StaffAdminError';
    this.code = code;
  }
}

function required(value, name, min, max) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
    throw new StaffAdminError('INVALID_STAFF_REQUEST', `${name} must be between ${min} and ${max} characters.`);
  }
  return value.trim();
}

function optionalContact(value, name, pattern, max) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max || (pattern && !pattern.test(value.trim()))) {
    throw new StaffAdminError('INVALID_STAFF_REQUEST', `${name} is invalid.`);
  }
  return value.trim();
}

function normalizeRoleCode(roleCode) {
  if (roleCode === undefined || roleCode === null || roleCode === '') return null;
  if (typeof roleCode !== 'string' || roleCode.length > 64) {
    throw new StaffAdminError('INVALID_STAFF_REQUEST', 'roleCode is invalid.');
  }
  return roleCode.trim();
}

function activeRole(db, roleCode) {
  const role = db.prepare('SELECT id, code, is_active FROM roles WHERE code = ?').get(roleCode);
  if (!role || role.is_active !== 1) throw new StaffAdminError('ROLE_UNAVAILABLE', 'الدور المطلوب غير متاح.');
  if (role.code === 'owner') {
    throw new StaffAdminError('OWNER_ROLE_PROTECTED', 'دور المالك يُمنح عبر التهيئة المسيطرة فقط.');
  }
  return role;
}

function requireBranchMember(db, branchId, userId) {
  const row = db.prepare(`SELECT 1 FROM branch_users bu
    JOIN users u ON u.id = bu.user_id
    JOIN branches b ON b.id = bu.branch_id
    WHERE bu.branch_id = ? AND bu.user_id = ? AND bu.is_active = 1
      AND u.is_active = 1 AND b.is_active = 1`).get(branchId, userId);
  if (!row) throw new StaffAdminError('STAFF_NOT_IN_BRANCH', 'الموظف ليس عضواً نشطاً في هذا الفرع.');
}

/** Staff directory for one branch: account state, membership state and assigned roles. */
export function listStaff(db, { actorUserId, branchId, search = '', roleCode = null, status = null }) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'users.read', branchId });
  if (typeof search !== 'string' || search.length > 128 ||
      (roleCode !== null && typeof roleCode !== 'string') ||
      (status !== null && !['active', 'inactive'].includes(status))) {
    throw new StaffAdminError('INVALID_STAFF_REQUEST', 'Invalid staff filters.');
  }
  const query = search.trim().toLowerCase();
  const rows = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName, u.phone, u.email,
      u.is_active AS accountActive, bu.is_active AS memberActive, bu.assigned_at AS assignedAt,
      COALESCE(group_concat(r.code, ','), '') AS roleCodes
    FROM branch_users bu
    JOIN users u ON u.id = bu.user_id
    LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.branch_id = bu.branch_id
    LEFT JOIN roles r ON r.id = ur.role_id AND r.is_active = 1
    WHERE bu.branch_id = ?
      AND (? = '' OR instr(lower(u.display_name), ?) > 0
        OR instr(lower(coalesce(u.email, '')), ?) > 0
        OR instr(lower(coalesce(u.phone, '')), ?) > 0)
    GROUP BY u.id, u.display_name, u.phone, u.email, u.is_active, bu.is_active, bu.assigned_at
    ORDER BY u.display_name COLLATE NOCASE, u.id
  `).all(branchId, query, query, query, query)
    .map(row => ({
      userId: row.userId,
      displayName: row.displayName,
      phone: row.phone,
      email: row.email,
      accountActive: row.accountActive === 1,
      memberActive: row.memberActive === 1,
      assignedAt: row.assignedAt,
      roleCodes: row.roleCodes ? row.roleCodes.split(',') : []
    }))
    .filter(member => {
      if (status === 'active' && !(member.accountActive && member.memberActive)) return false;
      if (status === 'inactive' && (member.accountActive && member.memberActive)) return false;
      if (roleCode && !member.roleCodes.includes(roleCode)) return false;
      return true;
    });
  return { branchId, staff: rows };
}

/** Creates a staff account with credentials, branch membership and an optional role. */
export async function createStaffUser(db, {
  actorUserId, branchId, displayName, phone = null, email = null, password,
  roleCode = null, requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'users.manage', branchId });
  const branch = db.prepare('SELECT id, is_active FROM branches WHERE id = ?').get(branchId);
  if (!branch || branch.is_active !== 1) throw new StaffAdminError('BRANCH_UNAVAILABLE', 'الفرع غير متاح.');
  const name = required(displayName, 'displayName', 2, 120);
  const cleanPhone = optionalContact(phone, 'phone', /^\+?[0-9\s-]{7,32}$/, 32);
  const cleanEmail = optionalContact(email, 'email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/, 254)?.toLowerCase() ?? null;
  if (!cleanPhone && !cleanEmail) {
    throw new StaffAdminError('CONTACT_REQUIRED', 'أدخل رقم هاتف أو بريداً إلكترونياً للحساب.');
  }
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
    throw new StaffAdminError('INVALID_PASSWORD', 'كلمة المرور يجب أن تكون 12 حرفاً على الأقل.');
  }
  const cleanRoleCode = normalizeRoleCode(roleCode);
  const role = cleanRoleCode ? activeRole(db, cleanRoleCode) : null;
  if (cleanPhone && db.prepare('SELECT 1 FROM users WHERE phone = ? LIMIT 1').get(cleanPhone)) {
    throw new StaffAdminError('CONTACT_TAKEN', 'رقم الهاتف مستخدم لحساب آخر.');
  }
  if (cleanEmail && db.prepare('SELECT 1 FROM users WHERE email = ? LIMIT 1').get(cleanEmail)) {
    throw new StaffAdminError('CONTACT_TAKEN', 'البريد الإلكتروني مستخدم لحساب آخر.');
  }
  const passwordHash = await hashPassword(password);
  const userId = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO users(id, display_name, phone, email, is_active, created_at, updated_at) VALUES (?,?,?,?,1,?,?)')
      .run(userId, name, cleanPhone, cleanEmail, now, now);
    db.prepare(`INSERT INTO credentials(user_id, password_hash, hash_algorithm, changed_at, must_change_password)
      VALUES (?, ?, 'scrypt', ?, 0)`).run(userId, passwordHash, now);
    db.prepare('INSERT INTO branch_users(branch_id, user_id, is_active, assigned_at, assigned_by) VALUES (?,?,1,?,?)')
      .run(branchId, userId, now, actorUserId);
    if (role) {
      db.prepare('INSERT INTO user_roles(id, user_id, role_id, branch_id, assigned_at, assigned_by) VALUES (?,?,?,?,?,?)')
        .run(randomUUID(), userId, role.id, branchId, now, actorUserId);
    }
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'staff.created', entityType: 'user', entityId: userId,
      after: { displayName: name, phone: cleanPhone, email: cleanEmail, roleCode: role?.code ?? null },
      requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { userId, displayName: name, branchId, roleCode: role?.code ?? null };
  } catch (error) {
    db.exec('ROLLBACK');
    if (/UNIQUE constraint|users_phone_unique|users_email_unique/.test(String(error?.message))) {
      throw new StaffAdminError('CONTACT_TAKEN', 'رقم الهاتف أو البريد مستخدم لحساب آخر.');
    }
    throw error;
  }
}

/** Updates staff profile data for a member of the managed branch. */
export function updateStaffUser(db, {
  actorUserId, branchId, userId, displayName, phone, email,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'users.manage', branchId });
  requireBranchMember(db, branchId, userId);
  const target = db.prepare('SELECT id, display_name, phone, email FROM users WHERE id = ?').get(userId);
  if (!target) throw new StaffAdminError('STAFF_NOT_FOUND', 'الموظف غير موجود.');
  const name = displayName === undefined ? target.display_name : required(displayName, 'displayName', 2, 120);
  const cleanPhone = phone === undefined
    ? target.phone : optionalContact(phone, 'phone', /^\+?[0-9\s-]{7,32}$/, 32);
  const cleanEmail = email === undefined
    ? target.email : optionalContact(email, 'email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/, 254)?.toLowerCase() ?? null;
  if (!cleanPhone && !cleanEmail) {
    throw new StaffAdminError('CONTACT_REQUIRED', 'أدخل رقم هاتف أو بريداً إلكترونياً للحساب.');
  }
  if (cleanPhone && cleanPhone !== target.phone &&
      db.prepare('SELECT 1 FROM users WHERE phone = ? AND id <> ? LIMIT 1').get(cleanPhone, userId)) {
    throw new StaffAdminError('CONTACT_TAKEN', 'رقم الهاتف مستخدم لحساب آخر.');
  }
  if (cleanEmail && cleanEmail !== target.email &&
      db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ? LIMIT 1').get(cleanEmail, userId)) {
    throw new StaffAdminError('CONTACT_TAKEN', 'البريد الإلكتروني مستخدم لحساب آخر.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE users SET display_name = ?, phone = ?, email = ?, updated_at = ? WHERE id = ?')
      .run(name, cleanPhone, cleanEmail, now, userId);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'staff.updated', entityType: 'user', entityId: userId,
      before: { displayName: target.display_name, phone: target.phone, email: target.email },
      after: { displayName: name, phone: cleanPhone, email: cleanEmail },
      requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { userId, displayName: name, phone: cleanPhone, email: cleanEmail };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Administrative password reset. The plaintext never leaves this function:
 * only the scrypt hash is stored, all sessions are revoked and an audit
 * event without any secret is appended.
 */
export async function resetStaffPassword(db, {
  actorUserId, branchId, userId, password,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'users.manage', branchId });
  requireBranchMember(db, branchId, userId);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND is_active = 1').get(userId)) {
    throw new StaffAdminError('STAFF_NOT_FOUND', 'الموظف غير موجود أو غير مفعّل.');
  }
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) {
    throw new StaffAdminError('INVALID_PASSWORD', 'كلمة المرور يجب أن تكون 12 حرفاً على الأقل.');
  }
  const passwordHash = await hashPassword(password);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = savePasswordWithinTransaction(db, {
      userId, passwordHash, now, actorUserId, branchId, requestId
    });
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'staff.password_reset', entityType: 'user', entityId: userId,
      after: { credentialUpdated: true, revokedSessions: result.revokedSessions },
      reason: 'Administrative password reset', requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { userId, credentialUpdated: true, revokedSessions: result.revokedSessions };
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof AuthenticationError) throw error;
    throw error;
  }
}

/** Reads the role × permission matrix for the RBAC console. */
export function readRolesMatrix(db, { actorUserId, branchId }) {
  const canRead = hasPermission(db, { userId: actorUserId, permissionCode: 'roles.read', branchId }) ||
    hasPermission(db, { userId: actorUserId, permissionCode: 'roles.manage' });
  if (!canRead) throw new AuthorizationError('FORBIDDEN', 'لا تملك صلاحية عرض مصفوفة الصلاحيات.');
  const canManage = hasPermission(db, { userId: actorUserId, permissionCode: 'roles.manage' });
  const roles = db.prepare(`SELECT id, code, name, is_system AS isSystem, is_active AS isActive
    FROM roles ORDER BY is_system DESC, code`).all()
    .map(role => ({ ...role, isSystem: role.isSystem === 1, isActive: role.isActive === 1 }));
  const permissions = db.prepare(`SELECT code, description, scope FROM permissions
    ORDER BY scope DESC, code`).all();
  const grants = {};
  for (const role of roles) grants[role.code] = [];
  const rows = db.prepare(`SELECT r.code AS roleCode, p.code AS permissionCode
    FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id ORDER BY p.code`).all();
  for (const row of rows) {
    if (grants[row.roleCode]) grants[row.roleCode].push(row.permissionCode);
  }
  return { roles, permissions, grants, canManage };
}

/**
 * Replaces a role's permission set. The system Owner role is immutable so the
 * console can never strip the capability that keeps at least one owner able to
 * administer the platform.
 */
export function updateRolePermissions(db, {
  actorUserId, roleCode, permissionCodes, expectedPermissionCodes, requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'roles.manage' });
  if (typeof roleCode !== 'string' || !roleCode.trim()) {
    throw new StaffAdminError('INVALID_ROLE_REQUEST', 'roleCode is required.');
  }
  if (roleCode === 'owner') {
    throw new StaffAdminError('OWNER_ROLE_PROTECTED', 'صلاحيات دور المالك محمية ولا يمكن تعديلها.');
  }
  if (!Array.isArray(permissionCodes) || permissionCodes.length > 500 ||
      permissionCodes.some(code => typeof code !== 'string' || !code.trim())) {
    throw new StaffAdminError('INVALID_ROLE_REQUEST', 'permissionCodes must be a list of permission codes.');
  }
  const role = db.prepare('SELECT id, code, is_active FROM roles WHERE code = ?').get(roleCode);
  if (!role) throw new StaffAdminError('ROLE_UNAVAILABLE', 'الدور غير موجود.');
  const unique = [...new Set(permissionCodes.map(code => code.trim()))];
  const valid = db.prepare(`SELECT code FROM permissions WHERE code IN (${
    unique.map(() => '?').join(',') || "''"
  })`).all(...unique).map(row => row.code);
  if (valid.length !== unique.length) throw new StaffAdminError('ROLE_UNAVAILABLE', 'إحدى الصلاحيات غير معروفة.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const before = db.prepare(`SELECT p.code FROM role_permissions rp
      JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ? ORDER BY p.code`)
      .all(role.id).map(row => row.code);
    // Compare inside the write transaction so a stale editor cannot replace newer grants.
    if (expectedPermissionCodes !== undefined && (!Array.isArray(expectedPermissionCodes) ||
        expectedPermissionCodes.length !== before.length || !before.every(code => expectedPermissionCodes.includes(code)))) {
      throw new StaffAdminError('ROLE_CHANGED', 'تغيّرت صلاحيات الدور. أعد تحميل المصفوفة قبل التعديل.');
    }
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(role.id);
    const insert = db.prepare(`INSERT INTO role_permissions(role_id, permission_id)
      SELECT ?, id FROM permissions WHERE code = ?`);
    for (const code of unique) insert.run(role.id, code);
    appendAuditEvent(db, {
      actorUserId, action: 'role.permissions.updated', entityType: 'role', entityId: role.id,
      before: { roleCode, permissionCodes: before },
      after: { roleCode, permissionCodes: unique },
      requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { roleCode, permissionCodes: unique };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
