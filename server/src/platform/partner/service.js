import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { lookupCatalogBarcode, resolveWholesalePrice } from '../catalog/service.js';
import { createOrder, OrderConflictError, OrderIdempotencyConflictError } from '../orders/service.js';

const EXCHANGE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX = 9_223_372_036_854_775_807n;

export class PartnerError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'PartnerError';
    this.code = code;
    this.status = status;
  }
}

function iso(value, name = 'timestamp') {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value) throw new TypeError(name + ' must be normalized UTC ISO-8601.');
  return value;
}
function text(value, name, min, max) {
  if (typeof value !== 'string') throw new TypeError(name + ' is required.');
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw new TypeError(name + ` must be ${min} to ${max} characters.`);
  return trimmed;
}
function positive(value, name) {
  const n = typeof value === 'bigint' ? value :
    (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) :
      (typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : 0n));
  if (n <= 0n || n > MAX) throw new RangeError(name + ' must be a positive SQLite integer.');
  return n;
}
function nonNegative(value, name) {
  const n = typeof value === 'bigint' ? value :
    (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) :
      (typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : -1n));
  if (n < 0n || n > MAX) throw new RangeError(name + ' must be a non-negative SQLite integer.');
  return n;
}
function key(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    throw new TypeError('Idempotency-Key between 8 and 128 characters is required.');
  }
  return value;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
function hash(value) { return createHash('sha256').update(JSON.stringify(canonical(value ?? {}))).digest('hex'); }

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function partnerCommandTx(db, { partnerProfileId, actorUserId, operation, idempotencyKey, request, now }, work) {
  const commandKey = key(idempotencyKey), requestHash = hash(request);
  return transaction(db, () => {
    const existing = db.prepare(`SELECT request_hash,response_json,expires_at FROM partner_command_keys
      WHERE partner_profile_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?`)
      .get(partnerProfileId, actorUserId, operation, commandKey);
    if (existing && existing.expires_at > now) {
      if (existing.request_hash !== requestHash) throw new OrderIdempotencyConflictError();
      if (existing.response_json) return JSON.parse(existing.response_json);
      throw new OrderConflictError('An earlier command with this key is still being completed.');
    }
    if (existing) db.prepare(`DELETE FROM partner_command_keys
      WHERE partner_profile_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?`)
      .run(partnerProfileId, actorUserId, operation, commandKey);
    db.prepare(`INSERT INTO partner_command_keys
      (id,partner_profile_id,actor_user_id,operation,idempotency_key,request_hash,response_json,created_at,expires_at)
      VALUES(?,?,?,?,?,?,NULL,?,?)`)
      .run(randomUUID(), partnerProfileId, actorUserId, operation, commandKey, requestHash, now,
        new Date(Date.parse(now) + 30 * 86400000).toISOString());
    const result = work();
    db.prepare(`UPDATE partner_command_keys SET response_json=?
      WHERE partner_profile_id=? AND actor_user_id=? AND operation=? AND idempotency_key=?`)
      .run(JSON.stringify(result), partnerProfileId, actorUserId, operation, commandKey);
    return result;
  });
}

function audit(db, { actorUserId = null, action, entityType, entityId, before = null, after = null, reason = null, now }) {
  appendAuditEvent(db, { actorUserId, action, entityType, entityId, before, after, reason,
    requestId: randomUUID(), occurredAt: now });
}

export function requireApprovedPartner(db, userId) {
  const row = db.prepare(`SELECT p.*, u.phone AS user_phone, u.email AS user_email,
      u.display_name AS owner_name, u.is_active AS user_active
    FROM entity_profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=?`).get(userId);
  if (!row || row.user_active !== 1 || row.status !== 'approved' || row.category_code !== 'partner_pharmacist') {
    throw new PartnerError('PARTNER_NOT_APPROVED', 403, 'حساب الصيدلي الشريك غير معتمد أو غير متاح.');
  }
  return row;
}

