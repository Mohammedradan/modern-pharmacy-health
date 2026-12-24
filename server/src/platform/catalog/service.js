import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { normalizeConversion, normalizeLookupCode, normalizeSearchText } from './quantity.js';

const TRACKING = new Set(['batch_expiry_required', 'batch_required_only', 'not_tracked']);

function timestamp(value, name = 'effectiveAt') {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`${name} must be an ISO-8601 timestamp.`);
  }
  const normalized = new Date(value).toISOString();
  if (normalized !== value) throw new TypeError(`${name} must be normalized UTC ISO-8601.`);
  return value;
}


export function hasInventoryHistory(db, productId) {
  const statements = [
    'SELECT 1 FROM goods_receipt_lines WHERE product_id=? LIMIT 1',
    'SELECT 1 FROM batches WHERE product_id=? LIMIT 1',
    'SELECT 1 FROM stock_movement_lines WHERE product_id=? LIMIT 1',
    'SELECT 1 FROM order_lines WHERE product_id=? LIMIT 1'
  ];
  return statements.some(sql => Boolean(db.prepare(sql).get(productId)));
}

export class IdempotencyConflictError extends Error {
  constructor(message = 'The idempotency key was already used for a different request.') {
    super(message);
    this.name = 'IdempotencyConflictError';
    this.code = 'IDEMPOTENCY_CONFLICT';
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
  }
  return value;
}

