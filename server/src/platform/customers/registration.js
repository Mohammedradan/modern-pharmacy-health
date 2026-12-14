import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { hashCustomerPassword } from '../auth/authentication.js';

const MODES = new Set(['auto_approve', 'manual_approval', 'disabled']);
export class CustomerRegistrationError extends Error {
  constructor(code, message = 'Customer registration could not be completed.') {
    super(message); this.name = 'CustomerRegistrationError'; this.code = code;
  }
}
function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function asciiDigits(value) {
  return String(value ?? '').replace(/[٠-٩۰-۹]/g, digit => {
    const n = digit.charCodeAt(0); return String(n >= 0x06f0 ? n - 0x06f0 : n - 0x0660);
  });
}
export function normalizeYemeniPhone(value) {
  const raw = asciiDigits(value).trim();
  if (!raw || raw.length > 32) return null;
  const digits = raw.replace(/[^0-9]/g, '');
  let local = digits;
  if (digits.startsWith('00967')) local = digits.slice(5);
  else if (digits.startsWith('967')) local = digits.slice(3);
  else if (digits.startsWith('0')) local = digits.slice(1);
  return /^(70|71|73|77|78)\d{7}$/.test(local) ? '+967' + local : null;
}
function requiredText(value, min, max, field) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max)
    throw new CustomerRegistrationError('INVALID_REGISTRATION', field + ' is invalid.');
  return value.trim();
}
export function getCustomerRegistrationMode(db) {
  return db.prepare('SELECT registration_mode AS mode FROM storefront_registration_settings WHERE singleton_id=1').get()?.mode ?? 'manual_approval';
}
export async function registerStorefrontCustomer(db, {
  displayName, phone, email = null, password, branchId, requestId = randomUUID(), now = new Date().toISOString()
}) {
  const name = requiredText(displayName, 2, 120, 'displayName');
  const normalizedPhone = normalizeYemeniPhone(phone);
  if (!normalizedPhone) throw new CustomerRegistrationError('INVALID_PHONE');
  const normalizedEmail = email == null || email === '' ? null : requiredText(email, 5, 254, 'email').toLowerCase();
  if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) throw new CustomerRegistrationError('INVALID_EMAIL');
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) throw new CustomerRegistrationError('INVALID_PASSWORD');
  if (!branchId || typeof branchId !== 'string' || branchId.length > 128) throw new CustomerRegistrationError('INVALID_BRANCH');
  const passwordHash = await hashCustomerPassword(password);
  return transaction(db, () => {
    const mode = getCustomerRegistrationMode(db);
    if (mode === 'disabled') throw new CustomerRegistrationError('REGISTRATION_DISABLED');
    const branch = db.prepare(`SELECT b.id FROM branches b JOIN branch_storefront_settings s ON s.branch_id=b.id
      WHERE b.id=? AND b.is_active=1 AND s.is_enabled=1`).get(branchId);
    if (!branch) throw new CustomerRegistrationError('BRANCH_UNAVAILABLE');
    if (db.prepare('SELECT 1 FROM users WHERE phone=? OR (? IS NOT NULL AND email=?) LIMIT 1').get(normalizedPhone, normalizedEmail, normalizedEmail))
      throw new CustomerRegistrationError('ACCOUNT_ALREADY_EXISTS');
    if (db.prepare('SELECT 1 FROM customers WHERE phone_normalized=? LIMIT 1').get(normalizedPhone))
      throw new CustomerRegistrationError('CUSTOMER_ALREADY_EXISTS');
    const userId=randomUUID(), customerId=randomUUID(), registrationId=randomUUID();
    const active=mode==='auto_approve'?1:0;
    db.prepare('INSERT INTO users(id,display_name,phone,email,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(userId,name,normalizedPhone,normalizedEmail,active,now,now);
    db.prepare("INSERT INTO credentials(user_id,password_hash,hash_algorithm,changed_at,must_change_password) VALUES(?,?,'scrypt',?,0)")
      .run(userId,passwordHash,now);
    db.prepare('INSERT INTO customers(id,display_name,phone_display,phone_normalized,email,is_active,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(customerId,name,String(phone).trim(),normalizedPhone,normalizedEmail,active,userId,now,now);
    db.prepare('INSERT INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by) VALUES(?,?,?,?)')
      .run(customerId,branchId,now,userId);
    const status=active?'approved':'pending', source=active?'self_service':'pending';
    db.prepare('INSERT INTO customer_registration_requests(id,user_id,customer_id,branch_id,normalized_phone,status,decision_source,requested_at,reviewed_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(registrationId,userId,customerId,branchId,normalizedPhone,status,source,now,active?now:null);
    const role=db.prepare("SELECT id FROM roles WHERE code='customer' AND is_active=1").get();
    if(!role) throw new Error('Customer role is not configured.');
    // Pending accounts carry only the customer role but remain inactive and cannot create a session.
    db.prepare('INSERT INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,NULL,?,?)')
      .run(randomUUID(),userId,role.id,now,userId);
    appendAuditEvent(db,{actorUserId:userId,branchId,action:active?'customer.registration.auto_approved':'customer.registration.requested',
      entityType:'customer_registration',entityId:registrationId,
      after:{userId,customerId,mode,status,normalizedPhone},requestId,occurredAt:now});
    return {registrationId,userId,customerId,branchId,status,authenticated:Boolean(active),approvalRequired:!active};
  });
}
export function updateCustomerRegistrationMode(db,{actorUserId,mode,expectedMode,requestId=randomUUID(),now=new Date().toISOString()}) {
  if(!MODES.has(mode)) throw new CustomerRegistrationError('INVALID_REGISTRATION_MODE');
  return transaction(db,()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'branches.manage'});
    const before=getCustomerRegistrationMode(db);
    if(expectedMode!==undefined && expectedMode!==before)throw new CustomerRegistrationError('SETTINGS_CHANGED');
    db.prepare('UPDATE storefront_registration_settings SET registration_mode=?,updated_by=?,updated_at=? WHERE singleton_id=1').run(mode,actorUserId,now);
    appendAuditEvent(db,{actorUserId,action:'customer.registration.mode_changed',entityType:'storefront_registration_settings',
      entityId:'1',before:{mode:before},after:{mode},requestId,occurredAt:now});
    return {mode,previousMode:before};
  });
}
export function listCustomerRegistrationRequests(db,{actorUserId,branchId,status='pending',limit=50}) {
  assertPermission(db,{userId:actorUserId,permissionCode:'customers.account.link',branchId});
  if(!['pending','approved','rejected','cancelled','all'].includes(status)||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw new CustomerRegistrationError('INVALID_REGISTRATION_QUERY');
  const requests=db.prepare(`SELECT r.id AS registrationId,r.status,r.requested_at AS requestedAt,
    r.reviewed_at AS reviewedAt,r.review_note AS reviewNote,u.id AS userId,
    u.display_name AS displayName,u.phone,u.email,c.id AS customerId,
    u.is_active=1 AND c.is_active=1 AS isActive
    FROM customer_registration_requests r JOIN users u ON u.id=r.user_id
    JOIN customers c ON c.id=r.customer_id WHERE r.branch_id=? AND (?='all' OR r.status=?)
    ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.requested_at LIMIT ?`)
    .all(branchId,status,status,limit);
  return {requests};
}
export function decideCustomerRegistration(db,{actorUserId,branchId,registrationId,decision,note,requestId=randomUUID(),now=new Date().toISOString()}) {
  if(!['approve','reject'].includes(decision)) throw new CustomerRegistrationError('INVALID_DECISION');
  const reviewNote=requiredText(note,8,500,'reviewNote');
  return transaction(db,()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'customers.account.link',branchId});
    const row=db.prepare(`SELECT r.*,u.is_active AS user_active FROM customer_registration_requests r
      JOIN users u ON u.id=r.user_id WHERE r.id=? AND r.branch_id=?`).get(registrationId,branchId);
    if(!row) throw new CustomerRegistrationError('REGISTRATION_NOT_FOUND');
    if(row.status!=='pending') throw new CustomerRegistrationError('REGISTRATION_ALREADY_REVIEWED');
    const approved=decision==='approve';
    if(approved) {
      const role=db.prepare("SELECT id FROM roles WHERE code='customer' AND is_active=1").get();
      if(!role) throw new Error('Customer role is not configured.');
      db.prepare('UPDATE users SET is_active=1,updated_at=? WHERE id=?').run(now,row.user_id);
      db.prepare('UPDATE customers SET is_active=1,updated_at=? WHERE id=?').run(now,row.customer_id);
      db.prepare('INSERT OR IGNORE INTO user_roles(id,user_id,role_id,branch_id,assigned_at,assigned_by) VALUES(?,?,?,NULL,?,?)')
        .run(randomUUID(),row.user_id,role.id,now,actorUserId);
    } else {
      db.prepare('UPDATE users SET is_active=0,updated_at=? WHERE id=?').run(now,row.user_id);
      db.prepare('UPDATE customers SET is_active=0,updated_at=? WHERE id=?').run(now,row.customer_id);
      db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(now,row.user_id);
    }
    db.prepare("UPDATE customer_registration_requests SET status=?,decision_source='administrator',reviewed_at=?,reviewed_by=?,review_note=? WHERE id=? AND status='pending'")
      .run(approved?'approved':'rejected',now,actorUserId,reviewNote,registrationId);
    const revokedSessions=approved?0:db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id=? AND revoked_at=?').get(row.user_id,now).n;
    appendAuditEvent(db,{actorUserId,branchId,action:approved?'customer.registration.approved':'customer.registration.rejected',
      entityType:'customer_registration',entityId:registrationId,before:{status:'pending'},
      after:{status:approved?'approved':'rejected',userId:row.user_id,customerId:row.customer_id},
      reason:reviewNote,requestId,occurredAt:now});
    return {registrationId,userId:row.user_id,customerId:row.customer_id,status:approved?'approved':'rejected',revokedSessions};
  });
}
export function setRegisteredCustomerActive(db,{actorUserId,branchId,customerId,isActive,note,requestId=randomUUID(),now=new Date().toISOString()}) {
  if(typeof isActive!=='boolean') throw new CustomerRegistrationError('INVALID_ACCOUNT_STATUS');
  const reason=requiredText(note,8,500,'note');
  return transaction(db,()=>{
    assertPermission(db,{userId:actorUserId,permissionCode:'customers.account.link',branchId});
    const row=db.prepare(`SELECT r.id AS registrationId,r.user_id AS userId,c.is_active AS customerActive,u.is_active AS userActive
      FROM customer_registration_requests r JOIN customers c ON c.id=r.customer_id
      JOIN users u ON u.id=r.user_id WHERE r.customer_id=? AND r.branch_id=? AND r.status='approved'`).get(customerId,branchId);
    if(!row) throw new CustomerRegistrationError('APPROVED_CUSTOMER_NOT_FOUND');
    if((row.userActive===1)===isActive&&(row.customerActive===1)===isActive)
      return {customerId,userId:row.userId,isActive,changed:false,revokedSessions:0};
    db.prepare('UPDATE users SET is_active=?,updated_at=? WHERE id=?').run(isActive?1:0,now,row.userId);
    db.prepare('UPDATE customers SET is_active=?,updated_at=? WHERE id=?').run(isActive?1:0,now,customerId);
    const revokedSessions=isActive?0:db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').run(now,row.userId).changes;
    appendAuditEvent(db,{actorUserId,branchId,action:isActive?'customer.account.reactivated':'customer.account.suspended',
      entityType:'customer_registration',entityId:row.registrationId,before:{isActive:row.userActive===1},
      after:{isActive,userId:row.userId,revokedSessions},reason,requestId,occurredAt:now});
    return {customerId,userId:row.userId,isActive,changed:true,revokedSessions};
  });
}
