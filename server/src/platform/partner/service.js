import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { lookupCatalogBarcode, resolveWholesalePrice } from '../catalog/service.js';
import { createOrder, OrderConflictError, OrderIdempotencyConflictError } from '../orders/service.js';
import { PARTNER_RETURN_BADGES, PARTNER_SOURCE_LABELS, partnerReturnBadgeLabel } from './badges.js';
import { assertApiKeyScope } from './keys.js';
import { exchangeWindowMsFor, partnerResponseWindowMsFor, readActiveOrderPlan } from '../orders/plan.js';

const ROUTABLE_ORDER_STATUSES = new Set(['submitted', 'under_review', 'needs_revalidation']);
const ROUTABLE_TREATMENT_STATUSES = new Set(['submitted', 'under_review', 'needs_info', 'quoted']);
const MAX = 9_223_372_036_854_775_807n;

import { PartnerError, requireApprovedPartner } from './errors.js';
import { enqueuePartnerWebhookEvent } from './webhooks.js';
export { PartnerError, requireApprovedPartner } from './errors.js';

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

export function transaction(db, work) {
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
    // Expiry comes from the approved order plan and counts from real reception
    // time, so a future-dated catalog price cannot extend the response window.
    const expiresAt = new Date(Date.now() + exchangeWindowMsFor(readActiveOrderPlan(db).plan)).toISOString();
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

function sourceLabel(sourceType) {
  return PARTNER_SOURCE_LABELS[sourceType] ?? sourceType;
}

function shapeInbound(db, id) {
  const row = db.prepare(`SELECT r.*, s.business_name AS senderBusinessName,
      substr(trim(COALESCE(s.address_text,'')),1,80) AS senderAreaText
    FROM partner_inbound_requests r
    LEFT JOIN entity_profiles s ON s.id=r.sender_partner_profile_id
    WHERE r.id=?`).get(id);
  if (!row) return null;
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceLabel: sourceLabel(row.source_type),
    sourceRef: row.source_ref,
    sourceBranchId: row.source_branch_id,
    sourceInternalId: row.source_internal_id,
    partnerProfileId: row.partner_profile_id,
    senderProfileId: row.sender_partner_profile_id,
    senderBusinessName: row.senderBusinessName,
    senderAreaText: row.senderAreaText,
    items: JSON.parse(row.items_json),
    currencyCode: row.currency_code,
    status: row.status,
    decisionReason: row.decision_reason,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    returnBadge: partnerReturnBadgeLabel(row.return_badge),
    returnBadgeCode: row.return_badge,
    reassignedAt: row.reassigned_at,
    reassignedTo: row.reassigned_to,
    createdAt: row.created_at,
    expiresAt: row.expires_at
  };
}

/** Only order line names/skus/units/quantities: never customer or contact details. */
function minimalOrderItems(db, { orderId, branchId }) {
  return db.prepare(`SELECT ol.product_name_snapshot AS name,ol.sku_snapshot AS sku,
      u.name AS unitName,CAST(ol.entered_quantity_numerator AS TEXT) AS quantityNumerator,
      CAST(ol.entered_quantity_denominator AS TEXT) AS quantityDenominator
    FROM order_lines ol
    JOIN product_units pu ON pu.id=ol.product_unit_id
    JOIN units u ON u.id=pu.unit_id
    WHERE ol.order_id=? AND ol.branch_id=? ORDER BY ol.line_no`)
    .all(orderId, branchId);
}

/**
 * Only the medicine name or priced catalog lines. Symptoms, allergies, chronic
 * conditions, patient notes and medical image attachments are never selected.
 */