function transaction(db, work, idempotency = null) {
  db.exec('BEGIN IMMEDIATE');
  try {
    let scope = null;
    if (idempotency?.key !== undefined && idempotency.key !== null) {
      const { actorUserId, branchId = null, operation, key, request, resourceType, now } = idempotency;
      if (!actorUserId || typeof operation !== 'string' || !operation ||
          typeof key !== 'string' || key.length < 8 || key.length > 128) {
        throw new TypeError('A valid actor, operation and 8-128 character idempotency key are required.');
      }
      scope = `${actorUserId}:${branchId ?? 'global'}`;
      const requestHash = createHash('sha256')
        .update(JSON.stringify(canonicalize(request ?? {}))).digest('hex');
      const existing = db.prepare(`SELECT request_hash,status,response_json,expires_at
        FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?`)
        .get(scope, operation, key);
      if (existing && existing.expires_at <= now) {
        db.prepare('DELETE FROM idempotency_keys WHERE client_scope=? AND operation=? AND idempotency_key=?')
          .run(scope, operation, key);
      } else if (existing) {
        if (existing.request_hash !== requestHash || existing.status !== 'succeeded' || !existing.response_json) {
          throw new IdempotencyConflictError();
        }
        const replay = JSON.parse(existing.response_json);
        db.exec('COMMIT');
        return replay;
      }
      const expiresAt = new Date(Date.parse(now) + 30 * 24 * 60 * 60 * 1000).toISOString();
      db.prepare(`INSERT INTO idempotency_keys(
        id,actor_user_id,client_scope,operation,idempotency_key,request_hash,status,resource_type,
        resource_id,response_json,created_at,expires_at
      ) VALUES(?,?,?,?,?,?,'processing',?,NULL,NULL,?,?)`)
        .run(randomUUID(), actorUserId, scope, operation, key, requestHash, resourceType ?? null, now, expiresAt);
    }

    const result = work();
    if (scope) {
      const { operation, key, resourceType } = idempotency;
      const resourceId = result && typeof result === 'object'
        ? (result.id ?? result.productId ?? result.branchId ?? null) : null;
      db.prepare(`UPDATE idempotency_keys SET status='succeeded',resource_type=?,resource_id=?,response_json=?
        WHERE client_scope=? AND operation=? AND idempotency_key=?`)
        .run(resourceType ?? null, resourceId, JSON.stringify(result), scope, operation, key);
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireText(value, name, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new TypeError(`${name} is required and must not exceed ${max} characters.`);
  }
  return value.trim();
}

function assertTrackingPolicy(value) {
  if (!TRACKING.has(value)) throw new TypeError('Invalid product tracking policy.');
  return value;
}

function assertCategoryPolicy(categoryPolicy, productPolicy) {
  const rank = { not_tracked: 0, batch_required_only: 1, batch_expiry_required: 2 };
  if (rank[productPolicy] < rank[categoryPolicy]) {
    throw new Error('Product tracking policy cannot weaken its category requirement.');
  }
}

export function createCatalogUnit(db, {
  actorUserId, branchId, code, name, symbol = null, precisionPolicy = 'integer',
  requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString()
}) {
  const normalizedCode = normalizeLookupCode(code, 'unit code');
  const displayCode = requireText(code, 'unit code', 64);
  const displayName = requireText(name, 'unit name', 128);
  if (!['integer', 'decimal'].includes(precisionPolicy)) throw new TypeError('Invalid unit precision policy.');
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.manage', branchId });
    const id = randomUUID();
    db.prepare(`INSERT INTO units(id,code,normalized_code,name,symbol,precision_policy,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, displayCode, normalizedCode, displayName,
      symbol === null ? null : requireText(symbol, 'unit symbol', 24), precisionPolicy, now, now);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'catalog.unit.created', entityType: 'unit',
      entityId: id, after: { code: displayCode, name: displayName, precisionPolicy },
      requestId, occurredAt: now
    });
    return { id, code: displayCode, name: displayName, precisionPolicy };
  }, { actorUserId, branchId, operation:'catalog.unit.create', key:idempotencyKey,
    request:{ code:displayCode, name:displayName, symbol, precisionPolicy }, resourceType:'unit', now });
}

export function createCatalogCategory(db, {
  actorUserId, branchId, code, name, parentId = null,
  trackingPolicy = 'batch_expiry_required', requestId = randomUUID(), idempotencyKey = null,
  now = new Date().toISOString()
}) {
  const displayCode = requireText(code, 'category code', 64);
  const normalizedCode = normalizeLookupCode(code, 'category code');
  const displayName = requireText(name, 'category name', 128);
  assertTrackingPolicy(trackingPolicy);
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.manage', branchId });
    if (parentId && !db.prepare('SELECT 1 FROM categories WHERE id=? AND is_active=1').get(parentId)) {
      throw new Error('Parent category is unavailable.');
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO categories(id,parent_id,code,normalized_code,name,tracking_policy,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, parentId, displayCode, normalizedCode, displayName, trackingPolicy, now, now);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'catalog.category.created', entityType: 'category',
      entityId: id, after: { code: displayCode, name: displayName, parentId, trackingPolicy },
      requestId, occurredAt: now
    });
    return { id, code: displayCode, name: displayName, parentId, trackingPolicy };
  }, { actorUserId, branchId, operation:'catalog.category.create', key:idempotencyKey,
    request:{ code:displayCode, name:displayName, parentId, trackingPolicy }, resourceType:'category', now });
}

export function createCatalogProduct(db, {
  actorUserId, branchId, sku, name, baseUnitId, categoryId = null,
  genericName = null, manufacturer = null, description = null,
  trackingPolicy = 'batch_expiry_required', isSplittable = true, requiresPrescription = false,
  requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString(),
  /** The base unit may start earlier than the row itself, for a receipt already open. */
  effectiveAt = now
}) {
  const baseEffective = timestamp(effectiveAt);
  if (Date.parse(baseEffective) > Date.parse(now)) {
    throw new RangeError('A product unit cannot become effective in the future.');
  }
  const displaySku = requireText(sku, 'SKU', 96);
  const normalizedSku = normalizeLookupCode(sku, 'SKU');
  const displayName = requireText(name, 'product name', 256);
  const searchName = normalizeSearchText(name, 'product name');
  assertTrackingPolicy(trackingPolicy);
  if (typeof isSplittable !== 'boolean') throw new TypeError('isSplittable must be boolean.');
  if (typeof requiresPrescription !== 'boolean') throw new TypeError('requiresPrescription must be boolean.');
  const normalizedGeneric = genericName === null ? null : normalizeSearchText(genericName, 'generic name');
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.manage', branchId });
    const unit = db.prepare('SELECT id,is_active FROM units WHERE id=?').get(baseUnitId);
    if (!unit || unit.is_active !== 1) throw new Error('Base unit is unavailable.');
    if (categoryId) {
      const category = db.prepare('SELECT tracking_policy,is_active FROM categories WHERE id=?').get(categoryId);
      if (!category || category.is_active !== 1) throw new Error('Category is unavailable.');
      assertCategoryPolicy(category.tracking_policy, trackingPolicy);
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO products(
      id,sku,normalized_sku,name,search_name,generic_name,generic_search_name,category_id,
      manufacturer,description,base_unit_id,tracking_policy,is_splittable,requires_prescription,created_by,updated_by,created_at,updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, displaySku, normalizedSku, displayName, searchName,
      genericName === null ? null : requireText(genericName, 'generic name', 256),
      normalizedGeneric, categoryId,
      manufacturer === null ? null : requireText(manufacturer, 'manufacturer', 160),
      description === null ? null : requireText(description, 'description', 2000),
      baseUnitId, trackingPolicy, isSplittable ? 1 : 0, requiresPrescription ? 1 : 0, actorUserId, actorUserId, now, now
    );
    const baseProductUnitId = randomUUID();
    db.prepare(`INSERT INTO product_units(
      id,product_id,unit_id,version_no,to_base_numerator,to_base_denominator,is_base,
      can_purchase,can_sell,valid_from,created_by,created_at
    ) VALUES(?,?,?,1,1,1,1,1,1,?,?,?)`).run(baseProductUnitId, id, baseUnitId, baseEffective, actorUserId, now);
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'catalog.product.created', entityType: 'product',
      entityId: id, after: { sku: displaySku, name: displayName, baseUnitId, trackingPolicy, requiresPrescription, baseEffective },
      requestId, occurredAt: now
    });
    return { id, sku: displaySku, name: displayName, baseUnitId, baseProductUnitId, requiresPrescription };
  }, { actorUserId, branchId, operation:'catalog.product.create', key:idempotencyKey,
    request:{ sku:displaySku, name:displayName, baseUnitId, categoryId, genericName, manufacturer, description, trackingPolicy, isSplittable, requiresPrescription, baseEffective },
    resourceType:'product', now });
}

export function addProductUnitVersion(db, {
  actorUserId, branchId, productId, unitId, numerator, denominator,
  canPurchase = true, canSell = true, effectiveAt,
  requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString()
}) {
  const effective = timestamp(effectiveAt);
  if (typeof canPurchase !== 'boolean' || typeof canSell !== 'boolean' || (!canPurchase && !canSell)) {
    throw new TypeError('A product unit must be enabled for purchase or sale.');
  }
  const ratio = normalizeConversion({ numerator, denominator });
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.manage', branchId });
    const product = db.prepare('SELECT base_unit_id,is_active FROM products WHERE id=?').get(productId);
    const unit = db.prepare('SELECT is_active FROM units WHERE id=?').get(unitId);
    if (!product || product.is_active !== 1 || !unit || unit.is_active !== 1) {
      throw new Error('Product or unit is unavailable.');
    }
    const isBase = product.base_unit_id === unitId;
    if (isBase && (ratio.numerator !== 1n || ratio.denominator !== 1n)) {
      throw new Error('The base unit conversion must remain exactly 1/1.');
    }
    const current = db.prepare(`SELECT id,version_no,valid_from FROM product_units
      WHERE product_id=? AND unit_id=? AND valid_to IS NULL`).get(productId, unitId);
    if (current && effective <= current.valid_from) {
      throw new Error('A replacement conversion must start after the current version.');
    }
    const versionNo = (current?.version_no ?? 0) + 1;
    if (current) {
      db.prepare('UPDATE product_units SET valid_to=? WHERE id=? AND valid_to IS NULL')
        .run(effective, current.id);
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO product_units(
      id,product_id,unit_id,version_no,to_base_numerator,to_base_denominator,is_base,
      can_purchase,can_sell,valid_from,supersedes_id,created_by,created_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, productId, unitId, versionNo, ratio.numerator, ratio.denominator,
      isBase ? 1 : 0, canPurchase ? 1 : 0, canSell ? 1 : 0,
      effective, current?.id ?? null, actorUserId, now
    );
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'catalog.product_unit.version.created',
      entityType: 'product_unit', entityId: id,
      before: current ? { supersedesId: current.id, versionNo: current.version_no } : null,
      after: { productId, unitId, numerator: ratio.numerator.toString(),
        denominator: ratio.denominator.toString(), isBase, effectiveAt: effective },
      requestId, occurredAt: now
    });
    return { id, productId, unitId, versionNo, numerator: ratio.numerator.toString(),
      denominator: ratio.denominator.toString(), isBase, effectiveAt: effective };
  }, { actorUserId, branchId, operation:'catalog.product_unit.version.create', key:idempotencyKey,
    request:{ productId, unitId, numerator:ratio.numerator.toString(), denominator:ratio.denominator.toString(), canPurchase, canSell, effectiveAt:effective },
    resourceType:'product_unit', now });
}

export function addProductBarcode(db, {
  actorUserId, branchId, productId, productUnitId, code, isPrimary = false,
  now = new Date().toISOString(), effectiveAt = now, requestId = randomUUID(), idempotencyKey = null
}) {
  const displayCode = requireText(code, 'barcode', 128);
  const normalizedCode = normalizeLookupCode(code, 'barcode');
  const effective = timestamp(effectiveAt);
  if (typeof isPrimary !== 'boolean') throw new TypeError('isPrimary must be boolean.');
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.manage', branchId });
    const target = db.prepare(`SELECT p.is_active AS product_active, pu.valid_to
      FROM products p JOIN product_units pu ON pu.product_id=p.id
      WHERE p.id=? AND pu.id=?`).get(productId, productUnitId);
    if (!target || target.product_active !== 1 || target.valid_to !== null) {
      throw new Error('Product unit is unavailable.');
    }
    const previous = db.prepare(`SELECT id,product_id,product_unit_id,valid_from,is_primary
      FROM barcodes WHERE normalized_code=? AND is_active=1 AND valid_to IS NULL`)
      .get(normalizedCode);
    if (previous && previous.product_id === productId && previous.product_unit_id === productUnitId) {
      throw new Error('Barcode is already assigned to this product unit.');
    }
    if (previous && effective <= previous.valid_from) {
      throw new Error('A replacement barcode mapping must start after the current mapping.');
    }
    if (previous) {
      db.prepare('UPDATE barcodes SET valid_to=? WHERE id=? AND valid_to IS NULL')
        .run(effective, previous.id);
    }
    if (isPrimary) {
      db.prepare('UPDATE barcodes SET is_primary=0 WHERE product_unit_id=? AND is_active=1 AND valid_to IS NULL')
        .run(productUnitId);
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO barcodes(
      id,product_id,product_unit_id,code,normalized_code,is_primary,is_active,
      valid_from,supersedes_id,created_by,created_at
    ) VALUES(?,?,?,?,?,?,1,?,?,?,?)`).run(
      id, productId, productUnitId, displayCode, normalizedCode,
      isPrimary ? 1 : 0, effective, previous?.id ?? null, actorUserId, now
    );
    appendAuditEvent(db, {
      actorUserId, branchId, action: 'catalog.barcode.created',
      entityType: 'barcode', entityId: id,
      before: previous ? { productId:previous.product_id, productUnitId:previous.product_unit_id } : null,
      after: { productId, productUnitId, code: displayCode, isPrimary, effectiveAt:effective },
      requestId, occurredAt: now
    });
    return { id, productId, productUnitId, code: displayCode, isPrimary, effectiveAt:effective };
  }, { actorUserId, branchId, operation:'catalog.barcode.create', key:idempotencyKey,
    request:{ productId, productUnitId, code:displayCode, isPrimary, effectiveAt:effective }, resourceType:'barcode', now });
}

