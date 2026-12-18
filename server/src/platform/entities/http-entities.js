import { getCustomerRegistrationMode } from '../customers/registration.js';
import { randomUUID, createHmac } from 'node:crypto';
import { authenticateSession, createSession, verifyCsrfToken, AuthenticationError } from '../auth/authentication.js';
import { appendAuditEvent } from '../services/audit.js';
import { assertPermission, AuthorizationError } from '../services/authorization.js';
import {
  listCategories, createCategory, updateCategory, getCategory,
  registerEntity, getEntityProfileForUser, updateEntityProfile,
  listEntityProfiles, decideEntityProfile, entityGovernanceCounts, EntityPlatformError
} from './service.js';
import {
  listEntityOffers, createOffer, updateOffer, setOfferPaused, deleteOfferDraft,
  listAdminOffers, adminDecideOffer, adminSetFeatured, adminSetDisplayOrder, adminUpdateOffer, publicOffers
} from './offers.js';

function response(status, body, headers = {}) {
  return { status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers }, body };
}

function originAllowed(origin, allowedOrigins) {
  if (typeof origin !== 'string') return false;
  try {
    if (new URL(origin).origin !== origin) return false;
  } catch { return false; }
  if (allowedOrigins instanceof Set) return allowedOrigins.has(origin);
  return allowedOrigins.includes(origin);
}

function digest(secret, value) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function withOfferCurrencyScales(db, offers) {
  const scales = new Map(db.prepare('SELECT code, minor_unit_scale FROM currencies').all()
    .map(row => [row.code, row.minor_unit_scale]));
  return offers.map(offer => ({ ...offer, minorUnitScale: scales.get(offer.currencyCode) ?? null }));
}

const STATUS_BY_CODE = Object.freeze({
  CATEGORY_EXISTS: 409, CATEGORY_NOT_FOUND: 404, CATEGORY_DISABLED: 403,
  USE_CUSTOMER_FLOW: 400, REGISTRATION_DISABLED: 403,
  ACCOUNT_ALREADY_EXISTS: 409, INVALID_REGISTRATION: 400, INVALID_PHONE: 400,
  INVALID_EMAIL: 400, INVALID_PASSWORD: 400, PROFILE_NOT_FOUND: 404,
  PROFILE_NOT_APPROVED: 403, REVIEW_NOTE_REQUIRED: 400, DECISION_CONFLICT: 409,
  OFFER_NOT_FOUND: 404, OFFER_REJECTED: 409, OFFER_STATUS_INVALID: 409,
  INVALID_QUERY: 400, INVALID_SCHEMA: 400, INVALID_MODULES: 400,
  INVALID_CATEGORY: 400, INVALID_OFFER: 400, INVALID_PROFILE_UPDATE: 400
});

function entityError(error, onError) {
  if (error instanceof EntityPlatformError) {
    const status = STATUS_BY_CODE[error.code] ?? 400;
    return response(status, { error: error.code, message: error.message });
  }
  if (error instanceof AuthorizationError) {
    return response(403, { error: 'FORBIDDEN', message: 'لا تملك صلاحية تنفيذ هذا الإجراء.' });
  }
  if (error instanceof AuthenticationError) return response(401, { error: 'SESSION_INVALID' });
  if (error && error.status === 401) return response(401, { error: 'UNAUTHENTICATED', message: 'تسجيل الدخول مطلوب.' });
  if (error && error.status === 403 && error.message === 'ORIGIN_REJECTED') {
    return response(403, { error: 'ORIGIN_REJECTED', message: 'مصدر الطلب غير مسموح.' });
  }
  if (error && error.status === 403 && error.message === 'CSRF_REJECTED') {
    return response(403, { error: 'CSRF_REJECTED', message: 'رمز حماية الطلب غير صالح.' });
  }
  if (error instanceof TypeError || error instanceof RangeError) {
    return response(400, { error: 'INVALID_REQUEST', message: error.message });
  }
  onError(error);
  return response(500, { error: 'INTERNAL_ERROR' });
}

/**
 * Dynamic multi-category platform API: entity categories, entity profiles,
 * entity offers and the public publication surface. Identity comes only from
 * the verified session cookie; ownership and permissions are re-checked
 * server-side on every read and write.
 */
