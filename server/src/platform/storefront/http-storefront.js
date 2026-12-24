import { randomUUID } from 'node:crypto';
import { authorizePlatformRequest, PlatformPolicyError } from '../runtime/request-policy.js';
import { describeStockShortage } from '../inventory/shortage.js';
import { DEFAULT_RESERVATION_TTL_MS, createStorefrontOrder, OrderConflictError, OrderIdempotencyConflictError } from '../orders/service.js';
import {
  StorefrontError, setStorefrontSettings, setStorefrontProductVisibility, readStorefrontManagement,
  listStorefrontBranches, listStorefrontProducts, quoteStorefrontCart
} from './service.js';
import { readPublicStoreSettings } from '../services/settings.js';

function response(status, body) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }, body };
}

const requestUnits = (db, lines, shortage) => {
  if (!Array.isArray(lines) || !shortage) return [];
  const ids = [...new Set(lines.filter(l => l?.productId === shortage.productId && typeof l?.productUnitId === 'string').map(l => l.productUnitId))];
  if (!ids.length) return [];
  return db.prepare(`SELECT DISTINCT u.name,CAST(pu.to_base_numerator AS TEXT) AS numerator,CAST(pu.to_base_denominator AS TEXT) AS denominator
    FROM product_units pu JOIN units u ON u.id=pu.unit_id
    WHERE pu.product_id=? AND pu.id IN (${ids.map(() => '?').join(',')})`).all(shortage.productId, ...ids);
};

function mapError(error, onError, shortageDetails = () => ({})) {
  if (error instanceof OrderConflictError || error instanceof OrderIdempotencyConflictError) {
    return response(409, { error: error.code || 'ORDER_CONFLICT', message: error.message });
  }
  if (error instanceof PlatformPolicyError) {
    return response(error.status, { error: error.code, message: error.message });
  }
  if (error instanceof StorefrontError) {
    const status = ['STOREFRONT_UNAVAILABLE','STOREFRONT_PRODUCT_UNAVAILABLE','BRANCH_UNAVAILABLE'].includes(error.code) ? 404 : 409;
    return response(status, { error: error.code, message: error.message });
  }
  // Stock shortages are raised as RangeError; match before generic input errors.
  if (/Insufficient eligible stock/.test(String(error?.message || ''))) {
    return response(409, { error: 'INSUFFICIENT_STOCK', ...shortageDetails(error?.shortage) });
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    return response(400, { error: 'INVALID_STOREFRONT_REQUEST', message: error.message });
  }
  onError(error);
  return response(500, { error: 'INTERNAL_ERROR' });
}