function setPrice(db, {
  actorUserId, branchId = null, productId, productUnitId, currencyCode,
  amountMinor, effectiveAt, requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString(),
  kind = 'global'
}) {
  const effective = timestamp(effectiveAt);
  const amount = typeof amountMinor === 'bigint' ? amountMinor :
    (typeof amountMinor === 'string' && /^\d+$/.test(amountMinor) ? BigInt(amountMinor) :
      (typeof amountMinor === 'number' && Number.isSafeInteger(amountMinor) ? BigInt(amountMinor) : -1n));
  if (amount < 0n || amount > 9_223_372_036_854_775_807n) throw new RangeError('amountMinor must be a non-negative SQLite integer.');
  const branchScoped = kind === 'branch';
  const table = kind === 'wholesale' ? 'wholesale_prices' : branchScoped ? 'branch_prices' : 'product_prices';
  const action = kind === 'wholesale' ? 'catalog.wholesale_price.created'
    : branchScoped ? 'catalog.branch_price.created' : 'catalog.product_price.created';
  const entityType = kind === 'wholesale' ? 'wholesale_price'
    : branchScoped ? 'branch_price' : 'product_price';
  const operation = kind === 'wholesale' ? 'catalog.wholesale_price.set'
    : branchScoped ? 'catalog.branch_price.set' : 'catalog.product_price.set';
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.price.change', branchId });
    const valid = db.prepare(`SELECT 1 FROM products p JOIN product_units pu ON pu.product_id=p.id
      JOIN currencies c ON c.code=? AND c.is_active=1
      WHERE p.id=? AND p.is_active=1 AND pu.id=? AND pu.valid_to IS NULL`)
      .get(currencyCode, productId, productUnitId);
    if (!valid) throw new Error('Active product, unit and currency are required.');
    const scopeSql = branchScoped ? 'branch_id=? AND ' : '';
    const scopeArgs = branchScoped ? [branchId] : [];
    const current = db.prepare(`SELECT id,valid_from FROM ${table}
      WHERE ${scopeSql}product_id=? AND product_unit_id=? AND currency_code=? AND valid_to IS NULL`)
      .get(...scopeArgs, productId, productUnitId, currencyCode);
    if (current) {
      if (effective <= current.valid_from) throw new Error('A replacement price must start after the current price.');
      db.prepare(`UPDATE ${table} SET valid_to=? WHERE id=? AND valid_to IS NULL`).run(effective, current.id);
    }
    const id = randomUUID();
    if (branchScoped) {
      db.prepare(`INSERT INTO branch_prices(
        id,branch_id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
      ) VALUES(?,?,?,?,?,?,?,?,?)`).run(id, branchId, productId, productUnitId, currencyCode,
        Number(amount), effective, actorUserId, now);
    } else {
      db.prepare(`INSERT INTO ${table}(
        id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
      ) VALUES(?,?,?,?,?,?,?,?)`).run(id, productId, productUnitId, currencyCode,
        Number(amount), effective, actorUserId, now);
    }
    appendAuditEvent(db, {
      actorUserId, branchId, action, entityType, entityId: id,
      before: current ? { priceId: current.id } : null,
      after: { productId, productUnitId, currencyCode, amountMinor: amount.toString(), effectiveAt: effective },
      requestId, occurredAt: now
    });
    return { id, amountMinor: amount.toString(), currencyCode, effectiveAt: effective };
  }, { actorUserId, branchId, operation,
    key:idempotencyKey, request:{ productId, productUnitId, currencyCode, amountMinor:amount.toString(), effectiveAt:effective },
    resourceType: entityType, now });
}