/** Approved partners only: business name and short area, nothing else. */
export function partnerDirectory(db, { profileId }) {
  return db.prepare(`SELECT id AS profileId, business_name AS businessName,
      substr(trim(COALESCE(address_text,'')),1,80) AS areaText
    FROM entity_profiles
    WHERE category_code='partner_pharmacist' AND status='approved' AND id<>?
    ORDER BY business_name, id`).all(profileId);
}

/** Wholesale catalog: only items with an active wholesale price, never retail prices or stock balances. */
export function partnerWholesaleCatalog(db, { currencyCode = 'YER', search = '', limit = 50 } = {}) {
  const limitValue = Number(limit);
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 || limitValue > 100) throw new RangeError('limit must be 1 to 100.');
  const at = new Date().toISOString();
  const term = typeof search === 'string' ? search.trim().slice(0, 100) : '';
  const rows = db.prepare(`SELECT p.id AS productId,p.sku,p.name,p.requires_prescription AS requiresPrescription,
      pu.id AS productUnitId,u.name AS unitName,CAST(wp.amount_minor AS TEXT) AS amountMinor,
      wp.currency_code AS currencyCode
    FROM wholesale_prices wp
    JOIN products p ON p.id=wp.product_id AND p.is_active=1
    JOIN product_units pu ON pu.id=wp.product_unit_id AND pu.product_id=p.id
      AND pu.valid_to IS NULL AND pu.can_sell=1
    JOIN units u ON u.id=pu.unit_id AND u.is_active=1
    WHERE wp.currency_code=? AND wp.valid_from<=? AND (wp.valid_to IS NULL OR wp.valid_to>?)
      AND (?='' OR instr(lower(p.name||' '||p.sku),lower(?))>0)
    ORDER BY p.name,p.sku LIMIT ?`).all(currencyCode, at, at, term, term, limitValue);
  const barcodes = db.prepare(`SELECT product_unit_id AS productUnitId,code FROM barcodes
    WHERE product_id=? AND is_active=1 AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)
    ORDER BY is_primary DESC,code LIMIT 1`);
  return rows.map(row => ({
    ...row,
    requiresPrescription: row.requiresPrescription === 1,
    barcode: barcodes.get(row.productId, at, at)?.code ?? null
  }));
}

function ensurePartnerCustomer(db, { profileId, branchId, actorUserId, now }) {
  const existing = db.prepare('SELECT customer_id FROM partner_customers WHERE partner_profile_id=? AND branch_id=?')
    .get(profileId, branchId);
  if (existing) return existing.customer_id;
  const profile = db.prepare(`SELECT p.business_name,p.contact_phone,p.contact_phone AS profile_phone,u.phone,u.email
    FROM entity_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=?`).get(profileId);
  if (!profile) throw new PartnerError('PARTNER_NOT_APPROVED', 403, 'حساب الصيدلي الشريك غير متاح.');
  const phone = typeof profile.contact_phone === 'string' && profile.contact_phone.trim()
    ? profile.contact_phone.trim() : typeof profile.user_phone === 'string' ? profile.user_phone.trim() : '';
  if (!phone) throw new PartnerError('PARTNER_PHONE_REQUIRED', 409, 'لا يوجد هاتف موثّق لحساب الشريك.');
  const customerId = randomUUID();
  return transaction(db, () => {
    db.prepare(`INSERT INTO customers(id,display_name,phone_display,phone_normalized,email,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`)
      .run(customerId, profile.business_name, phone, phone,
        String(profile.user_email ?? '') || null, actorUserId, now, now);
    db.prepare(`INSERT INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by)
      VALUES(?,?,?,?)`).run(customerId, branchId, now, actorUserId);
    db.prepare(`INSERT INTO partner_customers(partner_profile_id,branch_id,customer_id,created_at)
      VALUES(?,?,?,?)`).run(profileId, branchId, customerId, now);
    audit(db, { actorUserId, action: 'partner.customer.linked', entityType: 'partner_customer',
      entityId: customerId, after: { partnerProfileId: profileId, branchId }, now });
    return customerId;
  });
}