export function createStorefrontHttpHandlers(db, {
  allowedOrigins, secureCookies = true, clock = () => new Date(),
  requestId = () => randomUUID(), onError = () => {},
  reservationTtlMs = DEFAULT_RESERVATION_TTL_MS
} = {}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  const cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session';
  const authorize = (method, headers, permissionCode, branchId = null) =>
    authorizePlatformRequest(db, {
      method, headers, allowedOrigins, cookieName, permissionCode,
      ...(branchId ? { requestedBranchId: branchId } : {}),
      now: clock().toISOString()
    });

  return async function handleStorefront({ method, path, headers = {}, body = {}, query = {} }) {
    const branchSettings = /^\/api\/v1\/branches\/([^/]+)\/storefront$/.exec(path);
    const productVisibility = /^\/api\/v1\/branches\/([^/]+)\/storefront\/products\/([^/]+)$/.exec(path);
    const branchProducts = /^\/api\/v1\/storefront\/branches\/([^/]+)\/products$/.exec(path);
    try {
      if (path === '/api/v1/storefront/branches') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        // Public storefront branch discovery is read-only and exposes enabled branches only.
        return response(200, { branches: listStorefrontBranches(db) });
      }
      if (path === '/api/v1/storefront/public-settings') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        // Guest-readable checkout controls: intake switch, fees, tax and announcement.
        return response(200, { settings: readPublicStoreSettings(db) });
      }
      if (branchProducts) {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        // The catalog service returns only published products, sellable prices and boolean availability.
        // It deliberately omits inventory quantities, costs, suppliers and customer data.
        let branchId;
        try { branchId = decodeURIComponent(branchProducts[1]); }
        catch { return response(400, { error: 'INVALID_BRANCH_ID' }); }
        const result = listStorefrontProducts(db, {
          branchId, search: typeof query.search === 'string' ? query.search : '',
          workspace: query.workspace === '1', categoryId: query.categoryId || null,
          limit: query.limit === undefined ? 50 : Number(query.limit),
          afterSku: typeof query.afterSku === 'string' ? query.afterSku : null,
          now: clock().toISOString()
        });
        return response(200, result);
      }
      if (path === '/api/v1/storefront/orders') {
        if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity } = authorize(method, headers, 'customer.self.order');
        if (typeof body.branchId !== 'string' || !body.branchId.trim()) {
          return response(400, { error: 'INVALID_BRANCH_ID' });
        }
        const order = createStorefrontOrder(db, {
          actorUserId: identity.userId, branchId: body.branchId,
          deliveryMethod: body.deliveryMethod,
          deliveryAddress: body.deliveryAddress,
          deliveryNotes: body.deliveryNotes, expectedReview: body.expectedReview,
          lines: body.lines,
          reservationTtlMs,
          idempotencyKey: headers['idempotency-key'],
          now: clock().toISOString()
        });
        return response(201, { order });
      }
      if (path === '/api/v1/storefront/quote') {
        if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const { identity } = authorize(method, headers, 'customer.self.read');
        if (typeof body.branchId !== 'string' || !body.branchId.trim()) {
          return response(400, { error: 'INVALID_BRANCH_ID' });
        }
        return response(200, { ...(query.workspace === '1' ? {viewerId:identity.userId} : {}), quote: quoteStorefrontCart(db, {
          workspace: query.workspace === '1',
          branchId: body.branchId, lines: body.lines, now: clock().toISOString()
        }) });
      }
      if (branchSettings) {
        if (method !== 'PATCH' && method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        let branchId;
        try { branchId = decodeURIComponent(branchSettings[1]); }
        catch { return response(400, { error: 'INVALID_BRANCH_ID' }); }
        const { identity, branch } = authorize(method, headers, 'storefront.manage', branchId);
        if (method === 'GET') return response(200, readStorefrontManagement(db, {
          actorUserId: identity.userId, branchId: branch.id, search: query.search, afterSku: query.afterSku
        }));
        return response(200, { settings: setStorefrontSettings(db, {
          actorUserId: identity.userId, branchId: branch.id,
          expectedSettings: body.expectedSettings, isEnabled: body.isEnabled, defaultCurrencyCode: body.defaultCurrencyCode,
          allowPickup: body.allowPickup, allowDelivery: body.allowDelivery,
          pharmacyDisplayName: body.pharmacyDisplayName, pharmacyPhone: body.pharmacyPhone,
          whatsappPhone: body.whatsappPhone, whatsappUrl: body.whatsappUrl, showDemoBanner: body.showDemoBanner,
          requestId: requestId(), now: clock().toISOString()
        }) });
      }
      if (productVisibility) {
        if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        let branchId, productId;
        try {
          branchId = decodeURIComponent(productVisibility[1]);
          productId = decodeURIComponent(productVisibility[2]);
        } catch { return response(400, { error: 'INVALID_RESOURCE_ID' }); }
        const { identity, branch } = authorize(method, headers, 'storefront.manage', branchId);
        return response(200, { product: setStorefrontProductVisibility(db, {
          actorUserId: identity.userId, branchId: branch.id, productId,
          isVisible: body.isVisible, requestId: requestId(), now: clock().toISOString()
        }) });
      }
      return response(404, { error: 'NOT_FOUND' });
    } catch (error) {
      return mapError(error, onError, shortage => describeStockShortage(db, shortage, requestUnits(db, body?.lines, shortage)));
    }
  };
}