function minimalTreatmentItems(db, { requestId }) {
  const row = db.prepare('SELECT medicine_name FROM treatment_requests WHERE id=?').get(requestId);
  const items = [];
  if (row?.medicine_name) items.push({ kind: 'medicine_name', name: row.medicine_name });
  const latest = db.prepare('SELECT MAX(quote_version) AS version FROM treatment_request_items WHERE request_id=?').get(requestId);
  if (latest?.version) {
    const lines = db.prepare(`SELECT product_name_snapshot AS name,sku_snapshot AS sku,
        CAST(quantity_numerator AS TEXT) AS quantityNumerator,
        CAST(quantity_denominator AS TEXT) AS quantityDenominator,
        CAST(unit_price_minor AS TEXT) AS unitPriceMinor,
        CAST(line_total_minor AS TEXT) AS lineTotalMinor,currency_code AS currencyCode
      FROM treatment_request_items WHERE request_id=? AND quote_version=? ORDER BY line_no`)
      .all(requestId, latest.version);
    for (const line of lines) items.push({ kind: 'price_book_line', ...line });
  }
  return items;
}

function systemActor(db, fallback) {
  const system = db.prepare("SELECT id FROM users WHERE id='system'").get();
  return system?.id ?? fallback;
}

function appendPartnerEvent(db, { sourceType, sourceId, branchId, eventType, note, event, actorUserId, now }) {
  const actor = systemActor(db, actorUserId);
  if (sourceType === 'customer_order') {
    db.prepare(`INSERT INTO order_events(id,order_id,branch_id,event_type,from_status,to_status,
      reason,event_json,actor_user_id,occurred_at) VALUES(?,?,?,?,NULL,NULL,?,?,?,?)`)
      .run(randomUUID(), sourceId, branchId, eventType, note, JSON.stringify(event ?? {}), actor, now);
  } else if (sourceType === 'treatment_request') {
    db.prepare(`INSERT INTO treatment_request_events(id,request_id,actor_user_id,event_type,note,occurred_at)
      VALUES(?,?,?,?,?,?)`)
      .run(randomUUID(), sourceId, actor, eventType, note, now);
  }
}

/** Same-transaction return to our internal pharmacist queue, preserving event order. */
function reassignToInternalQueue(db, { row, at, badgeCode, reason = null }) {
  const label = PARTNER_RETURN_BADGES[badgeCode];
  const table = row.source_type === 'customer_order' ? 'orders' : 'treatment_requests';
  // Only records still in the internal flow may be stamped with a return badge:
  // a badge on a closed order would send staff a false "return" signal. Closed
  // rows keep their routing marker untouched (it records history, not state).
  const openStatuses = row.source_type === 'customer_order'
    ? ['submitted', 'under_review', 'needs_revalidation']
    : ['submitted', 'needs_info', 'quoted', 'approved'];
  const updated = db.prepare(`UPDATE ${table}
    SET partner_routed_profile_id=NULL,partner_return_badge=?
    WHERE id=? AND branch_id=? AND status IN (${openStatuses.map(() => '?').join(',')})`)
    .run(badgeCode, row.source_internal_id, row.source_branch_id, ...openStatuses);
  if (updated.changes) {
    const createdBy = db.prepare(`SELECT created_by AS id FROM ${table} WHERE id=?`).get(row.source_internal_id)?.id;
    appendPartnerEvent(db, { sourceType: row.source_type,
      sourceId: row.source_internal_id, branchId: row.source_branch_id,
      actorUserId: row.decided_by ?? createdBy,
      eventType: 'partner_returned', note: row.source_type === 'customer_order'
        ? (reason ?? label) : (reason ? label + ': ' + reason : label),
      event: { inboxRequestId: row.id, partnerProfileId: row.partner_profile_id,
        returnBadge: badgeCode, returnBadgeLabel: label }, now: at });
    audit(db, { action: 'partner.inbound.reassigned', entityType: row.source_type,
      entityId: row.source_internal_id,
      before: { inboxRequestId: row.id, status: row.status, partnerProfileId: row.partner_profile_id },
      after: { status: row.status, returnBadge: badgeCode, returnBadgeLabel: label,
        reassignedTo: 'internal_pharmacist', reassignedAt: at, inboxRequestId: row.id },
      reason: reason ?? label, now: at });
  }
}

