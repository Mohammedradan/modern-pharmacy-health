import { isDeepStrictEqual } from 'node:util';
import { resolveActiveBranchId } from '../services/branches.js';
import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission } from '../services/authorization.js';
import { resolveProductPrice } from '../catalog/service.js';
import { convertToBase } from '../catalog/quantity.js';
import { readStoreSettings } from '../services/settings.js';

const MAX = 9_223_372_036_854_775_807n;

export class StorefrontError extends Error {
  constructor(code, message = 'Storefront request is unavailable.') {
    super(message);
    this.name = 'StorefrontError';
    this.code = code;
  }
}

function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value) {
    throw new TypeError('A normalized ISO-8601 timestamp is required.');
  }
  return value;
}

export function getEnabledStorefrontSettings(db, branchId) {
  return db.prepare(`SELECT b.id AS branchId,b.code AS branchCode,b.name AS branchName,
      s.default_currency_code AS currencyCode,c.minor_unit_scale AS minorUnitScale,s.allow_pickup AS allowPickup,
      s.allow_delivery AS allowDelivery,s.pharmacy_display_name AS pharmacyDisplayName,
      s.pharmacy_phone AS pharmacyPhone,s.whatsapp_phone AS whatsappPhone,s.whatsapp_url AS whatsappUrl,
      s.show_demo_banner AS showDemoBanner
    FROM branches b JOIN branch_storefront_settings s ON s.branch_id=b.id
    JOIN currencies c ON c.code=s.default_currency_code
    WHERE b.id=? AND b.is_active=1 AND s.is_enabled=1`).get(branchId) ?? null;
}

export function getStorefrontAvailableBase(db, branchId, productId, at) {
  const statement = db.prepare(`SELECT COALESCE(SUM(
      ib.on_hand_base - COALESCE((
        SELECT SUM(srl.quantity_base)
        FROM stock_reservation_lines srl
        JOIN stock_reservations sr ON sr.id=srl.reservation_id
        WHERE srl.branch_id=ib.branch_id AND srl.location_id=ib.location_id
          AND srl.product_id=ib.product_id AND srl.batch_id=ib.batch_id
          AND sr.status='active' AND sr.expires_at>?
      ),0)
    ),0) AS available_base
    FROM inventory_balances ib
    JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id
    JOIN batches b ON b.id=ib.batch_id AND b.branch_id=ib.branch_id AND b.product_id=ib.product_id
    WHERE ib.branch_id=? AND ib.product_id=? AND sl.location_type='saleable'
      AND sl.is_active=1 AND b.status='active'
      AND (b.expiry_date IS NULL OR b.expiry_date>?)`);
  statement.setReadBigInts(true);
  const row = statement.get(at, branchId, productId, at.slice(0, 10));
  return BigInt(row?.available_base ?? 0);
}

function sellableUnits(db, { branchId, productId, currencyCode, at }) {
  const units = db.prepare(`SELECT pu.id AS productUnitId,pu.unit_id AS unitId,
      u.name AS unitName,u.symbol AS unitSymbol,u.precision_policy AS precisionPolicy,
      CAST(pu.to_base_numerator AS TEXT) AS conversionNumerator,
      CAST(pu.to_base_denominator AS TEXT) AS conversionDenominator,
      pu.is_base AS isBase
    FROM product_units pu JOIN units u ON u.id=pu.unit_id
    WHERE pu.product_id=? AND pu.can_sell=1 AND u.is_active=1
      AND pu.valid_from<=? AND (pu.valid_to IS NULL OR pu.valid_to>?)
    ORDER BY pu.is_base DESC,u.name,pu.id`).all(productId, at, at);
  return units.flatMap(unit => {
    const price = resolveProductPrice(db, {
      branchId, productId, productUnitId: unit.productUnitId, currencyCode, at
    });
    if (!price) return [];
    return [{
      productUnitId: unit.productUnitId, unitId: unit.unitId,
      name: unit.unitName, symbol: unit.unitSymbol,
      precisionPolicy: unit.precisionPolicy,
      conversionNumerator: unit.conversionNumerator,
      conversionDenominator: unit.conversionDenominator,
      isBase: unit.isBase === 1,
      price: { amountMinor: price.amountMinor, currencyCode, source: price.source }
    }];
  });
}