/** Partner -> our warehouse: an ordinary order with frozen wholesale prices. */
export function createWholesalePurchase(db, {
  actorUserId, branchId, profile, lines, deliveryNotes = null, idempotencyKey, now = new Date().toISOString()
}) {
  const at = iso(now);
  if (!Array.isArray(lines) || !lines.length || lines.length > 100) {
    throw new TypeError('Between 1 and 100 order lines are required.');
  }
  const currency = db.prepare('SELECT code FROM currencies WHERE is_base=1 AND is_active=1').get();
  if (!currency) throw new PartnerError('CURRENCY_UNAVAILABLE', 409, 'العملة الأساسية غير مفعّلة.');
  const normalizedLines = [];
  const frozenLinePrices = new Map();
  for (const line of lines) {
    let productId = null, productUnitId = null, barcode = null;
    if (line.barcode !== undefined && line.barcode !== null && line.barcode !== '') {
      const match = lookupCatalogBarcode(db, { code: String(line.barcode), at });
      if (!match) throw new PartnerError('ITEM_UNMAPPED', 400, 'الباركود غير مطابق لصنف نشط لدينا: ' + String(line.barcode));
      productId = match.product.id;
      productUnitId = match.productUnit.id;
      barcode = match.code;
    } else {
      productUnitId = text(line.productUnitId, 'productUnitId', 1, 64);
    }
    const unit = db.prepare(`SELECT pu.product_id AS productId,pu.id AS productUnitId,p.is_active AS productActive,
        pu.can_sell AS canSell,pu.valid_from AS validFrom,pu.valid_to AS validTo,
        u.is_active AS unitActive
      FROM product_units pu JOIN products p ON p.id=pu.product_id JOIN units u ON u.id=pu.unit_id
      WHERE pu.id=?`).get(productUnitId);
    if (!unit || unit.productActive !== 1 || unit.canSell !== 1 || unit.unitActive !== 1 ||
        unit.validFrom > at || (unit.validTo !== null && unit.validTo <= at)) {
      throw new PartnerError('ITEM_UNAVAILABLE', 409, 'أحد الأصناف غير متاح للشراء بالجملة.');
    }
    if (productId && productId !== unit.productId) throw new PartnerError('ITEM_UNMAPPED', 400, 'الباركود لا يطابق وحدة الصنف.');
    const price = resolveWholesalePrice(db, {
      productId: unit.productId, productUnitId, currencyCode: currency.code, at
    });
    if (!price) throw new PartnerError('WHOLESALE_PRICE_UNAVAILABLE', 409, 'لا يوجد سعر جملة سارٍ لأحد الأصناف المطلوبة.');
    normalizedLines.push({
      productId: unit.productId, productUnitId,
      quantityNumerator: positive(line.quantityNumerator, 'quantityNumerator').toString(),
      quantityDenominator: positive(line.quantityDenominator ?? 1, 'quantityDenominator').toString()
    });
    frozenLinePrices.set(unit.productId + ':' + productUnitId, {
      amountMinor: price.amountMinor, source: 'global'
    });
  }
  const customerId = ensurePartnerCustomer(db, { profileId: profile.id, branchId, actorUserId: actorUserId, now: at });
  const reference = 'partner:' + profile.id.slice(0, 36) + ':' + key(idempotencyKey).slice(0, 60);
  return createOrder(db, {
    actorUserId, branchId, channel: 'api', customerId, deliveryMethod: 'pickup',
    currencyCode: currency.code, contactName: profile.business_name,
    contactPhone: profile.contact_phone || profile.user_phone,
    deliveryNotes: text(deliveryNotes ?? 'طلب شراء جملة من صيدلية شريكة', 'deliveryNotes', 1, 500),
    externalReference: reference, lines: normalizedLines, partnerProfileId: profile.id,
    frozenLinePrices, idempotencyKey, now: at
  });
}