function expireInboxRows(db, { partnerProfileId = null, now }) {
  const at = iso(now);
  const rows = partnerProfileId === null
    ? db.prepare(`SELECT * FROM partner_inbound_requests
        WHERE status='pending' AND source_type IN ('customer_order','treatment_request')
          AND expires_at<=? ORDER BY expires_at,id`).all(at)
    : db.prepare(`SELECT * FROM partner_inbound_requests
        WHERE partner_profile_id=? AND status='pending' AND expires_at<=? ORDER BY expires_at,id`)
        .all(partnerProfileId, at);
  if (!rows.length) return 0;
  transaction(db, () => {
    for (const row of rows) {
      // Re-read status inside the transaction so a concurrent decision wins.
      const fresh = db.prepare("SELECT * FROM partner_inbound_requests WHERE id=? AND status='pending'").get(row.id);
      if (!fresh) continue;
      if (fresh.source_type === 'wholesale_exchange' || fresh.source_type === 'external_api') {
        db.prepare("UPDATE partner_inbound_requests SET status='expired', decided_at=? WHERE id=? AND status='pending'")
          .run(at, row.id);
      } else {
        db.prepare(`UPDATE partner_inbound_requests
          SET status='expired',decided_at=?,return_badge='partner_no_response',
              reassigned_at=?,reassigned_to='internal_pharmacist'
          WHERE id=? AND status='pending'`).run(at, at, row.id);
      }
      enqueuePartnerWebhookEvent(db, { partnerProfileId: fresh.partner_profile_id,
        eventType: 'inbound.expired', payload: { requestId: row.id, sourceType: fresh.source_type }, now: at });
      audit(db, { action: 'partner.inbound.expired', entityType: 'partner_inbound_request',
        entityId: row.id, before: { status: 'pending' },
        after: { status: 'expired', expiresAt: fresh.expires_at }, now: at });
      if (fresh.source_type !== 'wholesale_exchange' && fresh.source_type !== 'external_api') {
        reassignToInternalQueue(db, { row: fresh, at, badgeCode: 'partner_no_response',
          reason: PARTNER_RETURN_BADGES.partner_no_response });
      }
    }
  });
  return rows.length;
}

/** Lazy expiry: no background job; every inbox read or decision enforces expires_at. */
export function expireInboxForPartner(db, { partnerProfileId, now = new Date().toISOString() }) {
  return expireInboxRows(db, { partnerProfileId, now });
}

/** Lazy expiry for internal pharmacist queue reads, without a background worker. */
export function expireRoutedRequests(db, { now = new Date().toISOString() } = {}) {
  return expireInboxRows(db, { partnerProfileId: null, now });
}

/** Explicit patient consent is required before any external partner sharing. */
export function setTreatmentPartnerShareConsent(db, { userId, requestId, consent, now = new Date().toISOString() }) {
  const at = iso(now);
  if (typeof consent !== 'boolean') throw new TypeError('consent must be an explicit boolean.');
  return transaction(db, () => {
    const row = db.prepare(`SELECT tr.id,tr.customer_id,tr.status
      FROM treatment_requests tr
      JOIN customer_user_links cul ON cul.customer_id=tr.customer_id AND cul.revoked_at IS NULL
      WHERE tr.id=? AND cul.user_id=?`).get(requestId, userId);
    if (!row) throw new PartnerError('TREATMENT_REQUEST_NOT_FOUND', 404, 'طلب العلاج غير متاح لهذا الحساب.');
    db.prepare(`UPDATE treatment_requests SET partner_share_consent=?,partner_share_consent_at=? WHERE id=?`)
      .run(consent ? 1 : 0, consent ? at : null, row.id);
    const action = consent ? 'treatment_request.partner_consent.granted' : 'treatment_request.partner_consent.revoked';
    audit(db, { actorUserId: userId, action, entityType: 'treatment_request',
      entityId: row.id, after: { partnerShareConsent: consent, at }, now: at });
    return { requestId: row.id, partnerShareConsent: consent, partnerShareConsentAt: consent ? at : null };
  });
}

