import { randomUUID } from 'node:crypto';
import { assertPermission } from '../services/authorization.js';
import { appendAuditEvent } from '../services/audit.js';

export class BranchAdminError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BranchAdminError';
    this.code = code;
  }
}

function cleanText(value, name, max, { required = false, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new BranchAdminError('INVALID_BRANCH_REQUEST', `${name} مطلوب.`);
    return fallback;
  }
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new BranchAdminError('INVALID_BRANCH_REQUEST', `${name} غير صالح.`);
  }
  return value.trim();
}

function cleanCode(value) {
  const code = cleanText(value, 'كود الفرع', 16, { required: true }).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(code)) {
    throw new BranchAdminError('INVALID_BRANCH_REQUEST', 'كود الفرع يحتوي أحرفاً غير مسموحة.');
  }
  return code;
}

function branchRow(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    addressText: row.address_text ?? '',
    phone: row.phone ?? '',
    hoursText: row.hours_text ?? '',
    timezone: row.timezone,
    isDefault: row.is_default === 1,
    isActive: row.is_active === 1,
    memberCount: row.memberCount ?? 0,
    createdAt: row.created_at
  };
}

/** Full branch inventory (including inactive) for the branches console. */
export function listBranchesAdmin(db, { actorUserId }) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'branches.manage' });
  const rows = db.prepare(`
    SELECT b.*, (SELECT count(*) FROM branch_users bu
      JOIN users u ON u.id = bu.user_id
      WHERE bu.branch_id = b.id AND bu.is_active = 1 AND u.is_active = 1) AS memberCount
    FROM branches b ORDER BY b.is_default DESC, b.code`).all();
  return { branches: rows.map(branchRow) };
}

export function createBranch(db, {
  actorUserId, code, name, addressText = null, phone = null, hoursText = null,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'branches.manage' });
  const clean = {
    code: cleanCode(code),
    name: cleanText(name, 'اسم الفرع', 80, { required: true }),
    addressText: cleanText(addressText, 'العنوان', 240),
    phone: cleanText(phone, 'الهاتف', 32),
    hoursText: cleanText(hoursText, 'ساعات العمل', 120)
  };
  if (db.prepare('SELECT 1 FROM branches WHERE code = ?').get(clean.code)) {
    throw new BranchAdminError('BRANCH_CODE_TAKEN', 'كود الفرع مستخدم مسبقاً.');
  }
  const branchId = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`INSERT INTO branches(id, code, name, address_text, phone, hours_text,
      is_default, is_active, created_at, updated_at) VALUES (?,?,?,?,?,?,0,1,?,?)`)
      .run(branchId, clean.code, clean.name, clean.addressText, clean.phone, clean.hoursText, now, now);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'branch.created', entityType: 'branch', entityId: branchId,
      after: { ...clean, isActive: true, isDefault: false }, requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { ...clean, id: branchId, isActive: true, isDefault: false };
  } catch (error) {
    db.exec('ROLLBACK');
    if (/UNIQUE constraint/.test(String(error?.message))) {
      throw new BranchAdminError('BRANCH_CODE_TAKEN', 'كود الفرع مستخدم مسبقاً.');
    }
    throw error;
  }
}

/**
 * Updates a branch. Promoting a default switches the single active default in
 * one transaction; deactivating the current default branch is refused until the
 * default role has been transferred, so branch resolution never loses its target.
 */
export function updateBranch(db, {
  actorUserId, branchId, code, name, addressText, phone, hoursText,
  isActive, isDefault, requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'branches.manage' });
  const current = db.prepare('SELECT * FROM branches WHERE id = ?').get(branchId);
  if (!current) throw new BranchAdminError('BRANCH_NOT_FOUND', 'الفرع غير موجود.');
  const before = branchRow(current);
  const next = {
    code: code === undefined ? current.code : cleanCode(code),
    name: name === undefined ? current.name : cleanText(name, 'اسم الفرع', 80, { required: true }),
    addressText: addressText === undefined ? (current.address_text ?? '') : cleanText(addressText, 'العنوان', 240),
    phone: phone === undefined ? (current.phone ?? '') : cleanText(phone, 'الهاتف', 32),
    hoursText: hoursText === undefined ? (current.hours_text ?? '') : cleanText(hoursText, 'ساعات العمل', 120),
    isActive: isActive === undefined ? current.is_active === 1 : Boolean(isActive),
    isDefault: isDefault === undefined ? current.is_default === 1 : Boolean(isDefault)
  };
  if (next.code !== current.code && db.prepare('SELECT 1 FROM branches WHERE code = ? AND id <> ?').get(next.code, branchId)) {
    throw new BranchAdminError('BRANCH_CODE_TAKEN', 'كود الفرع مستخدم مسبقاً.');
  }
  if (!next.isActive && next.isDefault) {
    throw new BranchAdminError('DEFAULT_BRANCH_REQUIRED',
      'لا يمكن تعطيل الفرع الافتراضي قبل تعيين فرع افتراضي آخر.');
  }
  if (!next.isActive) {
    const activeCount = db.prepare('SELECT count(*) AS n FROM branches WHERE is_active = 1').get().n;
    const currentActive = current.is_active === 1;
    if (currentActive && activeCount <= 1) {
      throw new BranchAdminError('LAST_ACTIVE_BRANCH', 'لا يمكن تعطيل آخر فرع نشط في النظام.');
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (next.isDefault && current.is_default !== 1) {
      db.prepare('UPDATE branches SET is_default = 0 WHERE is_default = 1 AND id <> ?').run(branchId);
    }
    db.prepare(`UPDATE branches SET code = ?, name = ?, address_text = ?, phone = ?,
      hours_text = ?, is_default = ?, is_active = ?, updated_at = ? WHERE id = ?`)
      .run(next.code, next.name, next.addressText, next.phone, next.hoursText,
        next.isDefault ? 1 : 0, next.isActive ? 1 : 0, now, branchId);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'branch.updated', entityType: 'branch', entityId: branchId,
      before, after: next, requestId, occurredAt: now
    });
    db.exec('COMMIT');
    return { id: branchId, ...next };
  } catch (error) {
    db.exec('ROLLBACK');
    if (/UNIQUE constraint/.test(String(error?.message))) {
      throw new BranchAdminError('BRANCH_CODE_TAKEN', 'كود الفرع مستخدم مسبقاً.');
    }
    throw error;
  }
}