function resolveExchangeItem(db, line, at) {
  let productId = null, productUnitId = null, barcode = null;
  if (line.barcode !== undefined && line.barcode !== null && line.barcode !== '') {
    const match = lookupCatalogBarcode(db, { code: String(line.barcode), at });
    if (!match) throw new PartnerError('ITEM_UNMAPPED', 400, 'الباركود غير مطابق لصنف نشط لدينا: ' + String(line.barcode));
    productId = match.product.id;
    productUnitId = match.productUnit.id;
    barcode = match.code;
  } else {
    productUnitId = text(line.productUnitId, 'productUnitId', 1, 64);
  }
  const unit = db.prepare(`SELECT pu.product_id AS productId,pu.id AS productUnitId,p.sku,p.name,
      u.name AS unitName,p.is_active AS productActive,pu.can_sell AS canSell,
      pu.valid_from AS validFrom,pu.valid_to AS validTo,u.is_active AS unitActive
    FROM product_units pu JOIN products p ON p.id=pu.product_id JOIN units u ON u.id=pu.unit_id
    WHERE pu.id=?`).get(productUnitId);
  if (!unit || unit.productActive !== 1 || unit.canSell !== 1 || unit.unitActive !== 1 ||
      unit.validFrom > at || (unit.validTo !== null && unit.validTo <= at)) {
    throw new PartnerError('ITEM_UNAVAILABLE', 409, 'أحد الأصناف غير متاح للتبادل.');
  }
  if (productId && productId !== unit.productId) throw new PartnerError('ITEM_UNMAPPED', 400, 'الباركود لا يطابق وحدة الصنف.');
  const quantityNumerator = positive(line.quantityNumerator, 'quantityNumerator');
  const quantityDenominator = positive(line.quantityDenominator ?? 1, 'quantityDenominator');
  const unitPriceMinor = nonNegative(line.unitPriceMinor, 'unitPriceMinor');
  const lineTotalMinor = (unitPriceMinor * quantityNumerator + quantityDenominator / 2n) / quantityDenominator;
  if (lineTotalMinor > MAX) throw new RangeError('line total exceeds SQLite integer range.');
  return {
    productId: unit.productId, productUnitId, sku: unit.sku, name: unit.name,
    unitName: unit.unitName, barcode,
    quantityNumerator: quantityNumerator.toString(), quantityDenominator: quantityDenominator.toString(),
    unitPriceMinor: unitPriceMinor.toString(), lineTotalMinor: lineTotalMinor.toString()
  };
}

/** Partner A -> partner B: inbound request only, never touches our warehouse stock. */
export function createExchangeRequest(db, {
  actorUserId, profile, targetProfileId, lines, currencyCode = 'YER', note = null,
  idempotencyKey, now = new Date().toISOString()
}) {
  const at = iso(now);
  const targetId = text(targetProfileId, 'targetProfileId', 1, 64);
  const target = db.prepare(`SELECT id,business_name,address_text FROM entity_profiles
    WHERE id=? AND category_code='partner_pharmacist' AND status='approved'`).get(targetId);
  if (!target || target.id === profile.id) {
    throw new PartnerError('TARGET_PARTNER_UNAVAILABLE', 404, 'الصيدلية الشريكة المطلوبة غير معتمدة أو غير متاحة.');
  }
  const currency = db.prepare('SELECT code FROM currencies WHERE code=? AND is_active=1').get(currencyCode);
  if (!currency) throw new PartnerError('CURRENCY_UNAVAILABLE', 400, 'العملة غير مفعّلة.');
  if (!Array.isArray(lines) || !lines.length || lines.length > 50) {
    throw new TypeError('Between 1 and 50 exchange lines are required.');
  }
  const items = lines.map(line => resolveExchangeItem(db, line, at));
  const request = { targetProfileId: target.id, currencyCode: currency.code,
    note: note === null ? null : text(note, 'note', 1, 500), items };
  return partnerCommandTx(db, {
    partnerProfileId: profile.id, actorUserId, operation: 'partner.exchange.create',
    idempotencyKey, request, now: at
  }, () => {
    const id = randomUUID();
    // Expiry is 24h from real reception time so a future-dated catalog price
    // cannot extend the response window while requests are still fresh.
    const expiresAt = new Date(Date.now() + EXCHANGE_TTL_MS).toISOString();
    db.prepare(`INSERT INTO partner_inbound_requests
      (id,partner_profile_id,sender_partner_profile_id,source_type,items_json,currency_code,
       status,created_at,expires_at)
      VALUES(?,?,?,'wholesale_exchange',?,?,'pending',?,?)`)
      .run(id, target.id, profile.id, JSON.stringify(items), currency.code, at, expiresAt);
    audit(db, { actorUserId, action: 'partner.exchange.created', entityType: 'partner_inbound_request',
      entityId: id, after: { senderProfileId: profile.id, partnerProfileId: target.id, expiresAt }, now: at });
    return shapeInbound(db, id);
  });
}

