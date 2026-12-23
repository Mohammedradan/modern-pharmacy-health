import { normalizeLookupCode } from './quantity.js';
import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError } from '../runtime/request-policy.js';
import { resolveActiveBranchId } from '../services/branches.js';
import { hasPermission } from '../services/authorization.js';
import { IdempotencyConflictError } from './service.js';
import {
  createCatalogUnit, createCatalogCategory, createCatalogProduct,
  addProductUnitVersion, addProductBarcode, setGlobalProductPrice,
  setBranchProductPrice, setWholesaleProductPrice, listWholesalePrices, listCatalogProducts, setCatalogProductStatus,
  updateCatalogProduct, updateCatalogCategory, updateCatalogUnit, deactivateCatalogCategory, deactivateCatalogUnit,
  reactivateCatalogCategory, reactivateCatalogUnit, hasInventoryHistory, lookupCatalogBarcode
} from './service.js';

function response(status, body) {
  return { status, headers: { 'cache-control':'no-store', 'content-type':'application/json; charset=utf-8' }, body };
}

function requireIdempotencyKey(headers) {
  const key = headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
    throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
  }
  return key;
}

function mapError(error, onError) {
  onError(error);
  if (error instanceof IdempotencyConflictError) {
    return response(409, { error:'IDEMPOTENCY_CONFLICT', message:'مفتاح الطلب مستخدم لعملية مختلفة أو غير مكتملة.' });
  }
  if (error?.code === 'FORBIDDEN') return response(403, { error:'FORBIDDEN', message:'ليست لديك صلاحية أرشفة أو إعادة تفعيل الصنف على مستوى الكتالوج.' });
  if (error instanceof PlatformPolicyError) {
    return response(error.status, { error:error.code, message:error.message });
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    return response(400, { error:'INVALID_CATALOG_REQUEST', message:'بيانات الكتالوج غير صالحة.' });
  }
  if (/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint|overlapping/.test(String(error?.message || ''))) {
    return response(409, { error:'CATALOG_CONFLICT', message:'يتعارض التغيير مع بيانات موجودة أو فترة سارية.' });
  }
  if (/unavailable|cannot weaken|must start after|must remain exactly|not available|still assigned|still used|cannot be strengthened|on-hand or reserved stock|active stock reservation|open order|draft goods receipt|لا يمكن/i.test(String(error?.message || ''))) {
    return response(409, { error:'CATALOG_CHANGE_REJECTED', message: error.message || 'تعذر تنفيذ التغيير بسبب حالة المنتج أو الوحدة.' });
  }
  return response(500, { error:'INTERNAL_ERROR' });
}

