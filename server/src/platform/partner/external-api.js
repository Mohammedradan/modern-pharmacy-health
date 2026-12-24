import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { PartnerError } from './errors.js';
import { assertApiKeyScope } from './keys.js';
import { resolvePartnerExternalCode } from './item-map.js';
import { enqueuePartnerWebhookEvent } from './webhooks.js';
import { shapeInboundApi, transaction } from './service.js';

const EXTERNAL_TTL_MS = 24 * 60 * 60 * 1000;
const MAX = 9_223_372_036_854_775_807n;

function positive(value, name) {
  const n = typeof value === 'bigint' ? value :
    (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) :
      (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null));
  if (n === null || n < 1n || n > MAX) throw new TypeError(name + ' must be a positive integer.');
  return n;
}

function nonNegative(value, name) {
  const n = typeof value === 'bigint' ? value :
    (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) :
      (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null));
  if (n === null || n < 0n || n > MAX) throw new TypeError(name + ' must be a non-negative integer.');
  return n;
}

function text(value, name, min, max) {
  if (typeof value !== 'string') throw new TypeError(name + ' is required.');
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw new TypeError(name + ` must be ${min} to ${max} characters.`);
  return trimmed;
}

function resolveExternalLine(db, { profile, line, at }) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new TypeError('Each line must be an object.');
  }
  const rawCode = text(line.externalCode ?? line.code ?? line.barcode, 'externalCode', 1, 128);
  const matched = resolvePartnerExternalCode(db, { profile, code: rawCode, at });
  const quantityNumerator = positive(line.quantityNumerator ?? line.quantity, 'quantityNumerator');
  const quantityDenominator = positive(line.quantityDenominator ?? 1, 'quantityDenominator');
  const unitPriceMinor = nonNegative(line.unitPriceMinor ?? 0, 'unitPriceMinor');
  const lineTotalMinor = (unitPriceMinor * quantityNumerator + quantityDenominator / 2n) / quantityDenominator;
  if (lineTotalMinor > MAX) throw new RangeError('Line total exceeds SQLite integer range.');
  return {
    rawCode,
    matchedBy: matched.matchedBy,
    productId: matched.product.id, productUnitId: matched.productUnit.id,
    sku: matched.product.sku, name: matched.product.name,
    unitName: matched.productUnit.unitName,
    quantityNumerator: quantityNumerator.toString(), quantityDenominator: quantityDenominator.toString(),
    unitPriceMinor: unitPriceMinor.toString(), lineTotalMinor: lineTotalMinor.toString()
  };
}

/** Creates an external_api inbound request strictly bound to the key's own partner_profile_id. */
export function createExternalInboundRequest(db, {
  apiKey, profile, externalRef, lines, currencyCode = 'YER',
  now = new Date().toISOString(), webhookDrain = null
}) {
  assertApiKeyScope(apiKey, 'inbound:decide');
  const at = now;
  const ref = text(externalRef, 'externalRef', 1, 128);
  const currency = db.prepare('SELECT code FROM currencies WHERE code=? AND is_active=1').get(currencyCode);
  if (!currency) throw new PartnerError('CURRENCY_UNAVAILABLE', 400, 'العملة غير مفعّلة.');
  if (!Array.isArray(lines) || !lines.length || lines.length > 50) {
    throw new TypeError('Between 1 and 50 lines are required.');
  }
  const items = lines.map(line => resolveExternalLine(db, { profile, line, at }));
  const expiresAt = new Date(Date.parse(at) + EXTERNAL_TTL_MS).toISOString();
  const id = randomUUID();
  transaction(db, () => {
    db.prepare(`INSERT INTO partner_inbound_requests
      (id,partner_profile_id,api_key_id,source_type,source_ref,items_json,currency_code,
       status,created_at,expires_at)
      VALUES(?,?,?,'external_api',?,?,?,'pending',?,?)`)
      .run(id, profile.id, apiKey.id, ref, JSON.stringify(items), currency.code, at, expiresAt);
    appendAuditEvent(db, { actorUserId: null, action: 'partner.external_api.created',
      entityType: 'partner_inbound_request', entityId: id, before: null,
      after: { partnerProfileId: profile.id, apiKeyId: apiKey.id, externalRef: ref, expiresAt },
      requestId: randomUUID(), occurredAt: at });
    enqueuePartnerWebhookEvent(db, { partnerProfileId: profile.id, eventType: 'inbound.requested',
      payload: { requestId: id, sourceType: 'external_api', externalRef: ref }, now: at });
  });
  if (webhookDrain) Promise.resolve(webhookDrain()).catch(() => {});
  return shapeInboundApi(db, id);
}