function assertApprovedRoutingPartner(db, partnerProfileId) {
  const id = text(partnerProfileId, 'partnerProfileId', 1, 64);
  const target = db.prepare(`SELECT id,business_name FROM entity_profiles
    WHERE id=? AND category_code='partner_pharmacist' AND status='approved'`).get(id);
  if (!target) {
    throw new PartnerError('TARGET_PARTNER_UNAVAILABLE', 404, 'الصيدلية الشريكة المطلوبة غير معتمدة أو غير متاحة.');
  }
  return target;
}

function assertRoutable(db, { sourceType, sourceId, sourceBranchId }) {
  const id = text(sourceId, 'sourceId', 1, 64);
  const branch = db.prepare('SELECT id FROM branches WHERE id=? AND is_active=1').get(text(sourceBranchId, 'sourceBranchId', 1, 64));
  if (!branch) throw new PartnerError('BRANCH_UNAVAILABLE', 404, 'الفرع غير متاح.');
  const table = sourceType === 'customer_order' ? 'orders' : 'treatment_requests';
  const row = db.prepare(`SELECT id,status FROM ${table} WHERE id=? AND branch_id=?`).get(id, branch.id);
  if (!row) throw new PartnerError('SOURCE_NOT_FOUND', 404, 'الطلب المطلوب غير متاح في هذا الفرع.');
  const allowed = sourceType === 'customer_order' ? ROUTABLE_ORDER_STATUSES : ROUTABLE_TREATMENT_STATUSES;
  if (!allowed.has(row.status)) {
    throw new PartnerError('SOURCE_NOT_ROUTABLE', 409, 'لا يمكن تحويل هذا الطلب إلى شريك في حالته الحالية.');
  }
  const active = db.prepare(`SELECT id FROM partner_inbound_requests
    WHERE source_type=? AND source_internal_id=? AND status IN ('pending','accepted')`)
    .get(sourceType, id);
  if (active) throw new PartnerError('ALREADY_ROUTED', 409, 'تم تحويل هذا الطلب إلى شريك مسبقاً.');
  return row;
}

function routeInternalRequest(db, {
  actorUserId, sourceType, sourceId, sourceBranchId, partnerProfileId,
  items, idempotencyKey, now
}) {
  const at = iso(now);
  assertPermission(db, { userId: actorUserId, permissionCode: 'partner_requests.route', branchId: sourceBranchId });
  const plan = readActiveOrderPlan(db).plan;
  // The plan may pause external routing entirely; the server refuses to route
  // even when a client still shows the action.
  if (plan.partnerRoutingEnabled !== true) {
    throw new PartnerError('PARTNER_ROUTING_DISABLED', 409,
      'توجيه الطلبات إلى الصيادلة الشركاء متوقف في خطة الطلبات المعتمدة.');
  }
  const target = assertApprovedRoutingPartner(db, partnerProfileId);
  const source = assertRoutable(db, { sourceType, sourceId, sourceBranchId });
  const sourceRef = sourceType === 'customer_order'
    ? db.prepare('SELECT order_number FROM orders WHERE id=? AND branch_id=?').get(sourceId, sourceBranchId)?.order_number ?? sourceId
    : 'TR-' + sourceId;
  if (!Array.isArray(items) || !items.length) {
    throw new PartnerError('MINIMAL_DISCLOSURE_REQUIRED', 409,
      'لا توجد بيانات دواء أو خطوط تسعير كافية للمشاركة مع الشريك دون كشف بيانات طبية.');
  }
  const expiresAt = new Date(Date.parse(at) + partnerResponseWindowMsFor(plan)).toISOString();
  return partnerCommandTx(db, {
    partnerProfileId: target.id, actorUserId, operation: 'partner.route.' + sourceType,
    idempotencyKey, request: { sourceType, sourceId, sourceBranchId, partnerProfileId: target.id }, now: at
  }, () => {
    assertRoutable(db, { sourceType, sourceId, sourceBranchId });
    const id = randomUUID();
    const currency = db.prepare('SELECT code FROM currencies WHERE is_base=1 AND is_active=1').get();
    if (!currency) throw new PartnerError('CURRENCY_UNAVAILABLE', 409, 'العملة الأساسية غير مفعّلة.');
    db.prepare(`INSERT INTO partner_inbound_requests
      (id,partner_profile_id,sender_partner_profile_id,source_type,source_ref,source_branch_id,
       source_internal_id,items_json,currency_code,status,created_at,expires_at)
      VALUES(?,?,NULL,?,?,?,?,?,?,'pending',?,?)`)
      .run(id, target.id, sourceType, sourceRef, sourceBranchId, sourceId, JSON.stringify(items), currency.code, at, expiresAt);
    appendPartnerEvent(db, { sourceType, sourceId, branchId: sourceBranchId,
      eventType: 'partner_routed', note: PARTNER_SOURCE_LABELS[sourceType],
      actorUserId, event: { inboxRequestId: id, partnerProfileId: target.id, expiresAt,
        sourceLabel: sourceLabel(sourceType) }, now: at });
    if (sourceType === 'customer_order') {
      db.prepare('UPDATE orders SET partner_routed_profile_id=?,partner_return_badge=NULL WHERE id=? AND branch_id=?')
        .run(target.id, sourceId, sourceBranchId);
    } else {
      db.prepare(`UPDATE treatment_requests SET partner_routed_profile_id=?,partner_return_badge=NULL
        WHERE id=? AND branch_id=?`).run(target.id, sourceId, sourceBranchId);
    }
    audit(db, { actorUserId, action: 'partner.' + sourceType + '.routed',
      entityType: sourceType, entityId: sourceId,
      before: { status: source.status },
      after: { inboxRequestId: id, partnerProfileId: target.id, expiresAt,
        sourceLabel: sourceLabel(sourceType), items }, now: at });
    return shapeInbound(db, id);
  });
}

