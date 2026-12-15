import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { getCategory, getEntityProfileForUser, EntityPlatformError } from './service.js';

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function nowIso(now) {
  if (typeof now === 'string' && now.trim()) return now;
  return new Date(now ?? Date.now()).toISOString();
}

const KINDS = new Set(['offer', 'service', 'package']);

function requireApprovedEntity(db, profileId) {
  const row = db.prepare(`SELECT p.*, c.auto_publish_offers FROM entity_profiles p
    JOIN entity_categories c ON c.code = p.category_code WHERE p.id = ?`).get(profileId);
  if (!row) throw new EntityPlatformError('PROFILE_NOT_FOUND', 'the entity profile does not exist.');
  if (row.status !== 'approved') throw new EntityPlatformError('PROFILE_NOT_APPROVED', 'the entity profile must be approved first.');
  return row;
}

function cleanMoney(value, name) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? Math.round(value) : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000_000) {
    throw new EntityPlatformError('INVALID_OFFER', `${name} is not a valid integer amount.`);
  }
  return n;
}

function cleanDiscount(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new EntityPlatformError('INVALID_OFFER', 'discountPercent must be an integer between 1 and 100.');
  return n;
}

function cleanDate(value, name, required) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new EntityPlatformError('INVALID_OFFER', `${name} is required.`);
    return null;
  }
  if (typeof value !== 'string') throw new EntityPlatformError('INVALID_OFFER', `${name} must be an ISO date string.`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new EntityPlatformError('INVALID_OFFER', `${name} must be a valid date.`);
  return new Date(ms).toISOString();
}

function cleanKind(value) {
  if (value === undefined || value === null || value === '') return 'offer';
  const kind = String(value).trim();
  if (!KINDS.has(kind)) throw new EntityPlatformError('INVALID_OFFER', 'kind must be offer, service or package.');
  return kind;
}

function cleanTargets(value, db) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new EntityPlatformError('INVALID_OFFER', 'targetCategories must be an array.');
  const seen = new Set();
  for (const entry of value) {
    const code = typeof entry === 'string' ? entry.trim() : '';
    if (!code || code.length > 32) throw new EntityPlatformError('INVALID_OFFER', 'targetCategories entries are invalid.');
    if (seen.has(code)) continue;
    const category = db.prepare('SELECT code FROM entity_categories WHERE code = ? AND is_active = 1').get(code);
    if (!category) throw new EntityPlatformError('INVALID_OFFER', `unknown or inactive target category "${code}".`);
    seen.add(code);
  }
  return [...seen];
}

function offerJson(row, extra = {}) {
  return {
    offerId: row.id,
    entityId: row.entity_id,
    title: row.title,
    description: row.description,
    kind: row.kind,
    priceMinor: row.price_minor === null || row.price_minor === undefined ? null : Number(row.price_minor),
    currencyCode: row.currency_code,
    discountPercent: row.discount_percent === null || row.discount_percent === undefined ? null : Number(row.discount_percent),
    targetCategories: safeParseArray(row.target_categories),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    pausedFrom: row.paused_from,
    isFeatured: row.is_featured === 1,
    displayOrder: row.display_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    ...extra
  };
}