export function setGlobalProductPrice(db, input) {
  return setPrice(db, { ...input, branchId: input.branchId, kind: 'global' });
}

export function setBranchProductPrice(db, input) {
  if (!input.branchId) throw new TypeError('branchId is required for branch price overrides.');
  return setPrice(db, { ...input, kind: 'branch' });
}

export function setWholesaleProductPrice(db, input) {
  return setPrice(db, { ...input, branchId: input.branchId ?? null, kind: 'wholesale' });
}

export function resolveWholesalePrice(db, { productId, productUnitId, currencyCode, at = new Date().toISOString() }) {
  const when = timestamp(at, 'at');
  const row = db.prepare(`SELECT CAST(amount_minor AS TEXT) AS amount_minor FROM wholesale_prices
    WHERE product_id=? AND product_unit_id=? AND currency_code=?
      AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)`)
    .get(productId, productUnitId, currencyCode, when, when);
  return row ? { amountMinor: row.amount_minor, source: 'wholesale' } : null;
}

export function listWholesalePrices(db, productId, at = new Date().toISOString()) {
  const when = timestamp(at, 'at');
  return db.prepare(`SELECT pu.id AS productUnitId,u.name AS unitName,c.code AS currencyCode,
      c.minor_unit_scale AS minorUnitScale,CAST(wp.amount_minor AS TEXT) AS amountMinor
    FROM wholesale_prices wp
    JOIN product_units pu ON pu.id=wp.product_unit_id AND pu.product_id=wp.product_id
    JOIN units u ON u.id=pu.unit_id
    JOIN currencies c ON c.code=wp.currency_code
    WHERE wp.product_id=? AND wp.valid_from<=? AND (wp.valid_to IS NULL OR wp.valid_to>?)
      AND pu.valid_to IS NULL AND u.is_active=1
    ORDER BY u.code,c.code`).all(productId, when, when);
}