/** Admin/staff routing of a customer order: only minimal line identity is disclosed. */
export function routeCustomerOrderToPartner(db, {
  actorUserId, branchId, orderId, partnerProfileId, idempotencyKey, now = new Date().toISOString()
}) {
  return routeInternalRequest(db, {
    actorUserId, sourceType: 'customer_order', sourceId: orderId, sourceBranchId: branchId,
    partnerProfileId,
    items: minimalOrderItems(db, { orderId, branchId }), idempotencyKey, now
  });
}

/**
 * Admin/staff routing of a treatment request. Requires an explicit patient
 * consent flag AND a persisted consent record; shares only the medicine name
 * or priced catalog lines, never symptoms, allergies, conditions or images.
 */
export function routeTreatmentRequestToPartner(db, {
  actorUserId, branchId, requestId, partnerProfileId, consentGranted,
  idempotencyKey, now = new Date().toISOString()
}) {
  const at = iso(now);
  if (consentGranted !== true) {
    throw new PartnerError('PATIENT_CONSENT_REQUIRED', 403,
      'يلزم موافقة صريحة من المريض قبل مشاركة طلب العلاج مع صيدلي شريك.');
  }
  const consent = db.prepare(`SELECT partner_share_consent,partner_share_consent_at
    FROM treatment_requests WHERE id=? AND branch_id=?`).get(requestId, branchId);
  if (!consent || consent.partner_share_consent !== 1 || !consent.partner_share_consent_at) {
    throw new PartnerError('PATIENT_CONSENT_REQUIRED', 403,
      'لم يمنح المريض موافقة صريحة على مشاركة هذا الطلب مع جهة خارجية.');
  }
  return routeInternalRequest(db, {
    actorUserId, sourceType: 'treatment_request', sourceId: requestId, sourceBranchId: branchId,
    partnerProfileId,
    items: minimalTreatmentItems(db, { requestId }), idempotencyKey, now: at
  });
}

