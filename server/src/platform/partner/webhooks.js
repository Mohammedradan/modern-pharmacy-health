import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from '../services/audit.js';
import { PartnerError, requireApprovedPartner } from './errors.js';
import { assertSafeWebhookUrl } from './ssrf.js';
import { decryptWebhookSecret, encryptWebhookSecret, generateWebhookSecret,
  hashWebhookSecret, signWebhookBody } from './webhook-crypto.js';

export const WEBHOOK_EVENTS = Object.freeze(['inbound.requested', 'inbound.expired']);
const MAX_ATTEMPTS = 5;
const BASE_RETRY_MS = 60 * 1000;

function iso(value, name = 'timestamp') {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value) throw new TypeError(name + ' must be normalized UTC ISO-8601.');
  return value;
}

function validateEvents(events) {
  if (events === undefined || events === null) return [...WEBHOOK_EVENTS];
  if (!Array.isArray(events) || !events.length || events.length > WEBHOOK_EVENTS.length ||
      events.some(event => !WEBHOOK_EVENTS.includes(event)) || new Set(events).size !== events.length) {
    throw new TypeError('events must contain only inbound.requested and inbound.expired.');
  }
  return events;
}

function defaultFetcher() {
  throw new Error('Webhook fetcher is not configured; delivery deferred.');
}

function audit(db, { actorUserId, action, entityId, after, now }) {
  appendAuditEvent(db, { actorUserId, action, entityType: 'partner_webhook', entityId,
    before: null, after, requestId: randomUUID(), occurredAt: now });
}