function storefrontDocument(row) {
  return { isEnabled: row?.is_enabled === 1, currencyCode: row?.default_currency_code ?? 'YER',
      allowPickup: row?.allow_pickup !== 0, allowDelivery: row?.allow_delivery !== 0,
      pharmacyDisplayName: row?.pharmacy_display_name ?? '', pharmacyPhone: row?.pharmacy_phone ?? '',
      whatsappPhone: row?.whatsapp_phone ?? '', whatsappUrl: row?.whatsapp_url ?? '', showDemoBanner: row?.show_demo_banner !== 0 };
}

export function readStorefrontManagement(db, { actorUserId, branchId, search = '', afterSku = null }) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'storefront.manage', branchId });
  if (typeof search !== 'string' || search.length > 128 ||
      (afterSku !== null && (typeof afterSku !== 'string' || afterSku.length > 128))) {
    throw new TypeError('Invalid product filter.');
  }
  const row = db.prepare('SELECT * FROM branch_storefront_settings WHERE branch_id=?').get(branchId);
  const query = search.trim().toLowerCase();
  const rows = db.prepare(`SELECT p.id,p.sku,p.name,p.generic_name AS genericName,p.normalized_sku,
      p.is_active AS active,sp.is_visible AS visible
    FROM products p LEFT JOIN branch_storefront_products sp ON sp.product_id=p.id AND sp.branch_id=?
    WHERE (?='' OR instr(lower(p.name),?)>0 OR instr(lower(coalesce(p.generic_name,'')),?)>0 OR instr(p.normalized_sku,?)>0)
      AND (? IS NULL OR p.normalized_sku>?)
    ORDER BY p.normalized_sku LIMIT 51`).all(branchId, query, query, query, query, afterSku, afterSku);
  return {
    settings: storefrontDocument(row),
    products: rows.slice(0, 50).map(({ id, sku, name, genericName, active, visible }) =>
      ({ id, sku, name, genericName, isActive: active === 1, isVisible: visible === 1 })),
    nextCursor: rows.length > 50 ? rows[49].normalized_sku : null
  };
}