export function createEntityHttpHandlers(db, {
  allowedOrigins, throttleSecret, secureCookies = true,
  clock = () => new Date(), requestId = () => randomUUID(),
  onError = () => {}
} = {}) {
  if (!db || !Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new TypeError('Database and explicit allowedOrigins are required.');
  }
  if (typeof throttleSecret !== 'string' || throttleSecret.length < 32) {
    throw new TypeError('A random throttleSecret of at least 32 characters is required.');
  }
  const origins = new Set(allowedOrigins);

  // Origin + synchronizer-CSRF gate for mutating requests. GET is exempt.
  function mutatingGate(method, headers, identity) {
    if (method === 'GET' || !identity) return;
    if (!originAllowed(headers.origin, origins)) {
      const err = new Error('ORIGIN_REJECTED'); err.status = 403; throw err;
    }
    if (!verifyCsrfToken(db, { sessionId: identity.sessionId, csrfToken: headers['x-csrf-token'] })) {
      const err = new Error('CSRF_REJECTED'); err.status = 403; throw err;
    }
  }

  const cookieName = secureCookies ? '__Host-pharmacy_session' : 'pharmacy_session';
  const csrfCookieName = secureCookies ? '__Host-pharmacy_csrf' : 'pharmacy_csrf';
  const nowIso = () => clock().toISOString();
  const reqId = () => requestId();

  function readIdentity(headers, now) {
    const token = readCookie(headers.cookie, cookieName);
    if (!token) return null;
    try { return authenticateSession(db, { token, now }); }
    catch { return null; }
  }

  function readIdentityRequired(headers, now) {
    const identity = readIdentity(headers, now);
    if (!identity) {
      const err = new Error('UNAUTHENTICATED'); err.status = 401; throw err;
    }
    return identity;
  }

  function sessionCookies(session, maxAge) {
    return [
      `${cookieName}=${session.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`,
      `${csrfCookieName}=${session.csrfToken}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`
    ];
  }

  function buildProfilePatch(bodyObj) {
    const fields = {};
    if (bodyObj.fields && typeof bodyObj.fields === 'object' && !Array.isArray(bodyObj.fields)) {
      Object.assign(fields, bodyObj.fields);
    }
    for (const key of ['businessName', 'licenseNumber', 'addressText', 'contactPhone']) {
      if (bodyObj[key] !== undefined) fields[key] = bodyObj[key];
    }
    return { fields };
  }

  return async function handleEntity({ method, path, headers = {}, body = {}, query = {}, remoteAddress = 'unknown' }) {
    const now = nowIso();
    try {
      // ----- public bootstrap: categories, required fields, user modules -----
      if (path === '/api/v1/bootstrap/config') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentity(headers, now);
        let entity = null;
        if (identity && query.user === 'me') {
          const profile = getEntityProfileForUser(db, identity.userId);
          if (profile) {
            entity = {
              profileId: profile.profileId,
              categoryCode: profile.categoryCode,
              categoryName: profile.categoryName,
              status: profile.status,
              businessName: profile.businessName,
              landingRoute: profile.landingRoute,
              themeAccent: profile.themeAccent,
              enabledModules: profile.enabledModules,
              autoPublishOffers: profile.autoPublishOffers
            };
          }
        }
        const categories = listCategories(db).map(category => ({
          code: category.code,
          kind: category.code === 'customer' ? 'customer' : 'entity',
          nameAr: category.nameAr,
          description: category.description,
          icon: category.icon,
          allowSelfRegistration: category.allowSelfRegistration,
          requiresAdminApproval: category.requiresAdminApproval,
          autoPublishOffers: category.autoPublishOffers,
          defaultLandingRoute: category.defaultLandingRoute,
          enabledModules: category.enabledModules,
          customFields: category.customFields,
          themeAccent: category.themeAccent
        }));
        // The customer endpoint uses the separate storefront registration policy,
        // not the entity approval flag. Keep the original bootstrap shape for older clients.
        if (query.workspace === '1') {
          const customer = categories.find(c => c.kind === 'customer');
          if (customer) {
            const mode = getCustomerRegistrationMode(db);
            customer.allowSelfRegistration = customer.allowSelfRegistration && mode !== 'disabled';
            customer.requiresAdminApproval = mode === 'manual_approval';
          }
        }
        return response(200, { version: 1, generatedAt: now, categories, user: entity });
      }

      // ----- public published offers (storefront / Android / Windows) -----
      if (path === '/api/v1/public/offers') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const categoryCode = typeof query.category === 'string' && query.category.trim()
          ? query.category.trim() : null;
        const featured = query.featured === '1' || query.featured === 'true';
        const result = publicOffers(db, { categoryCode, featured, now, limit: query.limit === undefined ? 60 : Number(query.limit) });
        if (query.workspace === '1') result.offers = withOfferCurrencyScales(db, result.offers);
        return response(200, result);
      }

      // ----- entity self-registration -----
      if (path === '/api/v1/auth/register-entity') {
        if (method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        if (!originAllowed(headers.origin, origins)) {
          return response(403, { error: 'ORIGIN_REJECTED', message: 'مصدر الطلب غير مسموح.' });
        }
        const allowedFields = new Set(['categoryCode', 'ownerName', 'phone', 'email', 'password', 'fields']);
        if (Object.keys(body ?? {}).some(key => !allowedFields.has(key))) {
          return response(400, { error: 'INVALID_REGISTRATION', message: 'بيانات التسجيل غير صالحة.' });
        }
        const categoryCode = typeof body.categoryCode === 'string' ? body.categoryCode.trim() : '';
        const identifierHash = digest(throttleSecret, 'register-entity:' + categoryCode.slice(0, 120));
        const sourceHash = digest(throttleSecret, 'register-entity-source:' + String(remoteAddress).slice(0, 128));
        const since = new Date(clock().getTime() - 15 * 60 * 1000).toISOString();
        const attempts = db.prepare(`SELECT
          (SELECT count(*) FROM customer_registration_attempts WHERE identifier_hash=? AND attempted_at>?) AS by_identifier,
          (SELECT count(*) FROM customer_registration_attempts WHERE source_hash=? AND attempted_at>?) AS by_source`)
          .get(identifierHash, since, sourceHash, since);
        if (attempts.by_identifier >= 8 || attempts.by_source >= 30) {
          return response(429, { error: 'REGISTRATION_THROTTLED', message: 'محاولات التسجيل كثيرة. حاول لاحقاً.' },
            { 'retry-after': String(15 * 60) });
        }
        db.prepare('DELETE FROM customer_registration_attempts WHERE attempted_at<=?').run(since);
        db.prepare('INSERT INTO customer_registration_attempts(id,identifier_hash,source_hash,attempted_at) VALUES(?,?,?,?)')
          .run(randomUUID(), identifierHash, sourceHash, now);
        try {
          const result = await registerEntity(db, {
            categoryCode, ownerName: body.ownerName, phone: body.phone,
            email: body.email ?? null, password: body.password,
            fields: body.fields ?? {}, requestId: reqId(), now
          });
          if (!result.authenticated) {
            return response(202, { authenticated: false, approvalRequired: true, registrationStatus: 'pending',
              message: 'تم استلام طلب التسجيل. حسابك بانتظار موافقة إدارة المنصة.' });
          }
          const session = createSession(db, {
            userId: result.userId, now, absoluteLifetimeMs: 12 * 60 * 60 * 1000,
            idleLifetimeMs: 30 * 60 * 1000
          });
          appendAuditEvent(db, {
            actorUserId: result.userId, action: 'auth.entity_registration.session_started',
            entityType: 'session', entityId: session.sessionId,
            requestId: reqId(), occurredAt: now
          });
          const maxAge = Math.floor((12 * 60 * 60 * 1000) / 1000);
          return response(201, { authenticated: true, csrfToken: session.csrfToken, expiresAt: session.expiresAt, registrationStatus: 'approved' },
            { 'set-cookie': sessionCookies(session, maxAge) });
        } catch (error) {
          if (error instanceof EntityPlatformError) {
            const status = error.code === 'ACCOUNT_ALREADY_EXISTS' ? 409 : error.code === 'REGISTRATION_DISABLED' ? 403 : 400;
            return response(status, { error: error.code, message: error.message });
          }
          throw error;
        }
      }

      // ----- entity self-service: profile -----
      if (path === '/api/v1/entity/profile') {
        if (method !== 'GET' && method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        const profile = getEntityProfileForUser(db, identity.userId);
        if (!profile) return response(404, { error: 'PROFILE_NOT_FOUND', message: 'لا توجد بيانات جهة مرتبطة بهذا الحساب.' });
        if (method === 'GET') return response(200, { profile });
        const updated = updateEntityProfile(db, { userId: identity.userId, patch: buildProfilePatch(body), requestId: reqId(), now });
        return response(200, { profile: updated });
      }

      // ----- entity self-service: offers -----
      if (path === '/api/v1/entity/offers') {
        if (method !== 'GET' && method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        const profile = getEntityProfileForUser(db, identity.userId);
        if (!profile) return response(404, { error: 'PROFILE_NOT_FOUND', message: 'لا توجد بيانات جهة مرتبطة بهذا الحساب.' });
        if (method === 'GET') {
          const result = listEntityOffers(db, {
            profileId: profile.profileId,
            status: typeof query.status === 'string' ? query.status : 'all',
            limit: query.limit === undefined ? 100 : Number(query.limit),
            offset: query.offset === undefined ? 0 : Number(query.offset)
          });
          if (query.workspace === '1') result.offers = withOfferCurrencyScales(db, result.offers);
          return response(200, result);
        }
        const created = createOffer(db, {
          profileId: profile.profileId,
          title: body.title, description: body.description, kind: body.kind,
          priceMinor: body.priceMinor, discountPercent: body.discountPercent,
          currencyCode: body.currencyCode, targetCategories: body.targetCategories,
          startsAt: body.startsAt, endsAt: body.endsAt, requestId: reqId(), now
        });
        return response(201, { offer: created });
      }

      const offerRoute = /^\/api\/v1\/entity\/offers\/([^/]+)(\/status)?$/.exec(path);
      if (offerRoute) {
        const isStatusRoute = Boolean(offerRoute[2]);
        if (!isStatusRoute && method !== 'PATCH' && method !== 'DELETE') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        if (isStatusRoute && method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        const profile = getEntityProfileForUser(db, identity.userId);
        if (!profile) return response(404, { error: 'PROFILE_NOT_FOUND', message: 'لا توجد بيانات جهة مرتبطة بهذا الحساب.' });
        let offerId;
        try { offerId = decodeURIComponent(offerRoute[1]); } catch { return response(400, { error: 'INVALID_OFFER_ID' }); }
        if (isStatusRoute) {
          const updated = setOfferPaused(db, { profileId: profile.profileId, offerId, action: body.action, now, requestId: reqId() });
          return response(200, { offer: updated });
        }
        if (method === 'DELETE') {
          const result = deleteOfferDraft(db, { profileId: profile.profileId, offerId, now, requestId: reqId() });
          return response(200, result);
        }
        const patch = {};
        for (const key of ['title', 'description', 'kind', 'priceMinor', 'discountPercent', 'currencyCode', 'targetCategories', 'startsAt', 'endsAt']) {
          if (body[key] !== undefined) patch[key] = body[key];
        }
        const updated = updateOffer(db, { profileId: profile.profileId, offerId, patch, requestId: reqId(), now });
        return response(200, { offer: updated });
      }

      // ----- administrator: categories -----
      if (path === '/api/v1/admin/categories') {
        if (method !== 'GET' && method !== 'POST') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        assertPermission(db, { userId: identity.userId, permissionCode: 'categories.manage' });
        if (method === 'GET') return response(200, { categories: listCategories(db, { includeInactive: true }) });
        const created = createCategory(db, {
          actorUserId: identity.userId,
          code: body.code, nameAr: body.nameAr, description: body.description,
          icon: body.icon, allowSelfRegistration: body.allowSelfRegistration,
          requiresAdminApproval: body.requiresAdminApproval, autoPublishOffers: body.autoPublishOffers,
          defaultLandingRoute: body.defaultLandingRoute, enabledModules: body.enabledModules,
          customFieldsSchema: body.customFieldsSchema, themeAccent: body.themeAccent,
          requestId: reqId(), now
        });
        return response(201, { category: created });
      }

      const categoryRoute = /^\/api\/v1\/admin\/categories\/([^/]+)$/.exec(path);
      if (categoryRoute) {
        if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        let code;
        try { code = decodeURIComponent(categoryRoute[1]); } catch { return response(400, { error: 'INVALID_CATEGORY_CODE' }); }
        const patch = {};
        for (const key of ['nameAr', 'description', 'icon', 'allowSelfRegistration', 'requiresAdminApproval', 'autoPublishOffers', 'defaultLandingRoute', 'enabledModules', 'customFieldsSchema', 'themeAccent', 'isActive']) {
          if (body[key] !== undefined) patch[key] = body[key];
        }
        const updated = updateCategory(db, { actorUserId: identity.userId, code, patch, requestId: reqId(), now });
        return response(200, { category: updated });
      }

      // ----- administrator: entity profiles -----
      if (path === '/api/v1/admin/entities') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        assertPermission(db, { userId: identity.userId, permissionCode: 'entities.manage' });
        const list = listEntityProfiles(db, {
          status: typeof query.status === 'string' ? query.status : 'all',
          categoryCode: typeof query.category === 'string' && query.category.trim() ? query.category.trim() : null,
          query: typeof query.q === 'string' ? query.q : '',
          limit: query.limit === undefined ? 100 : Number(query.limit),
          offset: query.offset === undefined ? 0 : Number(query.offset)
        });
        return response(200, { ...list, governance: entityGovernanceCounts(db) });
      }

      const entityRoute = /^\/api\/v1\/admin\/entities\/([^/]+)$/.exec(path);
      if (entityRoute) {
        if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        let profileId;
        try { profileId = decodeURIComponent(entityRoute[1]); } catch { return response(400, { error: 'INVALID_PROFILE_ID' }); }
        const result = decideEntityProfile(db, {
          actorUserId: identity.userId, profileId,
          decision: body.decision, note: typeof body.note === 'string' ? body.note : '',
          requestId: reqId(), now
        });
        return response(200, { result });
      }

      // ----- administrator: offers -----
      if (path === '/api/v1/admin/offers') {
        if (method !== 'GET') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        assertPermission(db, { userId: identity.userId, permissionCode: 'offers.publish' });
        const list = listAdminOffers(db, {
          status: typeof query.status === 'string' ? query.status : 'all',
          categoryCode: typeof query.category === 'string' && query.category.trim() ? query.category.trim() : null,
          query: typeof query.q === 'string' ? query.q : '',
          limit: query.limit === undefined ? 100 : Number(query.limit),
          offset: query.offset === undefined ? 0 : Number(query.offset)
        });
        if (query.workspace === '1') list.offers = withOfferCurrencyScales(db, list.offers);
        return response(200, list);
      }

      const adminOfferRoute = /^\/api\/v1\/admin\/offers\/([^/]+)$/.exec(path);
      if (adminOfferRoute) {
        if (method !== 'PATCH') return response(405, { error: 'METHOD_NOT_ALLOWED' });
        const identity = readIdentityRequired(headers, now);
        mutatingGate(method, headers, identity, origins);
        let offerId;
        try { offerId = decodeURIComponent(adminOfferRoute[1]); } catch { return response(400, { error: 'INVALID_OFFER_ID' }); }
        if (body.action === 'edit') {
          const patch = {};
          for (const key of ['title', 'description', 'kind', 'priceMinor', 'discountPercent', 'currencyCode', 'targetCategories', 'startsAt', 'endsAt']) {
            if (body[key] !== undefined) patch[key] = body[key];
          }
          const result = adminUpdateOffer(db, { actorUserId: identity.userId, offerId, patch, requestId: reqId(), now });
          return response(200, { offer: result });
        }
        if (body.action === 'featured') {
          const result = adminSetFeatured(db, { actorUserId: identity.userId, offerId, isFeatured: body.isFeatured === true, requestId: reqId(), now });
          return response(200, { offer: result });
        }
        if (body.action === 'reorder') {
          const result = adminSetDisplayOrder(db, { actorUserId: identity.userId, offerId, displayOrder: body.displayOrder, requestId: reqId(), now });
          return response(200, { offer: result });
        }
        const result = adminDecideOffer(db, {
          actorUserId: identity.userId, offerId, action: body.action,
          note: typeof body.note === 'string' ? body.note : '', requestId: reqId(), now
        });
        return response(200, { offer: result });
      }

      return response(404, { error: 'NOT_FOUND' });
    } catch (error) {
      return entityError(error, onError);
    }
  };
}