export function createCatalogHttpHandlers(db, {
  allowedOrigins, secureCookies = true, clock = () => new Date(),
  requestId = () => randomUUID(), onError = () => {}
}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  const cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session';

  return async function handleCatalog({ method, path, headers = {}, body = {}, query = {} }) {
    function authorizeWrite(permissionCode, requestedBranchId = null) {
      const auth = authorizePlatformRequest(db, {
        method, headers, allowedOrigins, cookieName, permissionCode, requestedBranchId, now:clock().toISOString()
      });
      // Optional precondition for editors opened before a branch switch (including explicit price URLs).
      if (body.expectedBranchId !== undefined && (body.expectedBranchId !== auth.branch.id ||
          (requestedBranchId !== null && requestedBranchId !== resolveActiveBranchId(db, auth.identity.userId)))) {
        throw new PlatformPolicyError(409, 'BRANCH_CHANGED', 'تغيّر الفرع النشط. أعد تحميل الدليل.');
      }
      return auth;
    }
    const unitCollection = path === '/api/v1/catalog/units';
    const categoryCollection = path === '/api/v1/catalog/categories';
    const productCollection = path === '/api/v1/catalog/products';
    const barcodeLookupMatch = /^\/api\/v1\/catalog\/barcodes\/([^/]+)$/.exec(path);
    const branchPriceMatch = /^\/api\/v1\/branches\/([^/]+)\/catalog\/products\/([^/]+)\/prices$/.exec(path);
    const unitMatch = /^\/api\/v1\/catalog\/products\/([^/]+)\/units$/.exec(path);
    const barcodeMatch = /^\/api\/v1\/catalog\/products\/([^/]+)\/barcodes$/.exec(path);
    const priceMatch = /^\/api\/v1\/catalog\/products\/([^/]+)\/prices$/.exec(path);
    const wholesalePriceMatch = /^\/api\/v1\/catalog\/products\/([^/]+)\/wholesale-prices$/.exec(path);
    const categoryMatch = /^\/api\/v1\/catalog\/categories\/([^/]+)$/.exec(path);
    const unitIdMatch = /^\/api\/v1\/catalog\/units\/([^/]+)$/.exec(path);
    const productMatch = /^\/api\/v1\/catalog\/products\/([^/]+)$/.exec(path);
    const categoryStatusMatch = /^\/api\/v1\/catalog\/categories\/([^/]+)\/status$/.exec(path);
    const unitStatusMatch = /^\/api\/v1\/catalog\/units\/([^/]+)\/status$/.exec(path);
    const statusMatch = /^\/api\/v1\/catalog\/products\/([^/]+)\/status$/.exec(path);

    try {

      if (barcodeLookupMatch && method === 'GET') {
        authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode:'catalog.product.read', now:clock().toISOString()
        });
        const barcode = lookupCatalogBarcode(db, {
          code:decodeURIComponent(barcodeLookupMatch[1]), at:clock().toISOString()
        });
        return barcode ? response(200, { barcode }) : response(404, { error:'BARCODE_NOT_FOUND' });
      }
      if (method === 'GET' && productCollection) {
        const { branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode:'catalog.product.read', now:clock().toISOString()
        });
        const limitValue = query.limit === undefined ? 50 : Number(query.limit);
        if (query.active !== undefined && !['0','1'].includes(query.active)) throw new TypeError('Invalid status');
        const products = listCatalogProducts(db, {
          categoryId: query.categoryId || null,
          active: query.active === undefined ? null : Number(query.active),
          search: typeof query.search === 'string' ? query.search : '',
          limit: limitValue,
          afterSku: typeof query.afterSku === 'string' ? query.afterSku : null
        });
        return response(200, { branchId:branch?.id ?? null, products });
      }
      if (method === 'GET' && unitCollection) {
        authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode:'catalog.product.read', now:clock().toISOString()
        });
        const after = query.afterCode === undefined ? null : normalizeLookupCode(query.afterCode);
        const includeInactive = query.includeInactive === '1' || query.includeInactive === 'true';
        return response(200, { units:db.prepare(`SELECT id,code,name,symbol,precision_policy AS precisionPolicy,is_active AS isActive
          FROM units WHERE (? OR is_active=1) AND (? IS NULL OR normalized_code>?)
          ORDER BY normalized_code,id LIMIT 100`).all(Number(includeInactive),after,after) });
      }
      if (method === 'GET' && categoryCollection) {
        authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode:'catalog.product.read', now:clock().toISOString()
        });
        const after = query.afterCode === undefined ? null : normalizeLookupCode(query.afterCode);
        const includeInactive = query.includeInactive === '1' || query.includeInactive === 'true';
        return response(200, { categories:db.prepare(`SELECT id,parent_id AS parentId,code,name,tracking_policy AS trackingPolicy,is_active AS isActive
          FROM categories WHERE (? OR is_active=1) AND (? IS NULL OR normalized_code>?)
          ORDER BY normalized_code,id LIMIT 100`).all(Number(includeInactive),after,after) });
      }
      if (method === 'POST' && unitCollection) {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(201, { unit:createCatalogUnit(db, {
          ...body, actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (method === 'POST' && categoryCollection) {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(201, { category:createCatalogCategory(db, {
          ...body, actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (method === 'POST' && productCollection) {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(201, { product:createCatalogProduct(db, {
          ...body, actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (productMatch && method === 'GET') {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode:'catalog.product.read', now:clock().toISOString()
        });
        const productId=decodeURIComponent(productMatch[1]);
        const product=db.prepare(`SELECT id,sku,name,generic_name AS genericName,category_id AS categoryId,
          base_unit_id AS baseUnitId,tracking_policy AS trackingPolicy,is_splittable AS isSplittable,
          requires_prescription AS requiresPrescription,is_active AS isActive,created_at AS createdAt,updated_at AS updatedAt
          FROM products WHERE id=?`).get(productId);
        if(!product) return response(404,{error:'PRODUCT_NOT_FOUND'});
        product.requiresPrescription=product.requiresPrescription===1;
        product.isActive=product.isActive===1;
        product.canManageLifecycle=hasPermission(db,{userId:identity.userId,permissionCode:'catalog.product.archive'});
        product.hasInventoryHistory=hasInventoryHistory(db,productId);
        product.baseUnitLocked=true;
        const units=db.prepare(`SELECT pu.id,pu.unit_id AS unitId,u.code,u.name,u.symbol,
          pu.version_no AS versionNo,CAST(pu.to_base_numerator AS TEXT) AS toBaseNumerator,
          CAST(pu.to_base_denominator AS TEXT) AS toBaseDenominator,pu.is_base AS isBase,
          pu.can_purchase AS canPurchase,pu.can_sell AS canSell,pu.can_sell AS canSell,pu.valid_from AS validFrom,pu.valid_to AS validTo,
          u.precision_policy AS precisionPolicy
          FROM product_units pu JOIN units u ON u.id=pu.unit_id
          WHERE pu.product_id=? ORDER BY pu.is_base DESC,u.code,pu.version_no DESC`).all(productId);
        const at=clock().toISOString();
        const barcodes=db.prepare(`SELECT b.id,b.code,b.product_unit_id AS productUnitId,b.is_primary AS isPrimary,
          b.valid_from AS validFrom,b.valid_to AS validTo
          FROM barcodes b WHERE b.product_id=? AND b.is_active=1 AND b.valid_from<=?
            AND (b.valid_to IS NULL OR b.valid_to>?)
          ORDER BY b.is_primary DESC,b.code,b.valid_from DESC`).all(productId,at,at);
        const prices=db.prepare(`SELECT pu.id AS productUnitId,u.name AS unitName,c.code AS currencyCode,
          c.minor_unit_scale AS minorUnitScale,
          CAST(COALESCE(bp.amount_minor,pp.amount_minor) AS TEXT) AS amountMinor,
          CASE WHEN bp.id IS NOT NULL THEN 'branch' ELSE 'global' END AS source
          FROM product_units pu JOIN units u ON u.id=pu.unit_id
          JOIN currencies c ON c.is_active=1
          LEFT JOIN branch_prices bp ON bp.branch_id=? AND bp.product_id=pu.product_id
            AND bp.product_unit_id=pu.id AND bp.currency_code=c.code
            AND bp.valid_from<=? AND (bp.valid_to IS NULL OR bp.valid_to>?)
          LEFT JOIN product_prices pp ON pp.product_id=pu.product_id AND pp.product_unit_id=pu.id
            AND pp.currency_code=c.code AND pp.valid_from<=? AND (pp.valid_to IS NULL OR pp.valid_to>?)
          WHERE pu.product_id=? AND pu.valid_to IS NULL AND (bp.id IS NOT NULL OR pp.id IS NOT NULL)
          ORDER BY u.code,c.code`).all(branch.id,at,at,at,at,productId);
        const wholesalePrices = listWholesalePrices(db, productId, at);
        const currencies=db.prepare('SELECT code,name,minor_unit_scale AS minorUnitScale FROM currencies WHERE is_active=1 ORDER BY code').all();
        return response(200,{branchId:branch.id,product,units,barcodes,prices,wholesalePrices,currencies});
      }
      if (unitMatch && method === 'GET') {
        authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode:'catalog.product.read', now:clock().toISOString()
        });
        const productId=decodeURIComponent(unitMatch[1]);
        const product=db.prepare('SELECT id FROM products WHERE id=? AND is_active=1').get(productId);
        if(!product) return response(404,{error:'PRODUCT_NOT_FOUND'});
        const units=db.prepare(`SELECT pu.id,pu.unit_id AS unitId,u.code,u.name,u.symbol,
          pu.version_no AS versionNo,CAST(pu.to_base_numerator AS TEXT) AS toBaseNumerator,
          CAST(pu.to_base_denominator AS TEXT) AS toBaseDenominator,pu.can_purchase AS canPurchase,
          pu.valid_from AS validFrom,pu.valid_to AS validTo,u.precision_policy AS precisionPolicy
          FROM product_units pu JOIN units u ON u.id=pu.unit_id
          WHERE pu.product_id=? AND (pu.can_purchase=1 OR pu.can_sell=1) AND u.is_active=1
          ORDER BY pu.is_base DESC,u.code,pu.version_no DESC`).all(productId);
        return response(200,{productId,units});
      }
      if (unitMatch && method === 'POST') {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(201, { productUnit:addProductUnitVersion(db, {
          ...body, productId:decodeURIComponent(unitMatch[1]),
          actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (barcodeMatch && method === 'POST') {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(201, { barcode:addProductBarcode(db, {
          ...body, productId:decodeURIComponent(barcodeMatch[1]),
          actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (priceMatch && method === 'POST') {
        const { identity, branch } = authorizeWrite('catalog.price.change');
        return response(201, { price:setGlobalProductPrice(db, {
          ...body, productId:decodeURIComponent(priceMatch[1]),
          actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (wholesalePriceMatch && method === 'POST') {
        const { identity, branch } = authorizeWrite('catalog.price.change');
        return response(201, { price: setWholesaleProductPrice(db, {
          ...body, productId:decodeURIComponent(wholesalePriceMatch[1]),
          actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (branchPriceMatch && method === 'POST') {
        const branchId = decodeURIComponent(branchPriceMatch[1]);
        const { identity, branch } = authorizeWrite('catalog.price.change', branchId);
        return response(201, { price:setBranchProductPrice(db, {
          ...body, productId:decodeURIComponent(branchPriceMatch[2]),
          actorUserId:identity.userId, branchId:branch.id,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }


      if (categoryMatch && method === 'PATCH') {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(200, { category:updateCatalogCategory(db, {
          ...body, actorUserId:identity.userId, branchId:branch.id,
          categoryId:decodeURIComponent(categoryMatch[1]),
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (unitIdMatch && method === 'PATCH') {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(200, { unit:updateCatalogUnit(db, {
          ...body, actorUserId:identity.userId, branchId:branch.id,
          unitId:decodeURIComponent(unitIdMatch[1]),
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (productMatch && method === 'PATCH') {
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(200, { product:updateCatalogProduct(db, {
          ...body, actorUserId:identity.userId, branchId:branch.id,
          productId:decodeURIComponent(productMatch[1]),
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      if (categoryStatusMatch && method === 'PATCH') {
        if (typeof body.isActive !== 'boolean') return response(400, { error:'INVALID_CATEGORY_STATUS' });
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        const categoryId = decodeURIComponent(categoryStatusMatch[1]);
        const result = body.isActive
          ? reactivateCatalogCategory(db, { actorUserId:identity.userId, branchId:branch.id, categoryId,
            requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString() })
          : deactivateCatalogCategory(db, { actorUserId:identity.userId, branchId:branch.id, categoryId,
            requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString() });
        return response(200, { result });
      }
      if (unitStatusMatch && method === 'PATCH') {
        if (typeof body.isActive !== 'boolean') return response(400, { error:'INVALID_UNIT_STATUS' });
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        const unitId = decodeURIComponent(unitStatusMatch[1]);
        const result = body.isActive
          ? reactivateCatalogUnit(db, { actorUserId:identity.userId, branchId:branch.id, unitId,
            requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString() })
          : deactivateCatalogUnit(db, { actorUserId:identity.userId, branchId:branch.id, unitId,
            requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString() });
        return response(200, { result });
      }
      if (statusMatch && method === 'PATCH') {
        if (typeof body.isActive !== 'boolean') return response(400, { error:'INVALID_PRODUCT_STATUS' });
        const { identity, branch } = authorizeWrite('catalog.product.manage');
        return response(200, { result:setCatalogProductStatus(db, {
          actorUserId:identity.userId, branchId:branch.id,
          productId:decodeURIComponent(statusMatch[1]), isActive:body.isActive,
          requestId:requestId(), idempotencyKey:requireIdempotencyKey(headers), now:clock().toISOString()
        }) });
      }
      return response(404, { error:'NOT_FOUND' });
    } catch (error) {
      return mapError(error, onError);
    }
  };
}