export function setStorefrontSettings(db, {
  actorUserId, branchId, isEnabled, defaultCurrencyCode, expectedSettings,
  allowPickup, allowDelivery, pharmacyDisplayName, pharmacyPhone, whatsappPhone, whatsappUrl, showDemoBanner,
  requestId = randomUUID(),
  now = new Date().toISOString()
}) {
  const at = timestamp(now);
  if (typeof isEnabled !== 'boolean') throw new TypeError('isEnabled must be a boolean.');
  const clean = (value, fallback, name, max) => { if (value === undefined) return fallback ?? ''; if (typeof value !== 'string' || value.trim().length > max) throw new TypeError(name + ' is invalid.'); return value.trim(); };
  return (() => {
    db.exec('BEGIN IMMEDIATE');
    try {
      assertPermission(db, { userId: actorUserId, permissionCode: 'storefront.manage', branchId });
      const branch = db.prepare('SELECT id,is_active FROM branches WHERE id=?').get(branchId);
      if (!branch || branch.is_active !== 1) throw new StorefrontError('BRANCH_UNAVAILABLE');
      const current = db.prepare('SELECT * FROM branch_storefront_settings WHERE branch_id=?').get(branchId);
      const currencyCode = defaultCurrencyCode === undefined
        ? (current?.default_currency_code ?? 'YER') : String(defaultCurrencyCode);
      const currency = db.prepare('SELECT code FROM currencies WHERE code=? AND is_active=1').get(currencyCode);
      if (!currency) throw new TypeError('An active storefront currency is required.');
      const pickup = allowPickup === undefined ? (current?.allow_pickup ?? 1) : (allowPickup === true ? 1 : allowPickup === false ? 0 : -1);
      const delivery = allowDelivery === undefined ? (current?.allow_delivery ?? 1) : (allowDelivery === true ? 1 : allowDelivery === false ? 0 : -1);
      if (![0,1].includes(pickup) || ![0,1].includes(delivery) || (pickup === 0 && delivery === 0)) {
        throw new TypeError('At least one storefront fulfillment method must be enabled.');
      }
      const displayName=clean(pharmacyDisplayName,current?.pharmacy_display_name,'pharmacyDisplayName',120);
      const contactPhone=clean(pharmacyPhone,current?.pharmacy_phone,'pharmacyPhone',32);
      const whatsapp=clean(whatsappPhone,current?.whatsapp_phone,'whatsappPhone',32);
      const whatsappLink=clean(whatsappUrl,current?.whatsapp_url,'whatsappUrl',256);
      if(whatsappLink&&!/^https:\/\/(?:wa\.me\/|api\.whatsapp\.com\/)/i.test(whatsappLink))throw new TypeError('whatsappUrl must be an HTTPS WhatsApp link.');
      const demoBanner=showDemoBanner===undefined?(current?.show_demo_banner??1):(showDemoBanner===true?1:showDemoBanner===false?0:-1);
      if(![0,1].includes(demoBanner))throw new TypeError('showDemoBanner must be a boolean.');
      const before = current ? storefrontDocument(current) : null;
      if (expectedSettings !== undefined) {
        if (resolveActiveBranchId(db, actorUserId) !== branchId) throw new StorefrontError('CONTEXT_CHANGED');
        if (!isDeepStrictEqual(expectedSettings, storefrontDocument(current))) throw new StorefrontError('SETTINGS_CHANGED');
      }
      db.prepare(`INSERT INTO branch_storefront_settings(
        branch_id,is_enabled,default_currency_code,allow_pickup,allow_delivery,pharmacy_display_name,
        pharmacy_phone,whatsapp_phone,whatsapp_url,show_demo_banner,updated_by,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(branch_id) DO UPDATE SET is_enabled=excluded.is_enabled,
        default_currency_code=excluded.default_currency_code,allow_pickup=excluded.allow_pickup,
        allow_delivery=excluded.allow_delivery,pharmacy_display_name=excluded.pharmacy_display_name,
        pharmacy_phone=excluded.pharmacy_phone,whatsapp_phone=excluded.whatsapp_phone,whatsapp_url=excluded.whatsapp_url,
        show_demo_banner=excluded.show_demo_banner,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
        .run(branchId,isEnabled?1:0,currencyCode,pickup,delivery,displayName,contactPhone,whatsapp,whatsappLink,demoBanner,actorUserId,at);
      const after={isEnabled,currencyCode,allowPickup:pickup===1,allowDelivery:delivery===1,
        pharmacyDisplayName:displayName,pharmacyPhone:contactPhone,whatsappPhone:whatsapp,whatsappUrl:whatsappLink,showDemoBanner:demoBanner===1};
      appendAuditEvent(db, {
        actorUserId, branchId, action: 'storefront.settings.updated',
        entityType: 'branch_storefront', entityId: branchId,
        before, after, requestId, occurredAt: at
      });
      db.exec('COMMIT');
      return after;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  })();
}

export function setStorefrontProductVisibility(db, {
  actorUserId, branchId, productId, isVisible,
  requestId = randomUUID(), now = new Date().toISOString()
}) {
  const at = timestamp(now);
  if (typeof isVisible !== 'boolean') throw new TypeError('isVisible must be a boolean.');
  db.exec('BEGIN IMMEDIATE');
  try {
    assertPermission(db, { userId: actorUserId, permissionCode: 'storefront.manage', branchId });
    const branch = db.prepare('SELECT id,is_active FROM branches WHERE id=?').get(branchId);
    const product = db.prepare('SELECT id,sku,name,is_active FROM products WHERE id=?').get(productId);
    if (!branch || branch.is_active !== 1 || !product || (isVisible && product.is_active !== 1)) {
      throw new StorefrontError('STOREFRONT_PRODUCT_UNAVAILABLE');
    }
    const settings = db.prepare('SELECT default_currency_code FROM branch_storefront_settings WHERE branch_id=?').get(branchId);
    const currencyCode = settings?.default_currency_code ?? 'YER';
    if (isVisible && sellableUnits(db, { branchId, productId, currencyCode, at }).length === 0) {
      throw new StorefrontError('STOREFRONT_PRICE_REQUIRED',
        'Publish requires at least one current sellable unit with an effective price.');
    }
    const beforeRow = db.prepare('SELECT is_visible FROM branch_storefront_products WHERE branch_id=? AND product_id=?')
      .get(branchId, productId);
    db.prepare(`INSERT INTO branch_storefront_products(branch_id,product_id,is_visible,updated_by,updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(branch_id,product_id) DO UPDATE SET
      is_visible=excluded.is_visible,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
      .run(branchId, productId, isVisible ? 1 : 0, actorUserId, at);
    appendAuditEvent(db, {
      actorUserId, branchId, action: isVisible ? 'storefront.product.published' : 'storefront.product.hidden',
      entityType: 'storefront_product', entityId: productId,
      before: beforeRow ? { isVisible: beforeRow.is_visible === 1 } : null,
      after: { isVisible, sku: product.sku }, requestId, occurredAt: at
    });
    db.exec('COMMIT');
    return { branchId, productId, isVisible };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function listStorefrontBranches(db) {
  return db.prepare(`SELECT b.id,b.code,b.name,s.default_currency_code AS currencyCode,
      c.minor_unit_scale AS minorUnitScale,s.allow_pickup AS allowPickup,s.allow_delivery AS allowDelivery,
      s.pharmacy_display_name AS pharmacyDisplayName,s.pharmacy_phone AS pharmacyPhone,
      s.whatsapp_phone AS whatsappPhone,s.whatsapp_url AS whatsappUrl,s.show_demo_banner AS showDemoBanner
    FROM branches b JOIN branch_storefront_settings s ON s.branch_id=b.id
    JOIN currencies c ON c.code=s.default_currency_code
    WHERE b.is_active=1 AND s.is_enabled=1 ORDER BY b.is_default DESC,b.name,b.code`)
    .all().map(row => ({
      id: row.id, code: row.code, name: row.name, currencyCode: row.currencyCode,
      minorUnitScale: row.minorUnitScale, allowPickup: row.allowPickup === 1, allowDelivery: row.allowDelivery === 1,
      pharmacyDisplayName: row.pharmacyDisplayName || row.name, pharmacyPhone: row.pharmacyPhone || '',
      whatsappPhone: row.whatsappPhone || '', whatsappUrl: row.whatsappUrl || '', showDemoBanner: row.showDemoBanner === 1
    }));
}

export function listStorefrontProducts(db, {
  branchId, search = '', limit = 50, afterSku = null, categoryId = null, workspace = false,
  now = new Date().toISOString()
}) {
  const at = timestamp(now);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('limit must be between 1 and 100.');
  if (typeof search !== 'string' || search.length > 128) throw new TypeError('search must be a string of at most 128 characters.');
  const settings = getEnabledStorefrontSettings(db, branchId);
  if (!settings) throw new StorefrontError('STOREFRONT_UNAVAILABLE');
  const query = search.trim().toLocaleLowerCase();
  const cursor = afterSku === null ? null : String(afterSku).trim().toLocaleLowerCase();
  const rows = db.prepare(`SELECT p.id,p.sku,p.normalized_sku,p.name,p.generic_name,p.category_id,p.search_name,p.requires_prescription,
      c.name AS category_name
    FROM branch_storefront_products sp
    JOIN products p ON p.id=sp.product_id
    LEFT JOIN categories c ON c.id=p.category_id
    WHERE sp.branch_id=? AND sp.is_visible=1 AND p.is_active=1
      AND (?='' OR instr(p.search_name,?)>0 OR instr(COALESCE(p.generic_search_name,''),?)>0 OR instr(p.normalized_sku,?)>0)
      AND (? IS NULL OR p.category_id=?)
      AND (? IS NULL OR p.normalized_sku>?)
    ORDER BY p.normalized_sku,p.id LIMIT ?`)
    .all(branchId, query, query, query, query, categoryId, categoryId, cursor, cursor, workspace ? limit+1 : limit);
  const more = workspace ? rows.length > limit : rows.length === limit;
  if (rows.length > limit) rows.pop();
  const products = rows.map(row => {
    const available = getStorefrontAvailableBase(db, branchId, row.id, at);
    const units = sellableUnits(db, {
      branchId, productId: row.id, currencyCode: settings.currencyCode, at
    }).map(unit => ({
      ...unit,
      isAvailable: unit.precisionPolicy === 'decimal' ? available > 0n :
        available * BigInt(unit.conversionDenominator) >= BigInt(unit.conversionNumerator)
    }));
    return units.length ? {
      id: row.id, name: row.name, genericName: row.generic_name,
      categoryId: row.category_id, categoryName: row.category_name,
      requiresPrescription: row.requires_prescription === 1, units
    } : null;
  }).filter(Boolean);
  return {
    branch: {
      id: settings.branchId, code: settings.branchCode, name: settings.branchName,
      currencyCode: settings.currencyCode, minorUnitScale: settings.minorUnitScale,
      allowPickup: settings.allowPickup === 1, allowDelivery: settings.allowDelivery === 1,
      pharmacyDisplayName: settings.pharmacyDisplayName || settings.branchName, pharmacyPhone: settings.pharmacyPhone || '',
      whatsappPhone: settings.whatsappPhone || '', whatsappUrl: settings.whatsappUrl || '', showDemoBanner: settings.showDemoBanner === 1
    },
    products,
    ...(workspace ? {categories: db.prepare(`SELECT DISTINCT c.id,c.name FROM categories c
      JOIN products p ON p.category_id=c.id AND p.is_active=1
      JOIN branch_storefront_products sp ON sp.product_id=p.id AND sp.is_visible=1
      WHERE sp.branch_id=? ORDER BY c.name,c.id`).all(branchId)} : {}),
    nextCursor: more ? rows.at(-1).normalized_sku : null
  };
}

export function quoteStorefrontCart(db, {
  branchId, lines, workspace = false, now = new Date().toISOString()
}) {
  const at = timestamp(now);
  const settings = getEnabledStorefrontSettings(db, branchId);
  if (!settings) throw new StorefrontError('STOREFRONT_UNAVAILABLE');
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 50) {
    throw new TypeError('A quote must contain between 1 and 50 lines.');
  }
  const seen = new Set();
  let totalMinor = 0n;
  const requestedBaseByProduct = new Map();
  const quotedLines = lines.map(line => {
    const productId = typeof line?.productId === 'string' ? line.productId : '';
    const productUnitId = typeof line?.productUnitId === 'string' ? line.productUnitId : '';
    if (!productId || !productUnitId) throw new TypeError('Each quote line requires a product and sellable unit.');
    const key = productId + ':' + productUnitId;
    if (seen.has(key)) throw new TypeError('Duplicate product units must be combined into one quote line.');
    seen.add(key);
    const row = db.prepare(`SELECT p.id,p.name,p.sku,p.requires_prescription,u.name AS unit_name,pu.id AS product_unit_id,
        pu.version_no,CAST(pu.to_base_numerator AS TEXT) AS conversion_numerator,
        CAST(pu.to_base_denominator AS TEXT) AS conversion_denominator,
        u.precision_policy
      FROM branch_storefront_products sp
      JOIN products p ON p.id=sp.product_id
      JOIN product_units pu ON pu.product_id=p.id
      JOIN units u ON u.id=pu.unit_id
      WHERE sp.branch_id=? AND sp.product_id=? AND sp.is_visible=1 AND p.is_active=1
        AND pu.id=? AND pu.can_sell=1 AND u.is_active=1
        AND pu.valid_from<=? AND (pu.valid_to IS NULL OR pu.valid_to>?)`)
      .get(branchId, productId, productUnitId, at, at);
    if (!row) throw new StorefrontError('STOREFRONT_PRODUCT_UNAVAILABLE');
    const numerator = String(line.quantityNumerator ?? '');
    const denominator = String(line.quantityDenominator ?? '1');
    const baseQuantity = convertToBase({
      quantityNumerator: numerator, quantityDenominator: denominator,
      conversionNumerator: row.conversion_numerator,
      conversionDenominator: row.conversion_denominator,
      precisionPolicy: row.precision_policy
    });
    requestedBaseByProduct.set(productId,(requestedBaseByProduct.get(productId)??0n)+baseQuantity);
    const price = resolveProductPrice(db, {
      branchId, productId, productUnitId, currencyCode: settings.currencyCode, at
    });
    if (!price) throw new StorefrontError('STOREFRONT_PRICE_UNAVAILABLE');
    const qtyNumerator = BigInt(numerator);
    const qtyDenominator = BigInt(denominator);
    const amount = BigInt(price.amountMinor);
    const lineTotal = (amount * qtyNumerator + qtyDenominator / 2n) / qtyDenominator;
    if (lineTotal > MAX || totalMinor + lineTotal > MAX) throw new RangeError('Quote total exceeds supported monetary range.');
    totalMinor += lineTotal;
    return {
      productId, productUnitId, productName: row.name, sku: row.sku,
      quantityNumerator: numerator, quantityDenominator: denominator,
      ...(workspace ? {unitName: row.unit_name, requiresPrescription: row.requires_prescription === 1} : {}),
      requestedBaseQuantity: String(baseQuantity),
      unitPriceMinor: price.amountMinor, lineTotalMinor: lineTotal.toString(),
      currencyCode: settings.currencyCode, priceSource: price.source
    };
  });
  const availability = new Map([...requestedBaseByProduct].map(([productId,requestedBase]) =>
    [productId,getStorefrontAvailableBase(db,branchId,productId,at)>=requestedBase]));
  const allAvailable = [...availability.values()].every(Boolean);
  // Checkout controls come from the admin settings document so the storefront
  // quote, the stored order and the console always agree.
  const storeSettings = readStoreSettings(db);
  const taxMinor = storeSettings.taxRateBp > 0
    ? (totalMinor * BigInt(storeSettings.taxRateBp) + 5000n) / 10000n : 0n;
  return {
    branchId, currencyCode: settings.currencyCode, minorUnitScale: settings.minorUnitScale, quotedAt: at,
    lines: quotedLines.map(line => ({ ...line, available: availability.get(line.productId) })),
    totalMinor: totalMinor.toString(), allAvailable,
    deliveryFeeMinor: String(storeSettings.deliveryFeeMinor),
    minimumOrderMinor: String(storeSettings.minimumOrderMinor),
    taxRateBp: storeSettings.taxRateBp,
    taxMinor: taxMinor.toString(),
    ordersEnabled: storeSettings.ordersEnabled,
    maintenanceMode: storeSettings.maintenanceMode
  };
}
