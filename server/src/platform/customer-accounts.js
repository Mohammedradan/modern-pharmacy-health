import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.js';
import { assertPermission } from './authorization.js';
import { issueCredentialEnrollment, AuthenticationError } from './authentication.js';

const ORDER_STATUSES = new Set([
  'submitted','under_review','accepted','preparing','ready','dispatched',
  'delivered','rejected','cancelled','delivery_failed','needs_revalidation'
]);

export class CustomerAccountLinkError extends Error {
  constructor(code, message = 'Customer account link is unavailable.') {
    super(message);
    this.name = 'CustomerAccountLinkError';
    this.code = code;
  }
}

function transaction(db, work) {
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

function normalizeStoredPhone(value) {
  const raw = String(value ?? '').trim();
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return null;
  let normalized;
  if (raw.startsWith('+')) normalized = '+' + digits;
  else if (raw.startsWith('00')) normalized = '+' + digits.slice(2);
  else if (digits.startsWith('967')) normalized = '+' + digits;
  else if (digits.startsWith('0')) normalized = '+967' + digits.slice(1);
  else normalized = '+967' + digits;
  return normalized.startsWith('+') && /^[1-9][0-9]{7,14}$/.test(normalized.slice(1)) ? normalized : null;
}

function requiredNote(value, field = 'verificationNote') {
  if (typeof value !== 'string' || value.trim().length < 8 || value.trim().length > 500) {
    throw new TypeError(field + ' must contain between 8 and 500 characters.');
  }
  return value.trim();
}

function linkCustomerAccountInTransaction(db, {
  actorUserId, branchId, customerId, userId, verificationNote,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!actorUserId || !branchId || !customerId || !userId || !requestId) {
    throw new TypeError('Actor, branch, customer, user and request identifiers are required.');
  }
  const note = requiredNote(verificationNote);
  assertPermission(db, {
    userId: actorUserId, permissionCode: 'customers.account.link', branchId
  });

  const customer = db.prepare(`SELECT c.id,c.phone_normalized
    FROM customers c
    JOIN customer_branch_access a ON a.customer_id=c.id AND a.branch_id=?
    WHERE c.id=? AND c.is_active=1`).get(branchId, customerId);
  const user = db.prepare('SELECT id,phone,is_active FROM users WHERE id=?').get(userId);
  if (!customer || !user || user.is_active !== 1) {
    throw new CustomerAccountLinkError('CUSTOMER_OR_USER_UNAVAILABLE');
  }
  if (!customer.phone_normalized || user.phone !== customer.phone_normalized ||
      !/^\+[1-9]\d{7,14}$/.test(String(user.phone || ''))) {
    throw new CustomerAccountLinkError('VERIFIED_PHONE_MISMATCH',
      'Customer and account must have the same normalized verified phone number.');
  }
  if (db.prepare('SELECT 1 FROM branch_users WHERE user_id=? AND is_active=1 LIMIT 1').get(userId) ||
      db.prepare(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id
        WHERE ur.user_id=? AND r.is_active=1 AND r.code<>'customer' LIMIT 1`).get(userId)) {
    throw new CustomerAccountLinkError('STAFF_ACCOUNT_CANNOT_BE_CUSTOMER');
  }

  const byCustomer = db.prepare('SELECT id,user_id,linked_at FROM customer_user_links WHERE customer_id=? AND revoked_at IS NULL')
    .get(customerId);
  if (byCustomer) {
    if (byCustomer.user_id === userId) {
      return { id: byCustomer.id, customerId, userId, linkedAt: byCustomer.linked_at, changed: false };
    }
    throw new CustomerAccountLinkError('CUSTOMER_ALREADY_LINKED');
  }
  const byUser = db.prepare('SELECT id,customer_id,linked_at FROM customer_user_links WHERE user_id=? AND revoked_at IS NULL')
    .get(userId);
  if (byUser) {
    if (byUser.customer_id === customerId) {
      return { id: byUser.id, customerId, userId, linkedAt: byUser.linked_at, changed: false };
    }
    throw new CustomerAccountLinkError('USER_ALREADY_LINKED');
  }

  const role = db.prepare("SELECT id FROM roles WHERE code='customer' AND is_active=1").get();
  if (!role) throw new Error('The customer role is not configured.');
  const id = randomUUID();
  db.prepare(`INSERT INTO customer_user_links(
    id,customer_id,user_id,linked_branch_id,linked_by,verification_method,
    verification_note,linked_at
  ) VALUES(?,?,?,?,?,'in_person',?,?)`)
    .run(id, customerId, userId, branchId, actorUserId, note, now);
  db.prepare(`INSERT OR IGNORE INTO user_roles(
    id,user_id,role_id,branch_id,assigned_at,assigned_by
  ) VALUES(?,?,?,NULL,?,?)`).run(randomUUID(), userId, role.id, now, actorUserId);
  appendAuditEvent(db, {
    actorUserId, branchId, action: 'customer.account.linked',
    entityType: 'customer_user_link', entityId: id,
    after: { customerId, userId, verificationMethod: 'in_person' },
    reason: note, requestId, occurredAt: now
  });
  return { id, customerId, userId, linkedAt: now, verificationMethod: 'in_person', changed: true };
}

export function linkCustomerAccount(db, input) {
  return transaction(db, () => linkCustomerAccountInTransaction(db, input));
}

export function provisionCustomerAccount(db, {
  actorUserId, branchId, customerId, verificationNote,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  const provisioned = transaction(db, () => {
    assertPermission(db, {
      userId: actorUserId, permissionCode: 'customers.account.link', branchId
    });
    const customer = db.prepare(`SELECT c.id,c.display_name,c.phone_normalized
      FROM customers c JOIN customer_branch_access a
        ON a.customer_id=c.id AND a.branch_id=?
      WHERE c.id=? AND c.is_active=1`).get(branchId, customerId);
    if (!customer || !customer.phone_normalized) {
      throw new CustomerAccountLinkError('CUSTOMER_OR_USER_UNAVAILABLE');
    }
    const matchingUsers = db.prepare('SELECT id,phone,is_active FROM users WHERE phone IS NOT NULL').all()
      .filter(candidate => normalizeStoredPhone(candidate.phone) === customer.phone_normalized);
    if (matchingUsers.length > 1) throw new CustomerAccountLinkError('PHONE_MATCHES_MULTIPLE_ACCOUNTS');
    let user = matchingUsers[0] ?? null;
    if (user && user.phone !== customer.phone_normalized) {
      throw new CustomerAccountLinkError('USER_PHONE_NORMALIZATION_REQUIRED',
        'An existing account uses this phone in a non-normalized format; correct it before linking.');
    }
    let createdUser = false;
    if (!user) {
      const userId = randomUUID();
      db.prepare(`INSERT INTO users(id,display_name,phone,is_active,created_at,updated_at)
        VALUES(?,?,?,1,?,?)`).run(userId, customer.display_name, customer.phone_normalized, now, now);
      user = { id: userId, is_active: 1 };
      createdUser = true;
      appendAuditEvent(db, {
        actorUserId, branchId, action: 'customer.account.created',
        entityType: 'user', entityId: userId,
        after: { customerId }, requestId, occurredAt: now
      });
    }
    if (user.is_active !== 1) throw new CustomerAccountLinkError('CUSTOMER_OR_USER_UNAVAILABLE');
    const link = linkCustomerAccountInTransaction(db, {
      actorUserId, branchId, customerId, userId: user.id,
      verificationNote, requestId, now
    });
    const hasCredential = Boolean(db.prepare('SELECT 1 FROM credentials WHERE user_id=?').get(user.id));
    return {
      userId: user.id, customerId, createdUser, linked: link.changed,
      credentialRequired: !hasCredential
    };
  });

  if (!provisioned.credentialRequired) return { ...provisioned, enrollmentIssued: false };
  try {
    const enrollment = issueCustomerAccountEnrollment(db, {
      actorUserId, branchId, customerId, userId: provisioned.userId, requestId, now
    });
    return { ...provisioned, enrollmentIssued: true, ...enrollment };
  } catch (error) {
    if ((error instanceof AuthenticationError && error.code === 'CREDENTIAL_ALREADY_EXISTS') ||
        (error instanceof CustomerAccountLinkError && error.code === 'CREDENTIAL_ALREADY_EXISTS')) {
      return { ...provisioned, credentialRequired: false, enrollmentIssued: false };
    }
    if (error instanceof CustomerAccountLinkError || error instanceof AuthenticationError ||
        error?.name === 'PlatformPolicyError') throw error;
    return { ...provisioned, enrollmentIssued: false, enrollmentPending: true };
  }
}

export function issueCustomerAccountEnrollment(db, {
  actorUserId, branchId, customerId, userId, requestId = randomUUID(), now = new Date().toISOString()
}) {
  assertPermission(db, {
    userId: actorUserId, permissionCode: 'customers.account.link', branchId
  });
  const activeLink = db.prepare(`SELECT 1 FROM customer_user_links l
    JOIN customer_branch_access a ON a.customer_id=l.customer_id AND a.branch_id=?
    JOIN customers c ON c.id=l.customer_id AND c.is_active=1
    WHERE l.customer_id=? AND l.user_id=? AND l.revoked_at IS NULL`)
    .get(branchId, customerId, userId);
  if (!activeLink) throw new CustomerAccountLinkError('ACTIVE_LINK_NOT_FOUND');
  if (db.prepare('SELECT 1 FROM credentials WHERE user_id=?').get(userId)) {
    throw new CustomerAccountLinkError('CREDENTIAL_ALREADY_EXISTS');
  }
  const enrollment = issueCredentialEnrollment(db, {
    actorUserId, userId, requestId, now,
    authorize: ({ actorUserId: operatorId, userId: targetUserId }) => {
      assertPermission(db, {
        userId: operatorId, permissionCode: 'customers.account.link', branchId
      });
      const stillLinked = db.prepare(`SELECT 1 FROM customer_user_links l
        JOIN customer_branch_access a ON a.customer_id=l.customer_id AND a.branch_id=?
        JOIN customers c ON c.id=l.customer_id AND c.is_active=1
        WHERE l.customer_id=? AND l.user_id=? AND l.revoked_at IS NULL`)
        .get(branchId, customerId, targetUserId);
      if (!stillLinked) throw new CustomerAccountLinkError('ACTIVE_LINK_NOT_FOUND');
    }
  });
  return enrollment;
}

export function revokeCustomerAccountLink(db, {
  actorUserId, branchId, customerId, reason,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!actorUserId || !branchId || !customerId || !requestId) {
    throw new TypeError('Actor, branch, customer and request identifiers are required.');
  }
  const note = requiredNote(reason, 'reason');
  return transaction(db, () => {
    assertPermission(db, {
      userId: actorUserId, permissionCode: 'customers.account.link', branchId
    });
    const link = db.prepare(`SELECT id,user_id FROM customer_user_links
      WHERE customer_id=? AND linked_branch_id=? AND revoked_at IS NULL`).get(customerId, branchId);
    if (!link) throw new CustomerAccountLinkError('ACTIVE_LINK_NOT_FOUND');
    db.prepare(`UPDATE customer_user_links SET revoked_at=?,revoked_by=?,revoke_reason=?
      WHERE id=? AND revoked_at IS NULL`).run(now, actorUserId, note, link.id);
    db.prepare(`DELETE FROM user_roles
      WHERE user_id=? AND branch_id IS NULL AND role_id=(SELECT id FROM roles WHERE code='customer')`)
      .run(link.user_id);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'customer.account.link.revoked',
      entityType: 'customer_user_link', entityId: link.id,
      before: { customerId, userId: link.user_id },
      after: { revoked: true }, reason: note, requestId, occurredAt: now
    });
    return { id: link.id, customerId, userId: link.user_id, revoked: true };
  });
}

function linkedCustomer(db, userId) {
  if (!userId) return null;
  const verifiedLink = db.prepare(`SELECT c.id,c.display_name AS displayName,c.phone_display AS phone,
      c.email,l.linked_at AS linkedAt
    FROM customer_user_links l
    JOIN customers c ON c.id=l.customer_id AND c.is_active=1
    WHERE l.user_id=? AND l.revoked_at IS NULL`).get(userId);
  if (verifiedLink) return verifiedLink;
  return db.prepare(`SELECT c.id,c.display_name AS displayName,c.phone_display AS phone,
      c.email,r.requested_at AS linkedAt
    FROM customer_registration_requests r
    JOIN customers c ON c.id=r.customer_id AND c.is_active=1
    JOIN users u ON u.id=r.user_id AND u.is_active=1
    WHERE r.user_id=? AND r.status='approved'`).get(userId) ?? null;
}

export function getLinkedCustomerForUser(db, { userId }) {
  return linkedCustomer(db, userId);
}

export function listCustomerSelfOrders(db, { userId, limit = 50, status = null }) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('limit must be between 1 and 100.');
  }
  if (status !== null && !ORDER_STATUSES.has(status)) throw new TypeError('Invalid order status filter.');
  const customer = linkedCustomer(db, userId);
  if (!customer) return null;
  return db.prepare(`SELECT o.id,o.order_number AS orderNumber,o.status,
      o.delivery_method AS deliveryMethod,o.currency_code AS currencyCode,
      o.contact_name AS contactName,o.submitted_at AS submittedAt,o.updated_at AS updatedAt,
      b.id AS branchId,b.name AS branchName
    FROM orders o JOIN branches b ON b.id=o.branch_id
    WHERE o.customer_id=? AND (? IS NULL OR o.status=?)
    ORDER BY o.submitted_at DESC,o.id DESC LIMIT ?`)
    .all(customer.id, status, status, limit);
}

export function getCustomerSelfOrder(db, { userId, orderId }) {
  const customer = linkedCustomer(db, userId);
  if (!customer) return null;
  const order = db.prepare(`SELECT o.id,o.order_number AS orderNumber,o.status,
      o.delivery_method AS deliveryMethod,o.currency_code AS currencyCode,
      o.contact_name AS contactName,o.contact_phone AS contactPhone,
      o.delivery_address AS deliveryAddress,o.delivery_notes AS deliveryNotes,
      o.submitted_at AS submittedAt,o.updated_at AS updatedAt,
      b.id AS branchId,b.name AS branchName
    FROM orders o JOIN branches b ON b.id=o.branch_id
    WHERE o.id=? AND o.customer_id=?`).get(orderId, customer.id);
  if (!order) return null;
  const lines = db.prepare(`SELECT line_no AS lineNo,sku_snapshot AS sku,
      product_name_snapshot AS name,
      CAST(entered_quantity_numerator AS TEXT) AS quantityNumerator,
      CAST(entered_quantity_denominator AS TEXT) AS quantityDenominator,
      CAST(quoted_unit_price_minor AS TEXT) AS quotedUnitPriceMinor,
      currency_code AS currencyCode
    FROM order_lines WHERE order_id=? ORDER BY line_no`).all(orderId);
  const fulfillment = db.prepare(`SELECT status,delivery_method AS deliveryMethod,
      dispatched_at AS dispatchedAt,delivered_at AS deliveredAt
    FROM fulfillments WHERE order_id=? ORDER BY revision_no DESC LIMIT 1`).get(orderId) ?? null;
  return { ...order, lines, fulfillment };
}

export function listCustomerSelfAddresses(db, { userId }) {
  const customer = linkedCustomer(db, userId);
  if (!customer) return null;
  return db.prepare(`SELECT id,label,contact_name AS contactName,
      contact_phone AS contactPhone,address_text AS addressText,city,
      delivery_notes AS deliveryNotes,is_default AS isDefault
    FROM customer_addresses
    WHERE customer_id=? AND is_active=1
    ORDER BY is_default DESC,updated_at DESC,id`).all(customer.id);
}
export function listBranchCustomersForAccountManagement(db, {
  actorUserId, branchId, search = '', limit = 50, afterId = null
}) {
  assertPermission(db, {
    userId: actorUserId, permissionCode: 'customers.account.link', branchId
  });
  if (typeof search !== 'string' || search.length > 128) {
    throw new TypeError('search must be a string of at most 128 characters.');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('limit must be between 1 and 100.');
  }
  if (afterId !== null && (typeof afterId !== 'string' || afterId.length > 128)) {
    throw new TypeError('afterId must be a valid customer cursor.');
  }
  const needle = search.trim().toLocaleLowerCase();
  const rows = db.prepare(`SELECT c.id,c.display_name,c.phone_display,c.created_at,
      CASE WHEN l.id IS NULL THEN 0 ELSE 1 END AS account_linked,
      CASE WHEN l.id IS NOT NULL AND cr.user_id IS NOT NULL THEN 1 ELSE 0 END AS has_credentials
    FROM customer_branch_access a
    JOIN customers c ON c.id=a.customer_id
    LEFT JOIN customer_user_links l ON l.customer_id=c.id AND l.revoked_at IS NULL
    LEFT JOIN credentials cr ON cr.user_id=l.user_id
    WHERE a.branch_id=? AND c.is_active=1
      AND (?='' OR instr(lower(c.display_name),?)>0 OR instr(COALESCE(c.phone_normalized,''),?)>0)
      AND (? IS NULL OR c.id>?)
    ORDER BY c.id LIMIT ?`)
    .all(branchId, needle, needle, needle, afterId, afterId, limit);
  return {
    customers: rows.map(row => ({
      id: row.id, displayName: row.display_name, phone: row.phone_display,
      createdAt: row.created_at,
      accountLinked: row.account_linked === 1,
      hasCredentials: row.has_credentials === 1,
      needsActivation: row.account_linked === 1 && row.has_credentials !== 1
    })),
    nextCursor: rows.length === limit ? rows.at(-1).id : null
  };
}