/** Dashboard read: approved partners plus currently routable internal requests. */
export function listRoutingQueue(db, { branchId, limit = 50, now = new Date().toISOString() }) {
  const at = iso(now);
  expireRoutedRequests(db, { now: at });
  const limitValue = Number(limit);
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 || limitValue > 100) throw new RangeError('limit must be 1 to 100.');
  const branch = db.prepare('SELECT id FROM branches WHERE id=? AND is_active=1').get(branchId);
  if (!branch) throw new PartnerError('BRANCH_UNAVAILABLE', 404, 'الفرع غير متاح.');
  const partners = db.prepare(`SELECT id AS profileId,business_name AS businessName,
      substr(trim(COALESCE(address_text,'')),1,80) AS areaText
    FROM entity_profiles
    WHERE category_code='partner_pharmacist' AND status='approved'
    ORDER BY business_name,id`).all();
  const orders = db.prepare(`SELECT o.id,o.order_number AS orderNumber,o.status,o.submitted_at AS submittedAt,
      o.partner_return_badge AS returnBadgeCode,o.partner_routed_profile_id AS routedProfileId,
      (SELECT count(*) FROM order_lines ol WHERE ol.order_id=o.id) AS lineCount
    FROM orders o WHERE o.branch_id=? AND o.status IN ('submitted','under_review','needs_revalidation')
      AND NOT EXISTS(SELECT 1 FROM partner_inbound_requests r
        WHERE r.source_type='customer_order' AND r.source_internal_id=o.id
          AND r.status IN ('pending','accepted'))
    ORDER BY o.submitted_at DESC,o.id DESC LIMIT ?`).all(branch.id, limitValue)
    .map(({ returnBadgeCode, ...row }) => ({ ...row, sourceType: 'customer_order',
      sourceLabel: sourceLabel('customer_order'),
      partnerReturnBadge: partnerReturnBadgeLabel(returnBadgeCode) }));
  const treatments = db.prepare(`SELECT t.id,t.status,t.request_type AS requestType,t.medicine_name AS medicineName,
      t.created_at AS createdAt,t.partner_share_consent AS partnerShareConsent,
      t.partner_share_consent_at AS partnerShareConsentAt,
      t.partner_return_badge AS returnBadgeCode,t.partner_routed_profile_id AS routedProfileId
    FROM treatment_requests t
    WHERE t.branch_id=? AND t.status IN ('submitted','under_review','needs_info','quoted')
      AND NOT EXISTS(SELECT 1 FROM partner_inbound_requests r
        WHERE r.source_type='treatment_request' AND r.source_internal_id=t.id
          AND r.status IN ('pending','accepted'))
    ORDER BY t.created_at DESC,t.id DESC LIMIT ?`).all(branch.id, limitValue)
    .map(({ returnBadgeCode, ...row }) => ({ ...row, sourceType: 'treatment_request',
      sourceLabel: sourceLabel('treatment_request'),
      partnerShareConsent: row.partnerShareConsent === 1,
      partnerReturnBadge: partnerReturnBadgeLabel(returnBadgeCode) }));
  return { branchId: branch.id, partners, orders, treatments };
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

/** API-key view of a single unified-inbox row, strictly scoped to the key owner. */
export function shapeInboundApi(db, id) {
  const shaped = shapeInbound(db, id);
  if (!shaped) return null;
  const { senderBusinessName, senderAreaText, senderProfileId, decidedBy, returnBadge, ...safe } = shaped;
  return safe;
}

