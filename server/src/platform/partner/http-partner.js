import { authenticateSession, AuthenticationError, verifyCsrfToken } from '../auth/authentication.js';
import { authorizePlatformRequest, PlatformPolicyError } from '../runtime/request-policy.js';
import { AuthorizationError } from '../services/authorization.js';
import {
  PartnerError, requireApprovedPartner, partnerDirectory, partnerWholesaleCatalog,
  createWholesalePurchase, createExchangeRequest, listInbox, listOwnActivity, decideInboundRequest,
  routeCustomerOrderToPartner, routeTreatmentRequestToPartner, listRoutingQueue
} from './service.js';
import { OrderConflictError, OrderIdempotencyConflictError } from '../orders/service.js';
import { authenticatePartnerApiKey, assertApiKeyScope, createPartnerApiKey,
  listPartnerApiKeys, revokePartnerApiKey } from './keys.js';
import { configurePartnerWebhook, getPartnerWebhookStatus, drainPartnerWebhookDeliveries } from './webhooks.js';
import { listPartnerItemMaps } from './item-map.js';
import { createExternalInboundRequest } from './external-api.js';
import { decideInboundRequestByApiKey } from './service.js';

function response(status, body) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }, body };
}
function originAllowed(origin, allowedOrigins) {
  if (typeof origin !== 'string') return false;
  try { if (new URL(origin).origin !== origin) return false; }
  catch { return false; }
  return allowedOrigins.includes(origin);
}
function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}
function idempotency(headers) {
  const value = headers['idempotency-key'];
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    throw new TypeError('An Idempotency-Key header between 8 and 128 characters is required.');
  }
  return value;
}