export function resolveProductPrice(db, {
  branchId, productId, productUnitId, currencyCode, at = new Date().toISOString()
}) {
  const when = timestamp(at, 'at');
  const branch = branchId ? db.prepare(`SELECT id,CAST(amount_minor AS TEXT) AS amount_minor FROM branch_prices
    WHERE branch_id=? AND product_id=? AND product_unit_id=? AND currency_code=?
      AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)`)
    .get(branchId, productId, productUnitId, currencyCode, when, when) : null;
  if (branch) return { amountMinor: String(branch.amount_minor), source: 'branch' };
  const global = db.prepare(`SELECT id,CAST(amount_minor AS TEXT) AS amount_minor FROM product_prices
    WHERE product_id=? AND product_unit_id=? AND currency_code=?
      AND valid_from<=? AND (valid_to IS NULL OR valid_to>?)`)
    .get(productId, productUnitId, currencyCode, when, when);
  if (!global) return null;
  return { amountMinor: String(global.amount_minor), source: 'global' };
}


export function listCatalogProducts(db, { search = '', limit = 50, afterSku = null, categoryId = null, active = null } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('limit must be an integer between 1 and 100.');
  }
  const query = search ? normalizeSearchText(search, 'search') : '';
  const cursor = afterSku === null ? null : normalizeLookupCode(afterSku, 'afterSku');
  const rows = db.prepare(`
    SELECT p.id,p.sku,p.name,p.generic_name,p.category_id,p.base_unit_id,
      p.tracking_policy,p.is_splittable,p.requires_prescription,p.is_active,p.created_at,p.updated_at
    FROM products p
    WHERE (? = '' OR instr(p.search_name,?)>0 OR instr(COALESCE(p.generic_search_name,''),?)>0 OR instr(p.normalized_sku,?)>0)
      AND (? IS NULL OR p.category_id = ?)
      AND (? IS NULL OR p.is_active = ?)
      AND (? IS NULL OR p.normalized_sku > ?)
    ORDER BY p.normalized_sku,p.id
    LIMIT ?
  `).all(query, query, query, query, categoryId, categoryId, active, active, cursor, cursor, limit);
  return rows.map(row => ({
    id: row.id, sku: row.sku, name: row.name, genericName: row.generic_name,
    categoryId: row.category_id, baseUnitId: row.base_unit_id,
    trackingPolicy: row.tracking_policy, isSplittable: row.is_splittable === 1,
    requiresPrescription: row.requires_prescription === 1, isActive: row.is_active === 1, createdAt: row.created_at, updatedAt: row.updated_at
  }));
}

export function setCatalogProductStatus(db, {
  actorUserId, branchId, productId, isActive, requestId = randomUUID(),
  idempotencyKey = null, now = new Date().toISOString()
}) {
  if (typeof isActive !== 'boolean') throw new TypeError('isActive must be a boolean.');
  return transaction(db, () => {
    // Products are shared master records, not branch-local records. Lifecycle changes
    // therefore require an explicit global owner permission.
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.archive' });
    const product = db.prepare('SELECT id,sku,name,is_active FROM products WHERE id=?').get(productId);
    if (!product) throw new Error('Product is unavailable.');
    const wasActive = product.is_active === 1;
    if (wasActive === isActive) return { id: productId, isActive, changed: false, storefrontsHidden: 0 };

    let storefrontsHidden = 0;
    if (!isActive) {
      const stock = db.prepare(`SELECT 1 FROM inventory_balances
        WHERE product_id=? AND (on_hand_base>0 OR reserved_base>0) LIMIT 1`).get(productId);
      if (stock) throw new Error('Product still has on-hand or reserved stock.');
      const reservation = db.prepare(`SELECT 1 FROM stock_reservation_lines l
        JOIN stock_reservations r ON r.id=l.reservation_id AND r.branch_id=l.branch_id
        WHERE l.product_id=? AND r.status='active' LIMIT 1`).get(productId);
      if (reservation) throw new Error('Product still has an active stock reservation.');
      const openOrder = db.prepare(`SELECT 1 FROM order_lines l
        JOIN orders o ON o.id=l.order_id AND o.branch_id=l.branch_id
        WHERE l.product_id=? AND o.status NOT IN ('delivered','rejected','cancelled','delivery_failed')
        LIMIT 1`).get(productId);
      if (openOrder) throw new Error('Product is still used by an open order.');
      const draftReceipt = db.prepare(`SELECT 1 FROM goods_receipt_lines l
        JOIN goods_receipts r ON r.id=l.receipt_id AND r.branch_id=l.branch_id
        WHERE l.product_id=? AND r.status='draft' LIMIT 1`).get(productId);
      if (draftReceipt) throw new Error('Product is still used by a draft goods receipt.');

      const visibleBranches = db.prepare('SELECT branch_id AS branchId FROM branch_storefront_products WHERE product_id=? AND is_visible=1')
        .all(productId);
      db.prepare('UPDATE branch_storefront_products SET is_visible=0,updated_by=?,updated_at=? WHERE product_id=? AND is_visible=1')
        .run(actorUserId, now, productId);
      storefrontsHidden = visibleBranches.length;
      for (const item of visibleBranches) {
        appendAuditEvent(db, {
          actorUserId, branchId:item.branchId, action:'storefront.product.hidden_by_global_archive',
          entityType:'storefront_product', entityId:productId,
          before:{isVisible:true}, after:{isVisible:false,reason:'product_archived'},
          requestId, occurredAt:now
        });
      }
    }

    db.prepare('UPDATE products SET is_active=?,updated_by=?,updated_at=? WHERE id=?')
      .run(isActive ? 1 : 0, actorUserId, now, productId);
    appendAuditEvent(db, {
      actorUserId, branchId:null,
      action:isActive ? 'catalog.product.reactivated' : 'catalog.product.deactivated',
      entityType:'product', entityId:productId,
      before:{isActive:wasActive,sku:product.sku},
      after:{isActive,sku:product.sku,storefrontsHidden},
      requestId, occurredAt:now
    });
    return { id:productId, isActive, changed:true, storefrontsHidden };
  }, { actorUserId, branchId, operation:'catalog.product.status', key:idempotencyKey,
    request:{ productId, isActive }, resourceType:'product', now });
}

