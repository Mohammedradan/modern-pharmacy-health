import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { PartnerError } from './errors.js';

const BLOCKED_IPV4_CIDRS = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4'
];
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.onion'];

function blocked(target, network, bits) {
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (target & mask) === (network & mask);
}

export function isPublicIpv4(address) {
  const parts = String(address).split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return false;
  const value = ((Number(parts[0]) << 24) >>> 0 | (Number(parts[1]) << 16) >>> 0 |
    (Number(parts[2]) << 8) >>> 0 | Number(parts[3]) >>> 0);
  for (const cidr of BLOCKED_IPV4_CIDRS) {
    const [base, bitsText] = cidr.split('/');
    const baseParts = base.split('.').map(Number);
    const baseValue = ((baseParts[0] << 24) >>> 0 | (baseParts[1] << 16) >>> 0 |
      (baseParts[2] << 8) >>> 0 | baseParts[3] >>> 0);
    if (blocked(value, baseValue, Number(bitsText))) return false;
  }
  return true;
}

function expandIpv6(address) {
  const clean = String(address).toLowerCase().split('%')[0];
  const [left, right] = clean.split('::');
  const leftParts = left ? left.split(':') : [];
  const rightParts = right ? right.split(':') : [];
  const missing = 8 - leftParts.length - rightParts.length;
  if (right !== undefined && missing < 0) return null;
  const parts = [...leftParts, ...(right === undefined ? [] : Array(Math.max(0, missing)).fill('0')), ...rightParts];
  if (parts.length !== 8 || parts.some(p => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  return parts.map(p => parseInt(p, 16));
}

export function isPublicIp(address) {
  const ip = String(address || '').trim();
  const family = isIP(ip);
  if (family === 4) return isPublicIpv4(ip);
  if (family !== 6) return false;
  const groups = expandIpv6(ip);
  if (!groups) return false;
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) addresses.
  if (groups.slice(0, 5).every(g => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) {
    const a = groups[6] >> 8, b = groups[6] & 0xff, c = groups[7] >> 8, d = groups[7] & 0xff;
    return isPublicIpv4(`${a}.${b}.${c}.${d}`);
  }
  if (groups.every(g => g === 0)) return false; // ::
  if (groups[0] === 0xfe80 && (groups[1] & 0xffc0) === 0) return false; // fe80::/10 link-local
  if ((groups[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((groups[0] & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (groups[0] === 0x2001 && groups[1] === 0xdb8) return false; // documentation
  if (groups[0] === 0x64 && groups[1] === 0xff9b) return false; // IPv4 translation 64:ff9b::/96
  return true;
}

/**
 * Rejects any URL that is not HTTPS or resolves to loopback/private/link-local
 * ranges. Resolver is injectable so tests never make real DNS or HTTP calls.
 */
export async function assertSafeWebhookUrl(rawUrl, { resolver = defaultResolver } = {}) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 500) {
    throw new PartnerError('WEBHOOK_SSRF_BLOCKED', 400, 'رابط Webhook غير صالح.');
  }
  let parsed;
  try { parsed = new URL(rawUrl); }
  catch { throw new PartnerError('WEBHOOK_SSRF_BLOCKED', 400, 'رابط Webhook غير صالح.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      (parsed.port && !['443', '8443'].includes(parsed.port))) {
    throw new PartnerError('WEBHOOK_SSRF_BLOCKED', 400, 'يُسمح بروابط HTTPS عامة فقط دون بيانات دخول.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || BLOCKED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))) {
    throw new PartnerError('WEBHOOK_SSRF_BLOCKED', 400, 'رابط Webhook يشير إلى عنوان محلي أو محظور.');
  }
  let addresses;
  const directFamily = isIP(host);
  if (directFamily) {
    addresses = [{ address: host, family: directFamily }];
  } else {
    try { addresses = await resolver(host); }
    catch {
      throw new PartnerError('WEBHOOK_DNS_FAILED', 400, 'تعذر التحقق من عنوان رابط Webhook.');
    }
    if (!Array.isArray(addresses) || !addresses.length) {
      throw new PartnerError('WEBHOOK_DNS_FAILED', 400, 'تعذر التحقق من عنوان رابط Webhook.');
    }
  }
  const normalized = addresses.map(entry => typeof entry === 'string'
    ? { address: entry, family: isIP(entry) } : { address: entry.address, family: entry.family });
  if (normalized.some(entry => !isPublicIp(entry.address))) {
    throw new PartnerError('WEBHOOK_SSRF_BLOCKED', 400, 'رابط Webhook يشير إلى عنوان محلي أو خاص محظور.');
  }
  return parsed.toString();
}

export async function defaultResolver(hostname) {
  return lookup(hostname, { all: true, verbatim: true });
}