/** Verified session + Origin/CSRF gate; partner role comes only from entity_profiles. */
export function createPartnerHttpHandlers(db, {
  allowedOrigins, secureCookies = true, clock = () => new Date(),
  sessionClock = () => new Date(), onError = () => {},
  webhookSecretKey = null, webhookFetcher = null, webhookResolver = null
} = {}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  const cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session';

  function authorize(headers, method, nowIso, sessionClock) {
    const token = readCookie(headers.cookie, cookieName);
    if (!token) { const error = new Error('UNAUTHENTICATED'); error.status = 401; throw error; }
    const identity = authenticateSession(db, { token, now: sessionClock().toISOString() });
    if (method !== 'GET') {
      if (!originAllowed(headers.origin, allowedOrigins)) {
        const error = new Error('ORIGIN_REJECTED'); error.status = 403; throw error;
      }
      if (!verifyCsrfToken(db, { sessionId: identity.sessionId, csrfToken: headers['x-csrf-token'] })) {
        const error = new Error('CSRF_REJECTED'); error.status = 403; throw error;
      }
    }
    const profile = requireApprovedPartner(db, identity.userId);
    return { identity, profile };
  }

  const drainWebhooks = (now) => (webhookSecretKey && webhookFetcher)
    ? drainPartnerWebhookDeliveries(db, { now, fetcher: webhookFetcher,
        resolver: webhookResolver, secretKey: webhookSecretKey })
    : Promise.resolve([]);

  return async function handlePartner({ method, path, headers = {}, body = {}, query = {}, now: requestClock = null }) {
    const nowIso = () => (typeof requestClock === 'function' ? requestClock() : clock()).toISOString();
    try {
      const decisionMatch = /^\/api\/v1\/partner\/inbox\/([^/]+)\/decision$/.exec(path);
      // API-key surface: isolated to the key's own partner_profile_id, with
      // scopes, never sessions, user_roles, other partners or admin routes.
      if (headers.authorization !== undefined || /^Bearer\s+/i.test(String(headers.Authorization || ''))) {
        const authHeader = headers.authorization ?? headers.Authorization;
        let apiKey, profile;
        try {
          ({ apiKey, profile } = authenticatePartnerApiKey(db, {
            authorization: authHeader, headers, now: nowIso()
          }));
        } catch (error) {
          if (error instanceof PartnerError) return response(error.status, { error: error.code, message: error.message,
        ...(error.rawCode ? { rawCode: error.rawCode } : {}) });
          throw error;
        }
        if (!path.startsWith('/api/v1/partner/')) {
          throw new PartnerError('API_KEY_SCOPE_DENIED', 403, 'مفتاح الواجهة مخصص لمسار الشريك فقط.');
        }
        if (path === '/api/v1/partner/inbox' && method === 'GET') {
          assertApiKeyScope(apiKey, 'inbound:read');
          return response(200, listInbox(db, { profile,
            status: typeof query.status === 'string' ? query.status : 'pending',
            limit: query.limit === undefined ? 50 : Number(query.limit), now: nowIso() }));
        }
        if (path === '/api/v1/partner/catalog' && method === 'GET') {
          assertApiKeyScope(apiKey, 'catalog:read');
          return response(200, { items: partnerWholesaleCatalog(db, {
            currencyCode: typeof query.currencyCode === 'string' ? query.currencyCode : 'YER',
            search: typeof query.search === 'string' ? query.search : '',
            limit: query.limit === undefined ? 50 : Number(query.limit)
          }) });
        }
        if (decisionMatch && method === 'POST') {
          let requestId;
          try { requestId = decodeURIComponent(decisionMatch[1]); }
          catch { return response(400, { error: 'INVALID_REQUEST_ID' }); }
          const shaped = decideInboundRequestByApiKey(db, {
            apiKey, profile, requestId, decision: body.decision, reason: body.reason,
            idempotencyKey: idempotency(headers), now: nowIso()
          });
          Promise.resolve(drainWebhooks(nowIso())).catch(() => {});
          return response(200, { request: shaped });
        }
        if (path === '/api/v1/partner/external-inbox' && method === 'POST') {
          const shaped = createExternalInboundRequest(db, {
            apiKey, profile, externalRef: body.externalRef, lines: body.lines,
            currencyCode: body.currencyCode, now: nowIso()
          });
          Promise.resolve(drainWebhooks(nowIso())).catch(() => {});
          return response(201, { request: shaped });
        }
        return response(404, { error: 'NOT_FOUND' });
      }
      // Human partner portal session endpoints (never reachable by API keys).
      if (path === '/api/v1/partner/api-keys' && method === 'GET') {
        const { profile } = authorize(headers, method, nowIso, sessionClock);
        return response(200, { keys: listPartnerApiKeys(db, { profile }) });
      }
      if (path === '/api/v1/partner/api-keys' && method === 'POST') {
        const { identity, profile } = authorize(headers, method, nowIso, sessionClock);
        return response(201, createPartnerApiKey(db, { actorUserId: identity.userId, profile,
          label: body.label, scopes: body.scopes, allowedIps: body.allowedIps, now: nowIso() }));
      }
      if (/^\/api\/v1\/partner\/api-keys\/([^/]+)\/revoke$/.test(path) && method === 'POST') {
        const { identity, profile } = authorize(headers, method, nowIso, sessionClock);
        const keyId = decodeURIComponent(/^\/api\/v1\/partner\/api-keys\/([^/]+)\/revoke$/.exec(path)[1]);
        return response(200, revokePartnerApiKey(db, { actorUserId: identity.userId, profile, keyId, now: nowIso() }));
      }
      if (path === '/api/v1/partner/webhook' && method === 'GET') {
        const { profile } = authorize(headers, method, nowIso, sessionClock);
        return response(200, getPartnerWebhookStatus(db, { profile }));
      }
      if (path === '/api/v1/partner/webhook' && method === 'PATCH') {
        const { identity, profile } = authorize(headers, method, nowIso, sessionClock);
        if (!webhookSecretKey) throw new PartnerError('WEBHOOK_UNAVAILABLE', 503, 'توقيع Webhook غير مهيأ على الخادم.');
        const result = await configurePartnerWebhook(db, {
          actorUserId: identity.userId, profile, url: body.url, events: body.events,
          isActive: body.isActive, secretKey: webhookSecretKey, resolver: webhookResolver, now: nowIso()
        });
        Promise.resolve(drainWebhooks(nowIso())).catch(() => {});
        return response(200, result);
      }
      if (path === '/api/v1/partner/item-map-options' && method === 'GET') {
        authorize(headers, method, nowIso, sessionClock);
        return response(200, { options: listPartnerItemMaps(db).options });
      }
      /* Staff/admin routing dashboard: session + partner_requests.route permission. */
      if (path === '/api/v1/partner/routing-queue' && method === 'GET') {
        const { branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'partner_requests.route',
          requestedBranchId: typeof query.branchId === 'string' && query.branchId ? query.branchId : null,
          now: sessionClock().toISOString()
        });
        return response(200, listRoutingQueue(db, {
          branchId: branch.id, limit: query.limit === undefined ? 50 : Number(query.limit), now: nowIso()
        }));
      }
      if (path === '/api/v1/partner/route' && method === 'POST') {
        const { identity, branch } = authorizePlatformRequest(db, {
          method, headers, allowedOrigins, cookieName,
          permissionCode: 'partner_requests.route',
          requestedBranchId: typeof body.branchId === 'string' && body.branchId ? body.branchId : null,
          now: sessionClock().toISOString()
        });
        const branchId = body.branchId || branch?.id;
        if (!branchId) return response(403, { error: 'BRANCH_REQUIRED' });
        if (body.sourceType !== 'customer_order' && body.sourceType !== 'treatment_request') {
          return response(400, { error: 'INVALID_SOURCE_TYPE' });
        }
        const common = {
          actorUserId: identity.userId, branchId,
          sourceId: body.sourceId, partnerProfileId: body.partnerProfileId,
          idempotencyKey: idempotency(headers), now: nowIso()
        };
        const routed = body.sourceType === 'customer_order'
          ? routeCustomerOrderToPartner(db, { ...common, orderId: body.sourceId })
          : routeTreatmentRequestToPartner(db, { ...common, requestId: body.sourceId,
            consentGranted: body.consentGranted });
        return response(201, { request: routed });
      }
      if (path === '/api/v1/partner/directory' && method === 'GET') {
        const { profile } = authorize(headers, method, nowIso, sessionClock);
        return response(200, { partners: partnerDirectory(db, { profileId: profile.id }) });
      }
      if (path === '/api/v1/partner/catalog' && method === 'GET') {
        authorize(headers, method, nowIso, sessionClock);
        return response(200, { items: partnerWholesaleCatalog(db, {
          currencyCode: typeof query.currencyCode === 'string' ? query.currencyCode : 'YER',
          search: typeof query.search === 'string' ? query.search : '',
          limit: query.limit === undefined ? 50 : Number(query.limit)
        }) });
      }
      if (path === '/api/v1/partner/inbox' && method === 'GET') {
        const { profile } = authorize(headers, method, nowIso, sessionClock);
        return response(200, listInbox(db, { profile,
          status: typeof query.status === 'string' ? query.status : 'pending',
          limit: query.limit === undefined ? 50 : Number(query.limit), now: nowIso() }));
      }
      if (decisionMatch && method === 'POST') {
        const { identity, profile } = authorize(headers, method, nowIso, sessionClock);
        let requestId;
        try { requestId = decodeURIComponent(decisionMatch[1]); }
        catch { return response(400, { error: 'INVALID_REQUEST_ID' }); }
        return response(200, { request: decideInboundRequest(db, {
          actorUserId: identity.userId, profile, requestId,
          decision: body.decision, reason: body.reason,
          idempotencyKey: idempotency(headers), now: nowIso()
        }) });
      }
      if (path === '/api/v1/partner/purchases' && method === 'GET') {
        const { profile } = authorize(headers, method, nowIso, sessionClock);
        return response(200, listOwnActivity(db, { profile,
          limit: query.limit === undefined ? 50 : Number(query.limit), now: nowIso() }));
      }
      if (path === '/api/v1/partner/purchases' && method === 'POST') {
        const { identity, profile } = authorize(headers, method, nowIso, sessionClock);
        const branchId = typeof body.branchId === 'string' && body.branchId
          ? body.branchId : db.prepare('SELECT id FROM branches WHERE is_default=1 AND is_active=1').get()?.id;
        if (!branchId) return response(409, { error: 'BRANCH_UNAVAILABLE', message: 'لا يوجد فرع نشط لاستلام الطلب.' });
        return response(201, { order: createWholesalePurchase(db, {
          actorUserId: identity.userId, branchId, profile,
          lines: body.lines, deliveryNotes: body.deliveryNotes,
          idempotencyKey: idempotency(headers), now: nowIso()
        }) });
      }
      if (path === '/api/v1/partner/exchanges' && method === 'POST') {
        const { identity, profile } = authorize(headers, method, nowIso, sessionClock);
        return response(201, { request: createExchangeRequest(db, {
          actorUserId: identity.userId, profile,
          targetProfileId: body.targetProfileId, lines: body.lines,
          currencyCode: body.currencyCode, note: body.note,
          idempotencyKey: idempotency(headers), now: nowIso()
        }) });
      }
      return response(404, { error: 'NOT_FOUND' });
    } catch (error) {
      onError(error);
      if (error instanceof PartnerError) return response(error.status, { error: error.code, message: error.message,
        ...(error.rawCode ? { rawCode: error.rawCode } : {}) });
      if (error instanceof PlatformPolicyError) return response(error.status, { error: error.code, message: error.message });
      if (error instanceof AuthorizationError) return response(403, { error: 'FORBIDDEN' });
      if (error instanceof OrderIdempotencyConflictError) return response(409, { error: 'IDEMPOTENCY_CONFLICT' });
      if (error instanceof OrderConflictError) return response(409, { error: 'ORDER_CONFLICT', message: error.message });
      if (error instanceof AuthenticationError || error?.status === 401) return response(401, { error: 'UNAUTHENTICATED' });
      if (error?.status === 403 && ['ORIGIN_REJECTED', 'CSRF_REJECTED'].includes(error.message)) {
        return response(403, { error: error.message });
      }
      if (error instanceof TypeError || error instanceof RangeError) {
        return response(400, { error: 'INVALID_PARTNER_REQUEST', message: error.message });
      }
      if (/UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint/.test(String(error?.message || ''))) {
        return response(409, { error: 'PARTNER_CONFLICT' });
      }
      return response(500, { error: 'INTERNAL_ERROR' });
    }
  };
}