export function deactivateCatalogProduct(db, input) {
  return setCatalogProductStatus(db, { ...input, isActive:false });
}


export function updateCatalogProduct(db, {
  actorUserId, branchId, productId, sku, name, categoryId, genericName, manufacturer,
  description, trackingPolicy, isSplittable, requiresPrescription, baseUnitId,
  requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId: actorUserId, permissionCode: 'catalog.product.manage', branchId });
    const current = db.prepare(`SELECT id,sku,name,search_name,generic_name,generic_search_name,
      category_id,manufacturer,description,tracking_policy,is_splittable,requires_prescription,is_active,base_unit_id
      FROM products WHERE id=?`).get(productId);
    if (!current || current.is_active !== 1) throw new Error('Product is unavailable.');

    const hasHistory = hasInventoryHistory(db, productId);
    const historyGuard = () => {
      if (hasHistory) {
        throw new Error('لا يمكن تغيير السياسة المقفلة لصنف يمتلك حركات مخزنية مسجّلة (دفعات، استلامات أو طلبات)؛ هذا الحقل مقفل للحفاظ على صحة الرصيد.');
      }
    };

    // Unit of measure: base unit is immutable by design (schema trigger) and the
    // product already carries a unit-history record, so never attempt to change it.
    if (baseUnitId !== undefined && baseUnitId !== null && baseUnitId !== current.base_unit_id) {
      throw new Error('لا يمكن تغيير الوحدة الأساسية لصنف يمتلك تاريخ تحويل وحدات وامتدادات مخزنية؛ الأرصدة وحركات المخزون مرتبطة بها.');
    }

    const nextSku = sku === undefined ? current.sku : requireText(sku, 'SKU', 96);
    if (nextSku !== current.sku) {
      historyGuard();
      const normalizedSku = normalizeLookupCode(nextSku, 'SKU');
      const existing = db.prepare('SELECT id FROM products WHERE normalized_sku=? AND id<>?').get(normalizedSku, productId);
      if (existing) throw new Error('SKU is already used by another product.');
    }

    const next = {
      sku: nextSku,
      name: name === undefined ? current.name : requireText(name, 'product name', 256),
      categoryId: categoryId === undefined ? current.category_id : categoryId,
      genericName: genericName === undefined ? current.generic_name :
        (genericName === null ? null : requireText(genericName, 'generic name', 256)),
      manufacturer: manufacturer === undefined ? current.manufacturer :
        (manufacturer === null ? null : requireText(manufacturer, 'manufacturer', 160)),
      description: description === undefined ? current.description :
        (description === null ? null : requireText(description, 'description', 2000)),
      trackingPolicy: trackingPolicy === undefined ? current.tracking_policy : assertTrackingPolicy(trackingPolicy),
      isSplittable: isSplittable === undefined ? current.is_splittable === 1 : isSplittable,
      requiresPrescription: requiresPrescription === undefined ? current.requires_prescription === 1 : requiresPrescription
    };
    if (next.trackingPolicy !== current.tracking_policy) {
      historyGuard();
    }
    if (typeof next.isSplittable !== 'boolean') throw new TypeError('isSplittable must be boolean.');
    if (typeof next.requiresPrescription !== 'boolean') throw new TypeError('requiresPrescription must be boolean.');
    if (next.sku === current.sku && next.name === current.name && next.categoryId === current.category_id &&
        next.genericName === current.generic_name && next.manufacturer === current.manufacturer &&
        next.description === current.description && next.trackingPolicy === current.tracking_policy &&
        next.isSplittable === (current.is_splittable === 1) && next.requiresPrescription === (current.requires_prescription === 1)) {
      // Nothing to change: return the current product without writing an audit entry.
      return { id: productId, ...next, changed: false };
    }
    if (next.categoryId !== null) {
      const category = db.prepare('SELECT tracking_policy,is_active FROM categories WHERE id=?').get(next.categoryId);
      if (!category || category.is_active !== 1) throw new Error('Category is unavailable.');
      assertCategoryPolicy(category.tracking_policy, next.trackingPolicy);
    }
    const before = {
      sku: current.sku, name: current.name, categoryId: current.category_id, genericName: current.generic_name,
      manufacturer: current.manufacturer, description: current.description,
      trackingPolicy: current.tracking_policy, isSplittable: current.is_splittable === 1,
      requiresPrescription: current.requires_prescription === 1
    };
    db.prepare(`UPDATE products SET sku=?,normalized_sku=?,name=?,search_name=?,generic_name=?,generic_search_name=?,
      category_id=?,manufacturer=?,description=?,tracking_policy=?,is_splittable=?,requires_prescription=?,
      updated_by=?,updated_at=? WHERE id=?`).run(
      next.sku, normalizeLookupCode(next.sku, 'SKU'), next.name, normalizeSearchText(next.name, 'product name'),
      next.genericName,
      next.genericName === null ? null : normalizeSearchText(next.genericName, 'generic name'),
      next.categoryId, next.manufacturer, next.description, next.trackingPolicy,
      next.isSplittable ? 1 : 0, next.requiresPrescription ? 1 : 0, actorUserId, now, productId
    );
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.product.updated', entityType:'product',
      entityId:productId, before, after:next, requestId, occurredAt:now
    });
    return { id:productId, ...next, changed: true };
  }, { actorUserId, branchId, operation:'catalog.product.update', key:idempotencyKey,
    request:{ productId, sku, name, categoryId, genericName, manufacturer, description, trackingPolicy, isSplittable, requiresPrescription },
    resourceType:'product', now });
}

