import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { PartnerError, requireApprovedPartner } from './service.js';

export const PARTNER_API_KEY_SCOPES = Object.freeze(['inbound:read', 'inbound:decide', 'catalog:read']);
const KEY_PAYLOAD_BYTES = 24;

export function hashPartnerApiKey(plaintext) {
  return createHash('sha256').update(plaintext).digest('hex');
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes) || !scopes.length || scopes.length > PARTNER_API_KEY_SCOPES.length) {
    throw new TypeError('scopes must be a non-empty array of allowed partner scopes.');
  }
  const unique = [...new Set(scopes)];
  if (unique.length !== scopes.length || unique.some(scope => !PARTNER_API_KEY_SCOPES.includes(scope))) {
    throw new TypeError('Invalid partner API key scope. Allowed: ' + PARTNER_API_KEY_SCOPES.join(', '));
  }
  return unique;
}

function normalizeAllowedIps(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!Array.isArray(value) || value.length > 20) {
    throw new TypeError('allowedIps must be an array of at most 20 IP/CIDR entries.');
  }
  return value.map((entry) => {
    if (typeof entry !== 'string' || entry.length > 64) throw new TypeError('Invalid allowed IP entry.');
    return entry.trim();
  }).filter(Boolean);
}

function normalizeLabel(value) {
  if (typeof value !== 'string') throw new TypeError('label is required.');
  const label = value.trim();
  if (label.length < 2 || label.length > 80) throw new TypeError('label must be 2 to 80 characters.');
  return label;
}

function audit(db, { actorUserId, action, entityId, after, now }) {
  appendAuditEvent(db, { actorUserId, action, entityType: 'partner_api_key', entityId,
    before: null, after, requestId: randomUUID(), occurredAt: now });
}

/** Plaintext is returned exactly once; the database stores only its SHA-256 hash. */
export function createPartnerApiKey(db, {
  actorUserId, profile, label, scopes, allowedIps = null, now = new Date().toISOString()
}) {
  requireApprovedPartner(db, profile.user_id);
  const cleanLabel = normalizeLabel(label);
  const cleanScopes = normalizeScopes(scopes);
  const cleanIps = normalizeAllowedIps(allowedIps);
  const raw = randomBytes(KEY_PAYLOAD_BYTES).toString('base64url');
  const plaintext = 'p3_live_' + raw;
  const keyPrefix = plaintext.slice(0, 16);
  const keyHash = hashPartnerApiKey(plaintext);
  const id = randomUUID();
  db.prepare(`INSERT INTO partner_api_keys
    (id,partner_profile_id,label,key_prefix,key_hash,scopes,allowed_ips,revoked_at,last_used_at,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,NULL,NULL,?,?)`)
    .run(id, profile.id, cleanLabel, keyPrefix, keyHash, JSON.stringify(cleanScopes),
      cleanIps === null ? null : JSON.stringify(cleanIps), actorUserId, now);
  audit(db, { actorUserId, action: 'partner.api_key.created', entityId: id,
    after: { label: cleanLabel, keyPrefix, scopes: cleanScopes, allowedIps: cleanIps }, now });
  return {
    plaintext,
    key: { id, label: cleanLabel, keyPrefix, scopes: cleanScopes, allowedIps: cleanIps,
      revokedAt: null, lastUsedAt: null, createdAt: now }
  };
}

export function listPartnerApiKeys(db, { profile }) {
  return db.prepare(`SELECT id,label,key_prefix AS keyPrefix,scopes,allowed_ips AS allowedIps,
      revoked_at AS revokedAt,last_used_at AS lastUsedAt,created_at AS createdAt
    FROM partner_api_keys WHERE partner_profile_id=? ORDER BY created_at DESC,id DESC`)
    .all(profile.id)
    .map(row => ({ ...row, scopes: JSON.parse(row.scopes),
      allowedIps: row.allowedIps === null ? null : JSON.parse(row.allowedIps) }));
}