function safeParseArray(text) {
  try { const parsed = JSON.parse(text ?? '[]'); return Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string') : []; }
  catch { return []; }
}

function safeParseString(text) {
  try { return text == null ? null : String(text); } catch { return null; }
}

function ensureDates(startsAt, endsAt) {
  if (endsAt && endsAt < startsAt) throw new EntityPlatformError('INVALID_OFFER', 'endsAt must be on or after startsAt.');
}

export function createOffer(db, {
  profileId, title, description = '', kind = 'offer', priceMinor = null, discountPercent = null,
  currencyCode = 'YER', targetCategories = [], startsAt, endsAt = null,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!profileId) throw new EntityPlatformError('PROFILE_NOT_FOUND', 'profileId is required.');
  const nowIso_ = nowIso(now);
  const cleanTitle = String(title ?? '').trim();
  if (cleanTitle.length < 2 || cleanTitle.length > 160) throw new EntityPlatformError('INVALID_OFFER', 'title must be between 2 and 160 characters.');
  const cleanDescription = String(description ?? '').trim().slice(0, 1000);
  const cleanCurrency = String(currencyCode ?? 'YER').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(cleanCurrency)) throw new EntityPlatformError('INVALID_OFFER', 'currencyCode must be a 3-letter code.');
  const cleanKindValue = cleanKind(kind);
  const cleanPrice = cleanMoney(priceMinor, 'priceMinor');
  const normalizedDiscount = cleanDiscount(discountPercent);
  if (cleanPrice === null && normalizedDiscount === null) throw new EntityPlatformError('INVALID_OFFER', 'an offer needs a price or a discount.');
  const cleanStarts = cleanDate(startsAt, 'startsAt', true);
  const cleanEnds = cleanDate(endsAt, 'endsAt', false);
  ensureDates(cleanStarts, cleanEnds);
  const normalizedTargets = cleanTargets(targetCategories, db);

  return transaction(db, () => {
    const entity = requireApprovedEntity(db, profileId);
    const autoPublish = entity.auto_publish_offers === 1;
    const status = autoPublish ? 'published' : 'pending_review';
    const offerId = randomUUID();
    db.prepare(`INSERT INTO entity_offers(id, entity_id, title, description, kind, price_minor, currency_code, discount_percent, target_categories, starts_at, ends_at, status, is_featured, display_order, created_at, updated_at, created_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0,?,?,?)`)
      .run(offerId, profileId, cleanTitle, cleanDescription, cleanKindValue, cleanPrice, cleanCurrency, normalizedDiscount,
        JSON.stringify(normalizedTargets), cleanStarts, cleanEnds, status, nowIso_, nowIso_, entity.user_id);
    appendAuditEvent(db, {
      actorUserId: entity.user_id, action: 'entity.offer.created', entityType: 'entity_offer', entityId: offerId,
      after: { profileId, title: cleanTitle, status, kind: cleanKindValue },
      requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}

export function updateOffer(db, { profileId, offerId, patch, requestId = randomUUID(), now = new Date().toISOString() }) {
  if (!offerId || !patch || typeof patch !== 'object') throw new EntityPlatformError('INVALID_OFFER', 'offerId and patch are required.');
  const nowIso_ = nowIso(now);
  return transaction(db, () => {
    const existing = db.prepare('SELECT * FROM entity_offers WHERE id = ? AND entity_id = ?').get(offerId, profileId);
    if (!existing) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    if (existing.status === 'rejected') throw new EntityPlatformError('OFFER_REJECTED', 'a rejected offer cannot be edited; recreate it instead.');
    const entity = requireApprovedEntity(db, profileId);

    const title = patch.title === undefined ? existing.title : String(patch.title ?? '').trim();
    if (title.length < 2 || title.length > 160) throw new EntityPlatformError('INVALID_OFFER', 'title must be between 2 and 160 characters.');
    const description = patch.description === undefined ? existing.description : String(patch.description ?? '').trim().slice(0, 1000);
    const kind = patch.kind === undefined ? existing.kind : cleanKind(patch.kind);
    const currencyCode = patch.currencyCode === undefined ? existing.currency_code : String(patch.currencyCode ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) throw new EntityPlatformError('INVALID_OFFER', 'currencyCode must be a 3-letter code.');
    const priceMinor = patch.priceMinor === undefined ? existing.price_minor : cleanMoney(patch.priceMinor, 'priceMinor');
    const discountPercent = patch.discountPercent === undefined ? existing.discount_percent : cleanDiscount(patch.discountPercent);
    if (priceMinor === null && discountPercent === null) throw new EntityPlatformError('INVALID_OFFER', 'an offer needs a price or a discount.');
    const startsAt = patch.startsAt === undefined ? existing.starts_at : cleanDate(patch.startsAt, 'startsAt', true);
    const endsAt = patch.endsAt === undefined ? existing.ends_at : cleanDate(patch.endsAt, 'endsAt', false);
    ensureDates(startsAt, endsAt);
    const targetCategories = patch.targetCategories === undefined ? safeParseArray(existing.target_categories) : cleanTargets(patch.targetCategories, db);

    db.prepare(`UPDATE entity_offers SET title=?, description=?, kind=?, price_minor=?, currency_code=?, discount_percent=?, starts_at=?, ends_at=?, target_categories=?, updated_at=? WHERE id=?`)
      .run(title, description, kind, priceMinor, currencyCode, discountPercent, startsAt, endsAt, JSON.stringify(targetCategories), nowIso_, offerId);
    appendAuditEvent(db, {
      actorUserId: entity.user_id, action: 'entity.offer.updated', entityType: 'entity_offer', entityId: offerId,
      before: { title: existing.title, status: existing.status },
      after: { title, status: existing.status },
      requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}

export function setOfferPaused(db, { profileId, offerId, action, now = new Date().toISOString(), requestId = randomUUID() }) {
  if (!['pause', 'resume'].includes(action)) throw new EntityPlatformError('INVALID_OFFER', 'action must be pause or resume.');
  const nowIso_ = nowIso(now);
  return transaction(db, () => {
    const existing = db.prepare('SELECT * FROM entity_offers WHERE id = ? AND entity_id = ?').get(offerId, profileId);
    if (!existing) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    const entity = requireApprovedEntity(db, profileId);
    if (action === 'pause') {
      if (!['pending_review', 'published'].includes(existing.status)) {
        throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only reviewable or published offers can be paused.');
      }
      db.prepare(`UPDATE entity_offers SET status = 'paused', paused_from = ?, updated_at = ? WHERE id = ?`)
        .run(existing.status, nowIso_, offerId);
    } else {
      if (existing.status !== 'paused') throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only paused offers can be resumed.');
      const restored = existing.paused_from === 'published' ? 'published' : 'pending_review';
      db.prepare(`UPDATE entity_offers SET status = ?, paused_from = NULL, updated_at = ? WHERE id = ?`)
        .run(restored, nowIso_, offerId);
    }
    appendAuditEvent(db, {
      actorUserId: entity.user_id, action: `entity.offer.${action}d`, entityType: 'entity_offer', entityId: offerId,
      before: { status: existing.status }, after: { status: action === 'pause' ? 'paused' : (existing.paused_from === 'published' ? 'published' : 'pending_review') },
      requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}

export function deleteOfferDraft(db, { profileId, offerId, now = new Date().toISOString(), requestId = randomUUID() }) {
  const nowIso_ = nowIso(now);
  return transaction(db, () => {
    const existing = db.prepare('SELECT * FROM entity_offers WHERE id = ? AND entity_id = ?').get(offerId, profileId);
    if (!existing) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    if (existing.status !== 'draft') throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only draft offers can be deleted.');
    const entity = requireApprovedEntity(db, profileId);
    db.prepare('DELETE FROM entity_offers WHERE id = ?').run(offerId);
    appendAuditEvent(db, {
      actorUserId: entity.user_id, action: 'entity.offer.deleted', entityType: 'entity_offer', entityId: offerId,
      before: { status: existing.status, title: existing.title },
      requestId, occurredAt: nowIso_
    });
    return { offerId, deleted: true };
  });
}

export function listEntityOffers(db, { profileId, status = 'all', limit = 100, offset = 0 } = {}) {
  if (!profileId) throw new EntityPlatformError('PROFILE_NOT_FOUND', 'profileId is required.');
  if (!['draft', 'pending_review', 'published', 'paused', 'rejected', 'all'].includes(status)) {
    throw new EntityPlatformError('INVALID_QUERY', 'invalid status filter.');
  }
  const limitValue = Number(limit);
  const offsetValue = Number(offset);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 200) throw new EntityPlatformError('INVALID_QUERY', 'invalid limit.');
  if (!Number.isInteger(offsetValue) || offsetValue < 0 || offsetValue > 10000) throw new EntityPlatformError('INVALID_QUERY', 'invalid offset.');
  const rows = db.prepare(`SELECT * FROM entity_offers WHERE entity_id = ? AND (? = 'all' OR status = ?)
    ORDER BY is_featured DESC, display_order ASC, created_at DESC LIMIT ? OFFSET ?`)
    .all(profileId, status, status, limitValue, offsetValue);
  const counts = db.prepare(`SELECT status, count(*) AS n FROM entity_offers WHERE entity_id = ? GROUP BY status`).all(profileId);
  const byStatus = { draft: 0, pending_review: 0, published: 0, paused: 0, rejected: 0 };
  for (const row of counts) byStatus[row.status] = row.n;
  return { total: Object.values(byStatus).reduce((sum, n) => sum + n, 0), byStatus, offers: rows.map(row => offerJson(row)) };
}

export function publicOffers(db, { categoryCode = null, featured = null, now = new Date().toISOString(), limit = 60 } = {}) {
  const nowIso_ = nowIso(now);
  const limitValue = Number(limit);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 200) throw new EntityPlatformError('INVALID_QUERY', 'invalid limit.');
  const rows = db.prepare(`SELECT o.*, p.business_name AS entity_name, p.category_code, c.name_ar AS category_name
    FROM entity_offers o
    JOIN entity_profiles p ON p.id = o.entity_id
    JOIN entity_categories c ON c.code = p.category_code
    WHERE o.status = 'published' AND p.status = 'approved'
      AND o.starts_at <= ? AND (o.ends_at IS NULL OR o.ends_at >= ?)
      AND (? IS NULL OR p.category_code = ?)
      AND (? IS NULL OR o.is_featured = ?)
    ORDER BY o.is_featured DESC, o.display_order ASC, o.created_at DESC
    LIMIT ?`)
    .all(nowIso_, nowIso_, categoryCode, categoryCode, featured ? 1 : null, featured ? 1 : null, limitValue);
  const offers = rows.map(row => ({
    offerId: row.id,
    title: row.title,
    description: row.description,
    kind: row.kind,
    priceMinor: row.price_minor === null ? null : Number(row.price_minor),
    currencyCode: row.currency_code,
    discountPercent: row.discount_percent === null ? null : Number(row.discount_percent),
    targetCategories: safeParseArray(row.target_categories),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    isFeatured: row.is_featured === 1,
    displayOrder: row.display_order,
    entity: { name: row.entity_name, categoryCode: row.category_code, categoryName: row.category_name }
  }));
  return { now: nowIso_, count: offers.length, offers };
}

// ---------- administration ----------

export function listAdminOffers(db, { status = 'all', categoryCode = null, query = '', limit = 100, offset = 0 } = {}) {
  if (!['draft', 'pending_review', 'published', 'paused', 'rejected', 'all'].includes(status)) {
    throw new EntityPlatformError('INVALID_QUERY', 'invalid status filter.');
  }
  const limitValue = Number(limit);
  const offsetValue = Number(offset);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 200) throw new EntityPlatformError('INVALID_QUERY', 'invalid limit.');
  if (!Number.isInteger(offsetValue) || offsetValue < 0 || offsetValue > 10000) throw new EntityPlatformError('INVALID_QUERY', 'invalid offset.');
  const search = String(query ?? '').trim();
  const rows = db.prepare(`SELECT o.*, p.business_name AS entity_name, p.category_code, p.user_id AS profile_user_id,
      c.name_ar AS category_name
    FROM entity_offers o
    JOIN entity_profiles p ON p.id = o.entity_id
    JOIN entity_categories c ON c.code = p.category_code
    WHERE (? = 'all' OR o.status = ?)
      AND (? IS NULL OR p.category_code = ?)
      AND (? = '' OR o.title LIKE ? OR p.business_name LIKE ?)
    ORDER BY CASE o.status WHEN 'pending_review' THEN 0 WHEN 'published' THEN 1 WHEN 'paused' THEN 2 WHEN 'draft' THEN 3 ELSE 4 END,
      o.display_order ASC, o.created_at DESC
    LIMIT ? OFFSET ?`)
    .all(status, status, categoryCode, categoryCode, search, search ? `%${search}%` : '%', search ? `%${search}%` : '%', limitValue, offsetValue);
  const counts = db.prepare(`SELECT status, count(*) AS n FROM entity_offers GROUP BY status`).all();
  const byStatus = { draft: 0, pending_review: 0, published: 0, paused: 0, rejected: 0 };
  for (const row of counts) byStatus[row.status] = row.n;
  const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
  const filteredTotal = db.prepare(`SELECT count(*) AS n FROM entity_offers o
    JOIN entity_profiles p ON p.id = o.entity_id
    WHERE (? = 'all' OR o.status = ?) AND (? IS NULL OR p.category_code = ?)
      AND (? = '' OR o.title LIKE ? OR p.business_name LIKE ?)`)
    .get(status, status, categoryCode, categoryCode, search, search ? `%${search}%` : '%', search ? `%${search}%` : '%').n;
  const featured = db.prepare(`SELECT count(*) AS n FROM entity_offers WHERE is_featured = 1 AND status = 'published'`).get().n;
  return {
    total, filteredTotal, featured, byStatus,
    offers: rows.map(row => ({
      ...offerJson(row),
      entity: { profileId: row.entity_id, businessName: row.entity_name, categoryCode: row.category_code, categoryName: row.category_name }
    }))
  };
}

export function adminDecideOffer(db, {
  actorUserId, offerId, action, note = '', requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!['approve', 'reject', 'pause', 'publish'].includes(action)) {
    throw new EntityPlatformError('INVALID_OFFER', 'action must be approve, reject, pause or publish.');
  }
  const nowIso_ = nowIso(now);
  const reviewNote = typeof note === 'string' ? note.trim() : '';
  if ((action === 'approve' || action === 'reject') && reviewNote.length < 8) {
    throw new EntityPlatformError('REVIEW_NOTE_REQUIRED', 'a review note of at least 8 characters is required.');
  }
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'offers.publish' });
    const row = db.prepare(`SELECT o.*, p.status AS profile_status FROM entity_offers o
      JOIN entity_profiles p ON p.id = o.entity_id WHERE o.id = ?`).get(offerId);
    if (!row) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    const before = row.status;

    if (action === 'approve') {
      if (before !== 'pending_review') throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only pending-review offers can be approved.');
      db.prepare(`UPDATE entity_offers SET status = 'published', decided_by = ?, decided_at = ?, decision_note = ?, paused_from = NULL, updated_at = ? WHERE id = ?`)
        .run(actorUserId, nowIso_, reviewNote, nowIso_, offerId);
    } else if (action === 'publish') {
      if (!['draft', 'pending_review', 'paused'].includes(before)) throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only draft, pending-review or paused offers can be published.');
      db.prepare(`UPDATE entity_offers SET status = 'published', decided_by = ?, decided_at = ?, decision_note = ?, paused_from = NULL, updated_at = ? WHERE id = ?`)
        .run(actorUserId, nowIso_, reviewNote || null, nowIso_, offerId);
    } else if (action === 'reject') {
      if (!['pending_review', 'published', 'paused', 'draft'].includes(before)) throw new EntityPlatformError('OFFER_STATUS_INVALID', 'the offer cannot be rejected in its current state.');
      db.prepare(`UPDATE entity_offers SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ?, paused_from = NULL, is_featured = 0, updated_at = ? WHERE id = ?`)
        .run(actorUserId, nowIso_, reviewNote, nowIso_, offerId);
    } else {
      if (before !== 'published') throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only published offers can be paused.');
      db.prepare(`UPDATE entity_offers SET status = 'paused', paused_from = 'published', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ? WHERE id = ?`)
        .run(actorUserId, nowIso_, reviewNote || null, nowIso_, offerId);
    }
    const actionVerb = { approve: 'approved', reject: 'rejected', pause: 'paused', publish: 'published' }[action];
    appendAuditEvent(db, {
      actorUserId, action: `entity.offer.${actionVerb}`, entityType: 'entity_offer', entityId: offerId,
      before: { status: before },
      after: { status: action === 'pause' ? 'paused' : action === 'reject' ? 'rejected' : 'published' },
      reason: reviewNote || null, requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}

export function adminUpdateOffer(db, {
  actorUserId, offerId, patch, requestId = randomUUID(), now = new Date().toISOString()
}) {
  if (!offerId || !patch || typeof patch !== 'object') throw new EntityPlatformError('INVALID_OFFER', 'offerId and patch are required.');
  const nowIso_ = nowIso(now);
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'offers.publish' });
    const row = db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId);
    if (!row) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    if (!['draft', 'pending_review', 'paused'].includes(row.status)) {
      throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only draft, pending-review or paused offers can be edited by the administrator.');
    }

    const title = patch.title === undefined ? row.title : String(patch.title ?? '').trim();
    if (title.length < 2 || title.length > 160) throw new EntityPlatformError('INVALID_OFFER', 'title must be between 2 and 160 characters.');
    const description = patch.description === undefined ? row.description : String(patch.description ?? '').trim().slice(0, 1000);
    const kind = patch.kind === undefined ? row.kind : cleanKind(patch.kind);
    const currencyCode = patch.currencyCode === undefined ? row.currency_code : String(patch.currencyCode ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) throw new EntityPlatformError('INVALID_OFFER', 'currencyCode must be a 3-letter code.');
    const priceMinor = patch.priceMinor === undefined ? row.price_minor : cleanMoney(patch.priceMinor, 'priceMinor');
    const discountPercent = patch.discountPercent === undefined ? row.discount_percent : cleanDiscount(patch.discountPercent);
    if (priceMinor === null && discountPercent === null) throw new EntityPlatformError('INVALID_OFFER', 'an offer needs a price or a discount.');
    const startsAt = patch.startsAt === undefined ? row.starts_at : cleanDate(patch.startsAt, 'startsAt', true);
    const endsAt = patch.endsAt === undefined ? row.ends_at : cleanDate(patch.endsAt, 'endsAt', false);
    ensureDates(startsAt, endsAt);
    const targetCategories = patch.targetCategories === undefined ? safeParseArray(row.target_categories) : cleanTargets(patch.targetCategories, db);

    const before = { title: row.title, description: row.description, kind: row.kind, priceMinor: row.price_minor === null || row.price_minor === undefined ? null : Number(row.price_minor), discountPercent: row.discount_percent === null || row.discount_percent === undefined ? null : Number(row.discount_percent), startsAt: row.starts_at, endsAt: row.ends_at, targetCategories: safeParseArray(row.target_categories) };
    db.prepare(`UPDATE entity_offers SET title=?, description=?, kind=?, price_minor=?, currency_code=?, discount_percent=?, starts_at=?, ends_at=?, target_categories=?, updated_at=? WHERE id=?`)
      .run(title, description, kind, priceMinor, currencyCode, discountPercent, startsAt, endsAt, JSON.stringify(targetCategories), nowIso_, offerId);
    appendAuditEvent(db, {
      actorUserId, action: 'entity.offer.updated', entityType: 'entity_offer', entityId: offerId,
      before, after: { title, description, kind, priceMinor, discountPercent, startsAt, endsAt, targetCategories },
      requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}

export function adminSetFeatured(db, { actorUserId, offerId, isFeatured, requestId = randomUUID(), now = new Date().toISOString() }) {
  const nowIso_ = nowIso(now);
  if (typeof isFeatured !== 'boolean') throw new EntityPlatformError('INVALID_OFFER', 'isFeatured must be a boolean.');
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'offers.publish' });
    const row = db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId);
    if (!row) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    if (isFeatured && row.status !== 'published') throw new EntityPlatformError('OFFER_STATUS_INVALID', 'only published offers can be featured.');
    db.prepare('UPDATE entity_offers SET is_featured = ?, updated_at = ? WHERE id = ?')
      .run(isFeatured ? 1 : 0, nowIso_, offerId);
    appendAuditEvent(db, {
      actorUserId, action: isFeatured ? 'entity.offer.featured' : 'entity.offer.unfeatured',
      entityType: 'entity_offer', entityId: offerId,
      before: { isFeatured: row.is_featured === 1 }, after: { isFeatured },
      requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}

export function adminSetDisplayOrder(db, { actorUserId, offerId, displayOrder, requestId = randomUUID(), now = new Date().toISOString() }) {
  const nowIso_ = nowIso(now);
  const n = Number(displayOrder);
  if (!Number.isInteger(n) || n < -1000000 || n > 1000000) throw new EntityPlatformError('INVALID_OFFER', 'displayOrder must be an integer.');
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'offers.publish' });
    const row = db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId);
    if (!row) throw new EntityPlatformError('OFFER_NOT_FOUND', 'the offer does not exist.');
    db.prepare('UPDATE entity_offers SET display_order = ?, updated_at = ? WHERE id = ?').run(n, nowIso_, offerId);
    appendAuditEvent(db, {
      actorUserId, action: 'entity.offer.reordered', entityType: 'entity_offer', entityId: offerId,
      before: { displayOrder: row.display_order }, after: { displayOrder: n },
      requestId, occurredAt: nowIso_
    });
    return offerJson(db.prepare('SELECT * FROM entity_offers WHERE id = ?').get(offerId));
  });
}