export function deactivateCatalogCategory(db, {
  actorUserId, branchId, categoryId, requestId = randomUUID(),
  idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId:actorUserId, permissionCode:'catalog.product.manage', branchId });
    const category = db.prepare('SELECT id,code,name,is_active FROM categories WHERE id=?').get(categoryId);
    if (!category) throw new Error('Category is unavailable.');
    if (category.is_active === 0) return { id:categoryId, isActive:false, changed:false };
    const references = db.prepare(`SELECT
      (SELECT count(*) FROM products WHERE category_id=? AND is_active=1) AS products,
      (SELECT count(*) FROM categories WHERE parent_id=? AND is_active=1) AS children`)
      .get(categoryId, categoryId);
    if (references.products || references.children) {
      throw new Error('Category is still assigned to active products or child categories.');
    }
    db.prepare('UPDATE categories SET is_active=0,updated_at=? WHERE id=?').run(now, categoryId);
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.category.deactivated', entityType:'category',
      entityId:categoryId, before:{isActive:true}, after:{isActive:false,code:category.code},
      requestId, occurredAt:now
    });
    return { id:categoryId, isActive:false, changed:true };
  }, { actorUserId, branchId, operation:'catalog.category.deactivate', key:idempotencyKey,
    request:{ categoryId, isActive:false }, resourceType:'category', now });
}

export function deactivateCatalogUnit(db, {
  actorUserId, branchId, unitId, requestId = randomUUID(),
  idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId:actorUserId, permissionCode:'catalog.product.manage', branchId });
    const unit = db.prepare('SELECT id,code,name,is_active FROM units WHERE id=?').get(unitId);
    if (!unit) throw new Error('Unit is unavailable.');
    if (unit.is_active === 0) return { id:unitId, isActive:false, changed:false };
    const references = db.prepare(`SELECT
      (SELECT count(*) FROM products WHERE base_unit_id=? AND is_active=1) AS base_products,
      (SELECT count(*) FROM product_units pu JOIN products p ON p.id=pu.product_id
        WHERE pu.unit_id=? AND pu.valid_to IS NULL AND p.is_active=1) AS active_conversions`)
      .get(unitId, unitId);
    if (references.base_products || references.active_conversions) {
      throw new Error('Unit is still used by active products or conversions.');
    }
    db.prepare('UPDATE units SET is_active=0,updated_at=? WHERE id=?').run(now, unitId);
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.unit.deactivated', entityType:'unit',
      entityId:unitId, before:{isActive:true}, after:{isActive:false,code:unit.code},
      requestId, occurredAt:now
    });
    return { id:unitId, isActive:false, changed:true };
  }, { actorUserId, branchId, operation:'catalog.unit.deactivate', key:idempotencyKey,
    request:{ unitId, isActive:false }, resourceType:'unit', now });
}


export function reactivateCatalogCategory(db, {
  actorUserId, branchId, categoryId, requestId = randomUUID(),
  idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId:actorUserId, permissionCode:'catalog.product.manage', branchId });
    const category = db.prepare('SELECT id,parent_id,code,name,is_active FROM categories WHERE id=?').get(categoryId);
    if (!category) throw new Error('Category is unavailable.');
    if (category.is_active === 1) return { id:categoryId, isActive:true, changed:false };
    if (category.parent_id) {
      const parent = db.prepare('SELECT is_active FROM categories WHERE id=?').get(category.parent_id);
      if (!parent || parent.is_active !== 1) throw new Error('Cannot reactivate a category whose parent is unavailable.');
    }
    db.prepare('UPDATE categories SET is_active=1,updated_at=? WHERE id=?').run(now, categoryId);
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.category.reactivated', entityType:'category',
      entityId:categoryId, before:{isActive:false}, after:{isActive:true,code:category.code},
      requestId, occurredAt:now
    });
    return { id:categoryId, isActive:true, changed:true };
  }, { actorUserId, branchId, operation:'catalog.category.reactivate', key:idempotencyKey,
    request:{ categoryId, isActive:true }, resourceType:'category', now });
}