export function revokePartnerApiKey(db, { actorUserId, profile, keyId, now = new Date().toISOString() }) {
  const row = db.prepare('SELECT id,label,key_prefix AS keyPrefix,revoked_at AS revokedAt FROM partner_api_keys WHERE id=? AND partner_profile_id=?')
    .get(keyId, profile.id);
  if (!row) throw new PartnerError('API_KEY_NOT_FOUND', 404, 'المفتاح غير متاح لهذا الحساب.');
  if (row.revokedAt) return { id: row.id, revokedAt: row.revokedAt, alreadyRevoked: true };
  db.prepare('UPDATE partner_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now, row.id);
  audit(db, { actorUserId, action: 'partner.api_key.revoked', entityId: row.id,
    after: { label: row.label, keyPrefix: row.keyPrefix, revokedAt: now }, now });
  return { id: row.id, revokedAt: now, alreadyRevoked: false };
}

function ipv4ToInt(value) {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
  return (Number(parts[0]) << 24) >>> 0 | (Number(parts[1]) << 16) >>> 0 |
    (Number(parts[2]) << 8) >>> 0 | Number(parts[3]) >>> 0;
}

function ipv4Allowed(ip, cidr) {
  const [network, bitsText] = cidr.split('/');
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const target = ipv4ToInt(ip), base = ipv4ToInt(network);
  if (target === null || base === null) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (target & mask) === (base & mask);
}

function ipAllowed(clientIp, entry) {
  if (clientIp === entry) return true;
  if (clientIp.includes(':') || entry.includes(':')) return false; // exact IPv6 match only
  return ipv4Allowed(clientIp, entry);
}

function clientIpFrom(headers) {
  const forwarded = headers['x-forwarded-for'];
  const candidate = headers['x-partner-client-ip'] ||
    (typeof forwarded === 'string' ? forwarded.split(',')[0] : null) ||
    headers['x-real-ip'];
  return typeof candidate === 'string' ? candidate.trim() : null;
}

/**
 * Bearer authentication isolated to partner_api_keys. Never touches sessions,
 * user_roles, or any other partner's profile.
 */
export function authenticatePartnerApiKey(db, { authorization, headers = {}, now = new Date().toISOString() }) {
  if (typeof authorization !== 'string' || !/^Bearer\s+\S+$/i.test(authorization.trim())) {
    throw new PartnerError('API_KEY_INVALID', 401, 'مفتاح واجهة الصيدلي الشريك غير صالح.');
  }
  const plaintext = authorization.trim().replace(/^Bearer\s+/i, '');
  if (plaintext.length < 16 || plaintext.length > 256) {
    throw new PartnerError('API_KEY_INVALID', 401, 'مفتاح واجهة الصيدلي الشريك غير صالح.');
  }
  const keyHash = hashPartnerApiKey(plaintext);
  const row = db.prepare(`SELECT k.*,p.user_id AS profile_user_id,p.status AS profile_status,
      p.category_code AS profile_category,p.business_name AS profile_business_name
    FROM partner_api_keys k JOIN entity_profiles p ON p.id=k.partner_profile_id
    WHERE k.key_hash=?`).get(keyHash);
  if (!row) throw new PartnerError('API_KEY_INVALID', 401, 'مفتاح واجهة الصيدلي الشريك غير صالح.');
  // Constant-time hash confirmation guards against accidental hash collisions.
  if (!timingSafeEqual(Buffer.from(keyHash, 'hex'), Buffer.from(row.key_hash, 'hex'))) {
    throw new PartnerError('API_KEY_INVALID', 401, 'مفتاح واجهة الصيدلي الشريك غير صالح.');
  }
  if (row.revoked_at) throw new PartnerError('API_KEY_REVOKED', 401, 'تم إبطال هذا المفتاح.');
  if (row.profile_status !== 'approved' || row.profile_category !== 'partner_pharmacist') {
    throw new PartnerError('PARTNER_NOT_APPROVED', 403, 'حساب الصيدلي الشريك غير معتمد أو غير متاح.');
  }
  const allowedIps = row.allowed_ips === null ? null : JSON.parse(row.allowed_ips);
  if (allowedIps && allowedIps.length) {
    const clientIp = clientIpFrom(headers);
    if (!clientIp || !allowedIps.some(entry => ipAllowed(clientIp, entry))) {
      throw new PartnerError('API_KEY_IP_DENIED', 403, 'عنوان الاتصال غير مسموح لهذا المفتاح.');
    }
  }
  const scopes = JSON.parse(row.scopes);
  db.prepare('UPDATE partner_api_keys SET last_used_at=? WHERE id=?').run(now, row.id);
  return {
    profile: { id: row.partner_profile_id, user_id: row.profile_user_id,
      business_name: row.profile_business_name, category_code: row.profile_category, status: row.profile_status },
    apiKey: { id: row.id, partnerProfileId: row.partner_profile_id, keyPrefix: row.key_prefix,
      scopes, allowedIps, createdAt: row.created_at }
  };
}

export function assertApiKeyScope(apiKey, requiredScope) {
  if (!apiKey?.scopes?.includes(requiredScope)) {
    throw new PartnerError('API_KEY_SCOPE_DENIED', 403,
      'مفتاح الواجهة لا يملك الصلاحية المطلوبة: ' + requiredScope);
  }
}
