import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_REPLAY_TOLERANCE_SECONDS = 300;

function deriveKey(secretKey) {
  if (typeof secretKey !== 'string' || secretKey.length < 32) {
    throw new TypeError('A webhook master secret of at least 32 characters is required.');
  }
  return createHash('sha256').update(secretKey).digest();
}

/** AES-256-GCM envelope: v1:<iv>:<authTag>:<ciphertext>, all hex. */
export function encryptWebhookSecret(plaintext, secretKey) {
  if (typeof plaintext !== 'string' || plaintext.length < 32) {
    throw new TypeError('Webhook signing secret must be at least 32 characters.');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secretKey), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return 'v1:' + iv.toString('hex') + ':' + cipher.getAuthTag().toString('hex') + ':' + encrypted.toString('hex');
}

export function decryptWebhookSecret(envelope, secretKey) {
  if (typeof envelope !== 'string') throw new TypeError('Encrypted webhook secret is unavailable.');
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new TypeError('Unsupported webhook secret envelope.');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secretKey), Buffer.from(parts[1], 'hex'));
  decipher.setAuthTag(Buffer.from(parts[2], 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'hex')), decipher.final()]).toString('utf8');
}

export function hashWebhookSecret(plaintext) {
  return createHash('sha256').update(plaintext).digest('hex');
}

export function generateWebhookSecret() {
  return 'whsec_' + randomBytes(32).toString('base64url');
}

/** X-Partner-Signature: t=<unix>,v1=<hmac-sha256(t + '.' + rawBody)> */
export function signWebhookBody({ secret, timestamp, body }) {
  const t = String(Math.floor(Number(timestamp)));
  const digest = createHmac('sha256', secret).update(t + '.' + body).digest('hex');
  return 't=' + t + ',v1=' + digest;
}

export function verifyWebhookSignature({ secret, signature, body, nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = WEBHOOK_REPLAY_TOLERANCE_SECONDS }) {
  if (typeof signature !== 'string') return false;
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature.trim());
  if (!match) return false;
  const t = Number(match[1]);
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = signWebhookBody({ secret, timestamp: t, body });
  return timingSafeEqual(Buffer.from('v1=' + match[2]), Buffer.from('v1=' + expected.split('v1=')[1]));
}