export function reactivateCatalogUnit(db, {
  actorUserId, branchId, unitId, requestId = randomUUID(),
  idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId:actorUserId, permissionCode:'catalog.product.manage', branchId });
    const unit = db.prepare('SELECT id,code,name,is_active FROM units WHERE id=?').get(unitId);
    if (!unit) throw new Error('Unit is unavailable.');
    if (unit.is_active === 1) return { id:unitId, isActive:true, changed:false };
    db.prepare('UPDATE units SET is_active=1,updated_at=? WHERE id=?').run(now, unitId);
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.unit.reactivated', entityType:'unit',
      entityId:unitId, before:{isActive:false}, after:{isActive:true,code:unit.code},
      requestId, occurredAt:now
    });
    return { id:unitId, isActive:true, changed:true };
  }, { actorUserId, branchId, operation:'catalog.unit.reactivate', key:idempotencyKey,
    request:{ unitId, isActive:true }, resourceType:'unit', now });
}

export function updateCatalogCategory(db, {
  actorUserId, branchId, categoryId, name, trackingPolicy,
  requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId:actorUserId, permissionCode:'catalog.product.manage', branchId });
    const current = db.prepare('SELECT id,code,name,tracking_policy,is_active FROM categories WHERE id=?').get(categoryId);
    if (!current || current.is_active !== 1) throw new Error('Category is unavailable.');
    const nextName = name === undefined ? current.name : requireText(name, 'category name', 128);
    const nextPolicy = trackingPolicy === undefined ? current.tracking_policy : assertTrackingPolicy(trackingPolicy);
    const rank = { not_tracked:0, batch_required_only:1, batch_expiry_required:2 };
    const weaker = db.prepare('SELECT tracking_policy FROM products WHERE category_id=? AND is_active=1')
      .all(categoryId).some(row => rank[row.tracking_policy] < rank[nextPolicy]) ||
      db.prepare('SELECT tracking_policy FROM categories WHERE parent_id=? AND is_active=1')
        .all(categoryId).some(row => rank[row.tracking_policy] < rank[nextPolicy]);
    if (weaker) throw new Error('Category policy cannot be strengthened beyond active product or child requirements.');
    db.prepare('UPDATE categories SET name=?,tracking_policy=?,updated_at=? WHERE id=?')
      .run(nextName, nextPolicy, now, categoryId);
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.category.updated', entityType:'category',
      entityId:categoryId, before:{name:current.name,trackingPolicy:current.tracking_policy},
      after:{name:nextName,trackingPolicy:nextPolicy}, requestId, occurredAt:now
    });
    return { id:categoryId, name:nextName, trackingPolicy:nextPolicy };
  }, { actorUserId, branchId, operation:'catalog.category.update', key:idempotencyKey,
    request:{ categoryId, name, trackingPolicy }, resourceType:'category', now });
}

export function updateCatalogUnit(db, {
  actorUserId, branchId, unitId, name, symbol,
  requestId = randomUUID(), idempotencyKey = null, now = new Date().toISOString()
}) {
  return transaction(db, () => {
    assertPermission(db, { userId:actorUserId, permissionCode:'catalog.product.manage', branchId });
    const current = db.prepare('SELECT id,code,name,symbol,is_active FROM units WHERE id=?').get(unitId);
    if (!current || current.is_active !== 1) throw new Error('Unit is unavailable.');
    const nextName = name === undefined ? current.name : requireText(name, 'unit name', 128);
    const nextSymbol = symbol === undefined ? current.symbol :
      (symbol === null ? null : requireText(symbol, 'unit symbol', 24));
    db.prepare('UPDATE units SET name=?,symbol=?,updated_at=? WHERE id=?')
      .run(nextName, nextSymbol, now, unitId);
    appendAuditEvent(db, {
      actorUserId, branchId, action:'catalog.unit.updated', entityType:'unit',
      entityId:unitId, before:{name:current.name,symbol:current.symbol},
      after:{name:nextName,symbol:nextSymbol}, requestId, occurredAt:now
    });
    return { id:unitId, name:nextName, symbol:nextSymbol };
  }, { actorUserId, branchId, operation:'catalog.unit.update', key:idempotencyKey,
    request:{ unitId, name, symbol }, resourceType:'unit', now });
}


export function lookupCatalogBarcode(db, { code, at = new Date().toISOString() }) {
  const normalizedCode = normalizeLookupCode(code, 'barcode');
  const when = timestamp(at, 'at');
  const row = db.prepare(`SELECT b.id AS barcode_id,b.code,p.id AS product_id,p.sku,p.name,
    pu.id AS product_unit_id,pu.unit_id,pu.to_base_numerator,pu.to_base_denominator,
    pu.version_no,u.code AS unit_code,u.name AS unit_name
    FROM barcodes b
    JOIN products p ON p.id=b.product_id
    JOIN product_units pu ON pu.id=b.product_unit_id AND pu.product_id=b.product_id
    JOIN units u ON u.id=pu.unit_id
    WHERE b.normalized_code=? AND b.is_active=1
      AND b.valid_from<=? AND (b.valid_to IS NULL OR b.valid_to>?)
      AND p.is_active=1 AND pu.valid_from<=? AND (pu.valid_to IS NULL OR pu.valid_to>?)
      AND u.is_active=1
    LIMIT 1`).get(normalizedCode, when, when, when, when);
  if (!row) return null;
  return {
    barcodeId:row.barcode_id, code:row.code,
    product:{ id:row.product_id, sku:row.sku, name:row.name },
    productUnit:{ id:row.product_unit_id, unitId:row.unit_id, unitCode:row.unit_code,
      unitName:row.unit_name, versionNo:row.version_no,
      numerator:String(row.to_base_numerator), denominator:String(row.to_base_denominator) }
  };
}