/** Creates or replaces the partner's single webhook endpoint; encrypts the signing secret. */
export async function configurePartnerWebhook(db, {
  actorUserId, profile, url, events, isActive = true, secretKey,
  resolver, now = new Date().toISOString()
}) {
  const at = iso(now);
  requireApprovedPartner(db, profile.user_id);
  const safeUrl = await assertSafeWebhookUrl(url, { resolver });
  const cleanEvents = validateEvents(events);
  if (typeof isActive !== 'boolean') throw new TypeError('isActive must be a boolean.');
  const plaintextSecret = generateWebhookSecret();
  const secretEncrypted = encryptWebhookSecret(plaintextSecret, secretKey);
  const secretHash = hashWebhookSecret(plaintextSecret);
  const existing = db.prepare('SELECT id FROM partner_webhooks WHERE partner_profile_id=?').get(profile.id);
  const id = existing?.id ?? randomUUID();
  if (existing) {
    db.prepare(`UPDATE partner_webhooks SET url=?,secret_encrypted=?,secret_hash=?,events=?,
      is_active=?,updated_at=? WHERE id=?`)
      .run(safeUrl, secretEncrypted, secretHash, JSON.stringify(cleanEvents), isActive ? 1 : 0, at, id);
  } else {
    db.prepare(`INSERT INTO partner_webhooks
      (id,partner_profile_id,url,secret_encrypted,secret_hash,events,is_active,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(id, profile.id, safeUrl, secretEncrypted, secretHash, JSON.stringify(cleanEvents),
        isActive ? 1 : 0, actorUserId, at, at);
  }
  audit(db, { actorUserId, action: existing ? 'partner.webhook.updated' : 'partner.webhook.created',
    entityId: id, after: { url: safeUrl, events: cleanEvents, isActive, secretHash }, now: at });
  return {
    plaintextSecret,
    webhook: { id, url: safeUrl, events: cleanEvents, isActive, createdAt: at, updatedAt: at }
  };
}

export function getPartnerWebhookStatus(db, { profile }) {
  const row = db.prepare(`SELECT id,url,events,is_active AS isActive,secret_hash AS secretHash,
      created_at AS createdAt,updated_at AS updatedAt
    FROM partner_webhooks WHERE partner_profile_id=?`).get(profile.id);
  if (!row) return { webhook: null, deliveries: [] };
  const deliveries = db.prepare(`SELECT id,event_type AS eventType,status,attempt_count AS attemptCount,
      last_http_status AS lastHttpStatus,last_error AS lastError,next_retry_at AS nextRetryAt,
      created_at AS createdAt,delivered_at AS deliveredAt
    FROM partner_webhook_deliveries WHERE webhook_id=? ORDER BY created_at DESC,rowid DESC LIMIT 10`)
    .all(row.id);
  const { secretHash, isActive, ...webhook } = row;
  return { webhook: { ...webhook, isActive: isActive === 1, events: JSON.parse(row.events) }, deliveries };
}

/** Enqueue inside the originating transaction; network I/O happens only after commit. */
export function enqueuePartnerWebhookEvent(db, { partnerProfileId, eventType, payload = {}, now = new Date().toISOString() }) {
  if (!WEBHOOK_EVENTS.includes(eventType)) return null;
  const webhook = db.prepare('SELECT id,events,is_active FROM partner_webhooks WHERE partner_profile_id=?')
    .get(partnerProfileId);
  if (!webhook || webhook.is_active !== 1 || !JSON.parse(webhook.events).includes(eventType)) return null;
  const id = randomUUID();
  db.prepare(`INSERT INTO partner_webhook_deliveries
    (id,webhook_id,event_type,payload_json,status,attempt_count,last_http_status,last_error,next_retry_at,created_at,delivered_at)
    VALUES(?,?,?,?,'pending',0,NULL,NULL,?,?,NULL)`)
    .run(id, webhook.id, eventType, JSON.stringify({ partnerProfileId, ...payload }), now, now);
  return id;
}

/**
 * Attempts due deliveries with bounded exponential backoff. Isolated from the
 * originating request transaction: any network, DNS or SSRF error only records
 * a delivery attempt, never fails the partner's inbox operation.
 */
export async function drainPartnerWebhookDeliveries(db, {
  now = new Date().toISOString(), fetcher = defaultFetcher, resolver, secretKey,
  maxAttempts = MAX_ATTEMPTS, limit = 20
} = {}) {
  const at = iso(now);
  const due = db.prepare(`SELECT d.*,w.url,w.secret_encrypted AS secretEncrypted
    FROM partner_webhook_deliveries d JOIN partner_webhooks w ON w.id=d.webhook_id
    WHERE d.status='pending' AND d.next_retry_at<=? ORDER BY d.created_at,d.rowid LIMIT ?`)
    .all(at, limit);
  const results = [];
  for (const delivery of due) {
    let httpStatus = null, errorText = null, success = false;
    try {
      const safeUrl = await assertSafeWebhookUrl(delivery.url, { resolver });
      const secret = decryptWebhookSecret(delivery.secretEncrypted, secretKey);
      const body = JSON.stringify({ id: delivery.id, event: delivery.event_type,
        occurred_at: at, data: JSON.parse(delivery.payload_json) });
      const timestamp = Math.floor(Date.parse(at) / 1000);
      const signature = signWebhookBody({ secret, timestamp, body });
      const outcome = await fetcher(safeUrl, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-partner-signature': signature }, body });
      httpStatus = Number(outcome?.status ?? 0);
      if (httpStatus >= 200 && httpStatus < 300) success = true;
      else errorText = 'Webhook endpoint returned HTTP ' + httpStatus;
    } catch (error) {
      errorText = error?.code ? `${error.code}: ${error.message}` : String(error?.message || error);
    }
    const attempts = delivery.attempt_count + 1;
    const failed = !success && attempts >= maxAttempts;
    const delayMs = BASE_RETRY_MS * (2 ** Math.min(attempts - 1, 6));
    const nextRetryAt = success || failed ? null : new Date(Date.parse(at) + delayMs).toISOString();
    db.prepare(`UPDATE partner_webhook_deliveries SET status=?,attempt_count=?,last_http_status=?,
      last_error=?,next_retry_at=?,delivered_at=? WHERE id=?`)
      .run(success ? 'delivered' : failed ? 'failed' : 'pending', attempts, httpStatus,
        errorText, nextRetryAt, success ? at : null, delivery.id);
    results.push({ id: delivery.id, status: success ? 'delivered' : failed ? 'failed' : 'pending',
      attemptCount: attempts, httpStatus, error: errorText, nextRetryAt });
  }
  return results;
}
