import { authenticateSession, AuthenticationError, verifyCsrfToken } from '../auth/authentication.js';
import {
  PartnerError, requireApprovedPartner, partnerDirectory, partnerWholesaleCatalog,
  createWholesalePurchase, createExchangeRequest, listInbox, listOwnActivity, decideInboundRequest
} from './service.js';
import { OrderConflictError, OrderIdempotencyConflictError } from '../orders/service.js';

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
  sessionClock = () => new Date(), onError = () => {}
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

  return function handlePartner({ method, path, headers = {}, body = {}, query = {}, now: requestClock = null }) {
    const nowIso = () => (typeof requestClock === 'function' ? requestClock() : clock()).toISOString();
    try {
      const decisionMatch = /^\/api\/v1\/partner\/inbox\/([^/]+)\/decision$/.exec(path);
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
      if (error instanceof PartnerError) return response(error.status, { error: error.code, message: error.message });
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