function shapeInbound(db, id) {
  const row = db.prepare(`SELECT r.*, s.business_name AS senderBusinessName,
      substr(trim(COALESCE(s.address_text,'')),1,80) AS senderAreaText
    FROM partner_inbound_requests r JOIN entity_profiles s ON s.id=r.sender_partner_profile_id
    WHERE r.id=?`).get(id);
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceLabel: 'تبادل مع صيدلية شريكة',
    partnerProfileId: row.partner_profile_id,
    senderProfileId: row.sender_partner_profile_id,
    senderBusinessName: row.senderBusinessName,
    senderAreaText: row.senderAreaText,
    items: JSON.parse(row.items_json),
    currencyCode: row.currency_code,
    status: row.status,
    decisionReason: row.decision_reason,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    expiresAt: row.expires_at
  };
}

/** Lazy expiry: no background job; every inbox read or decision enforces expires_at. */
export function expireInboxForPartner(db, { partnerProfileId, now = new Date().toISOString() }) {
  const at = iso(now);
  const rows = db.prepare("SELECT id FROM partner_inbound_requests WHERE partner_profile_id=? AND status='pending' AND expires_at<=?")
    .all(partnerProfileId, at);
  if (!rows.length) return 0;
  transaction(db, () => {
    for (const row of rows) {
      db.prepare("UPDATE partner_inbound_requests SET status='expired', decided_at=? WHERE id=? AND status='pending'")
        .run(at, row.id);
      audit(db, { action: 'partner.inbound.expired', entityType: 'partner_inbound_request',
        entityId: row.id, after: { status: 'expired' }, now: at });
    }
  });
  return rows.length;
}

export function listInbox(db, { profile, status = 'pending', limit = 50, now = new Date().toISOString() }) {
  const at = iso(now);
  const filter = ['pending', 'accepted', 'rejected', 'expired', 'all'].includes(status) ? status : null;
  if (!filter) throw new TypeError('Invalid inbox status filter.');
  const limitValue = Number(limit);
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 || limitValue > 100) throw new RangeError('limit must be 1 to 100.');
  expireInboxForPartner(db, { partnerProfileId: profile.id, now: at });
  const rows = db.prepare(`SELECT r.id FROM partner_inbound_requests r
    WHERE r.partner_profile_id=? AND (?='all' OR r.status=?)
    ORDER BY r.created_at DESC,r.id DESC LIMIT ?`).all(profile.id, filter, filter, limitValue);
  const countsRows = db.prepare('SELECT status,count(*) AS n FROM partner_inbound_requests WHERE partner_profile_id=? GROUP BY status')
    .all(profile.id);
  const counts = { pending: 0, accepted: 0, rejected: 0, expired: 0 };
  for (const row of countsRows) counts[row.status] = row.n;
  return { rows: rows.map(row => shapeInbound(db, row.id)), counts };
}