/** API-key decision with its own isolated idempotency namespace. */
export function decideInboundRequestByApiKey(db, {
  apiKey, profile, requestId, decision, reason = null, idempotencyKey,
  now = new Date().toISOString(), webhookDrain = null
}) {
  const at = iso(now);
  assertApiKeyScope(apiKey, 'inbound:decide');
  if (decision !== 'accept' && decision !== 'reject') throw new TypeError('decision must be accept or reject.');
  const cleanReason = decision === 'reject' ? text(reason, 'reason', 8, 500) : null;
  const key = text(idempotencyKey, 'idempotencyKey', 8, 128);
  const requestHash = createHash('sha256').update(JSON.stringify({
    requestId, decision, reason: cleanReason
  })).digest('hex');
  expireInboxForPartner(db, { partnerProfileId: profile.id, now: at });
  let expiredRequest = null;
  const result = transaction(db, () => {
    const existing = db.prepare(`SELECT request_hash,response_json,expires_at FROM partner_command_keys
      WHERE partner_profile_id=? AND actor_user_id IS NULL AND api_key_id=?
        AND operation=? AND idempotency_key=?`)
      .get(profile.id, apiKey.id, 'partner.api_key.decide', key);
    if (existing && existing.expires_at > at) {
      if (existing.request_hash !== requestHash) throw new OrderIdempotencyConflictError();
      if (existing.response_json) return JSON.parse(existing.response_json);
      throw new OrderConflictError('An earlier command with this key is still being completed.');
    }
    if (existing) db.prepare(`DELETE FROM partner_command_keys
      WHERE partner_profile_id=? AND actor_user_id IS NULL AND api_key_id=?
        AND operation=? AND idempotency_key=?`)
      .run(profile.id, apiKey.id, 'partner.api_key.decide', key);
    db.prepare(`INSERT INTO partner_command_keys
      (id,partner_profile_id,actor_user_id,api_key_id,operation,idempotency_key,request_hash,response_json,created_at,expires_at)
      VALUES(?,?,NULL,?,?,?,?,NULL,?,?)`)
      .run(randomUUID(), profile.id, apiKey.id, 'partner.api_key.decide', key, requestHash, at,
        new Date(Date.parse(at) + 30 * 86400000).toISOString());
    const row = db.prepare('SELECT * FROM partner_inbound_requests WHERE id=? AND partner_profile_id=?')
      .get(requestId, profile.id);
    if (!row) throw new PartnerError('INBOX_NOT_FOUND', 404, 'الطلب الوارد غير متاح لهذا الحساب.');
    if (row.status === 'expired') throw new PartnerError('REQUEST_EXPIRED', 409, 'انتهت مهلة الرد على هذا الطلب.');
    if (row.status !== 'pending') throw new PartnerError('DECISION_FINAL', 409, 'تم البت في هذا الطلب مسبقاً.');
    const next = decision === 'accept' ? 'accepted' : 'rejected';
    db.prepare(`UPDATE partner_inbound_requests
      SET status=?,decision_reason=?,decided_at=?,decided_by=NULL WHERE id=? AND status='pending'`)
      .run(next, cleanReason, at, row.id);
    appendAuditEvent(db, { actorUserId: null, action: 'partner.inbound.' + next,
      entityType: 'partner_inbound_request', entityId: row.id, before: { status: row.status },
      after: { status: next, decisionReason: cleanReason, apiKeyId: apiKey.id },
      reason: cleanReason, requestId: randomUUID(), occurredAt: at });
    const shaped = shapeInboundApi(db, row.id);
    db.prepare(`UPDATE partner_command_keys SET response_json=?
      WHERE partner_profile_id=? AND actor_user_id IS NULL AND api_key_id=?
        AND operation=? AND idempotency_key=?`)
      .run(JSON.stringify(shaped), profile.id, apiKey.id, 'partner.api_key.decide', key);
    if (next === 'expired') expiredRequest = shaped;
    return shaped;
  });
  if (webhookDrain) Promise.resolve(webhookDrain()).catch(() => {});
  return result;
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
    if (decision === 'reject' && row.source_type !== 'wholesale_exchange') {
      db.prepare(`UPDATE partner_inbound_requests
        SET status=?,decision_reason=?,decided_at=?,decided_by=?,
            return_badge='partner_rejected',reassigned_at=?,reassigned_to='internal_pharmacist'
        WHERE id=? AND status='pending'`)
        .run(next, requestHashReason, at, actorUserId, at, row.id);
    } else {
      db.prepare(`UPDATE partner_inbound_requests
        SET status=?,decision_reason=?,decided_at=?,decided_by=? WHERE id=? AND status='pending'`)
        .run(next, requestHashReason, at, actorUserId, row.id);
    }
    audit(db, { actorUserId, action: 'partner.inbound.' + next, entityType: 'partner_inbound_request',
      entityId: row.id, before: { status: row.status },
      after: { status: next, decisionReason: requestHashReason }, reason: requestHashReason, now: at });
    if (decision === 'reject' && row.source_type !== 'wholesale_exchange') {
      reassignToInternalQueue(db, { row, at, badgeCode: 'partner_rejected', reason: requestHashReason });
    }
    return shapeInbound(db, row.id);
  });
}
