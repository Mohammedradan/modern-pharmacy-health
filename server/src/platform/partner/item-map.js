import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { lookupCatalogBarcode } from '../catalog/service.js';
import { normalizeLookupCode } from '../catalog/quantity.js';
import { PartnerError } from './service.js';

function text(value, name, min, max) {
  if (typeof value !== 'string') throw new TypeError(name + ' is required.');
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw new TypeError(name + ` must be ${min} to ${max} characters.`);
  return trimmed;
}

function assertAdmin(db, actorUserId) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'partner_item_map.manage', branchId: null });
}

function assertValidUnit(db, { productId, productUnitId, at }) {
  const row = db.prepare(`SELECT p.id AS productId,p.sku,p.name,p.is_active AS productActive,
      pu.id AS productUnitId,pu.unit_id AS unitId,pu.valid_from AS unitFrom,pu.valid_to AS unitTo,
      pu.can_sell AS canSell,u.code AS unitCode,u.name AS unitName,u.is_active AS unitActive
    FROM product_units pu
    JOIN products p ON p.id=pu.product_id
    JOIN units u ON u.id=pu.unit_id
    WHERE pu.id=? AND p.id=?`).get(productUnitId, productId);
  if (!row || row.productActive !== 1 || row.canSell !== 1 || row.unitActive !== 1 ||
      row.unitFrom > at || (row.unitTo !== null && row.unitTo <= at)) {
    throw new PartnerError('ITEM_UNMAPPED', 409, 'وحدة الصنف المربوط غير نشطة أو غير صالحة.');
  }
  return { product: { id: row.productId, sku: row.sku, name: row.name },
    productUnit: { id: row.productUnitId, unitId: row.unitId, unitCode: row.unitCode, unitName: row.unitName } };
}

export function listPartnerItemMaps(db, { partnerProfileId = null } = {}) {
  const mappings = db.prepare(`SELECT m.id,m.partner_profile_id AS partnerProfileId,
      m.external_code AS externalCode,m.normalized_code AS normalizedCode,
      m.product_id AS productId,m.product_unit_id AS productUnitId,
      p.sku,p.name AS productName,u.name AS unitName,m.created_by AS createdBy,m.created_at AS createdAt
    FROM partner_item_map m
    JOIN products p ON p.id=m.product_id
    JOIN product_units pu ON pu.id=m.product_unit_id AND pu.product_id=m.product_id
    JOIN units u ON u.id=pu.unit_id
    WHERE (? IS NULL OR m.partner_profile_id=?)
    ORDER BY m.created_at DESC,m.rowid DESC`)
    .all(partnerProfileId, partnerProfileId);
  const partners = db.prepare(`SELECT id AS profileId,business_name AS businessName
    FROM entity_profiles WHERE category_code='partner_pharmacist' AND status='approved'
    ORDER BY business_name,id`).all();
  const products = db.prepare(`SELECT p.id,p.sku,p.name,pu.id AS productUnitId,u.name AS unitName
    FROM products p
    JOIN product_units pu ON pu.product_id=p.id AND pu.can_sell=1
      AND pu.valid_from<=? AND (pu.valid_to IS NULL OR pu.valid_to>?)
    JOIN units u ON u.id=pu.unit_id AND u.is_active=1
    WHERE p.is_active=1
    ORDER BY p.name,p.sku LIMIT 100`).all(new Date().toISOString(), new Date().toISOString());
  return { mappings, options: { partners, products } };
}

export function createPartnerItemMap(db, {
  actorUserId, partnerProfileId, externalCode, productId, productUnitId,
  now = new Date().toISOString()
}) {
  assertAdmin(db, actorUserId);
  const partnerId = text(partnerProfileId, 'partnerProfileId', 1, 64);
  const partner = db.prepare(`SELECT id FROM entity_profiles
    WHERE id=? AND category_code='partner_pharmacist' AND status='approved'`).get(partnerId);
  if (!partner) throw new PartnerError('PARTNER_NOT_APPROVED', 404, 'الصيدلية الشريكة غير معتمدة.');
  const rawCode = text(externalCode, 'externalCode', 1, 128);
  const normalizedCode = normalizeLookupCode(rawCode, 'externalCode');
  const cleanProductId = text(productId, 'productId', 1, 64);
  const cleanUnitId = text(productUnitId, 'productUnitId', 1, 64);
  assertValidUnit(db, { productId: cleanProductId, productUnitId: cleanUnitId, at: now });
  const id = randomUUID();
  try {
    db.prepare(`INSERT INTO partner_item_map
      (id,partner_profile_id,external_code,normalized_code,product_id,product_unit_id,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?)`)
      .run(id, partnerId, rawCode, normalizedCode, cleanProductId, cleanUnitId, actorUserId, now);
  } catch (error) {
    if (/UNIQUE constraint/.test(String(error?.message || ''))) {
      throw new PartnerError('ITEM_MAP_EXISTS', 409, 'الرمز الخارجي مربوط مسبقاً لهذا الشريك.');
    }
    throw error;
  }
  appendAuditEvent(db, { actorUserId, action: 'partner.item_map.created', entityType: 'partner_item_map',
    entityId: id, before: null, after: { partnerProfileId: partnerId, externalCode: rawCode,
      productId: cleanProductId, productUnitId: cleanUnitId }, requestId: randomUUID(), occurredAt: now });
  return { id, partnerProfileId: partnerId, externalCode: rawCode, normalizedCode,
    productId: cleanProductId, productUnitId: cleanUnitId, createdAt: now };
}

export function deletePartnerItemMap(db, { actorUserId, mappingId }) {
  assertAdmin(db, actorUserId);
  const row = db.prepare('SELECT * FROM partner_item_map WHERE id=?').get(text(mappingId, 'mappingId', 1, 64));
  if (!row) throw new PartnerError('ITEM_MAP_NOT_FOUND', 404, 'الربط غير موجود.');
  db.prepare('DELETE FROM partner_item_map WHERE id=?').run(row.id);
  appendAuditEvent(db, { actorUserId, action: 'partner.item_map.deleted', entityType: 'partner_item_map',
    entityId: row.id, before: { externalCode: row.external_code, partnerProfileId: row.partner_profile_id },
    after: null, requestId: randomUUID(), occurredAt: new Date().toISOString() });
  return { id: row.id, deleted: true };
}

/**
 * Resolves an external code strictly via barcodes.normalized_code (lookupCatalogBarcode)
 * then admin-maintained partner_item_map. Never falls back to name guessing.
 */
export function resolvePartnerExternalCode(db, { profile, code, at = new Date().toISOString() }) {
  const rawCode = text(code, 'code', 1, 128);
  const barcodeMatch = lookupCatalogBarcode(db, { code: rawCode, at });
  if (barcodeMatch) {
    return { matchedBy: 'barcode', rawCode, ...barcodeMatch };
  }
  const normalized = normalizeLookupCode(rawCode, 'code');
  const mapped = db.prepare(`SELECT product_id AS productId,product_unit_id AS productUnitId,external_code AS externalCode
    FROM partner_item_map WHERE partner_profile_id=? AND normalized_code=?`)
    .get(profile.id, normalized);
  if (mapped) {
    const unit = assertValidUnit(db, { productId: mapped.productId, productUnitId: mapped.productUnitId, at });
    return { matchedBy: 'partner_item_map', rawCode, mappedCode: mapped.externalCode, ...unit };
  }
  const error = new PartnerError('ITEM_UNMAPPED', 404,
    'الرمز غير مطابق لأي باركود أو ربط معتمد لهذا الشريك: ' + rawCode);
  error.rawCode = rawCode;
  throw error;
}