export function listOwnActivity(db, { profile, limit = 50, now = new Date().toISOString() }) {
  const at = iso(now);
  expireInboxForPartner(db, { partnerProfileId: profile.id, now: at });
  const limitValue = Number(limit);
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 || limitValue > 100) throw new RangeError('limit must be 1 to 100.');
  const purchases = db.prepare(`SELECT id,order_number AS orderNumber,status,currency_code AS currencyCode,
      submitted_at AS submittedAt FROM orders WHERE partner_profile_id=?
      ORDER BY submitted_at DESC,id DESC LIMIT ?`).all(profile.id, limitValue)
    .map(row => ({ ...row, kind: 'wholesale_purchase' }));
  const exchanges = db.prepare(`SELECT r.id,r.status,r.decision_reason AS decisionReason,
      r.currency_code AS currencyCode,r.items_json AS itemsJson,r.created_at AS createdAt,r.expires_at AS expiresAt,
      p.business_name AS targetBusinessName,
      substr(trim(COALESCE(p.address_text,'')),1,80) AS targetAreaText
    FROM partner_inbound_requests r JOIN entity_profiles p ON p.id=r.partner_profile_id
    WHERE r.sender_partner_profile_id=?
    ORDER BY r.created_at DESC,r.id DESC LIMIT ?`).all(profile.id, limitValue)
    .map(row => ({ kind: 'exchange_outbound', id: row.id, status: row.status,
      decisionReason: row.decisionReason, currencyCode: row.currencyCode,
      items: JSON.parse(row.itemsJson), createdAt: row.createdAt, expiresAt: row.expiresAt,
      targetBusinessName: row.targetBusinessName, targetAreaText: row.targetAreaText }));
  return { purchases, exchanges };
}

/** Single decision for the unified inbox: accept or reject with a reason. */
export function decideInboundRequest(db, {
  actorUserId, profile, requestId, decision, reason = null, idempotencyKey,
  now = new Date().toISOString()
}) {
  const at = iso(now);
  if (decision !== 'accept' && decision !== 'reject') throw new TypeError('decision must be accept or reject.');
  const requestHashReason = decision === 'reject' ? text(reason, 'reason', 8, 500) : null;
  const request = { requestId, decision, reason: requestHashReason };
  expireInboxForPartner(db, { partnerProfileId: profile.id, now: at });
  return partnerCommandTx(db, {
    partnerProfileId: profile.id, actorUserId, operation: 'partner.inbound.decide',
    idempotencyKey, request, now: at
  }, () => {
    const row = db.prepare('SELECT * FROM partner_inbound_requests WHERE id=? AND partner_profile_id=?')
      .get(requestId, profile.id);
    if (!row) throw new PartnerError('INBOX_NOT_FOUND', 404, 'الطلب الوارد غير متاح لهذا الحساب.');
    if (row.status === 'expired') throw new PartnerError('REQUEST_EXPIRED', 409, 'انتهت مهلة الرد على هذا الطلب.');
    if (row.status !== 'pending') throw new PartnerError('DECISION_FINAL', 409, 'تم البت في هذا الطلب مسبقاً.');
    const next = decision === 'accept' ? 'accepted' : 'rejected';
    // Exchange acceptance is an agreement/supply record between two partners:
    // no order in our warehouse, no FEFO reservation, no stock deduction.
    db.prepare(`UPDATE partner_inbound_requests
      SET status=?,decision_reason=?,decided_at=?,decided_by=? WHERE id=? AND status='pending'`)
      .run(next, requestHashReason, at, actorUserId, row.id);
    audit(db, { actorUserId, action: 'partner.inbound.' + next, entityType: 'partner_inbound_request',
      entityId: row.id, before: { status: row.status },
      after: { status: next, decisionReason: requestHashReason }, reason: requestHashReason, now: at });
    return shapeInbound(db, row.id);
  });
}
