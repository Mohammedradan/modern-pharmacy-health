import { normalizeYemeniPhone } from './customer-phone.js';

function digits(value) {
  return String(value ?? '').replace(/\\D/g, '');
}

export function whatsAppHref(branch = {}) {
  const rawUrl = typeof branch.whatsappUrl === 'string' ? branch.whatsappUrl.trim() : '';
  if (rawUrl) {
    try {
      const url = new URL(rawUrl);
      const trustedHost = url.hostname === 'wa.me' || url.hostname === 'api.whatsapp.com';
      if (url.protocol === 'https:' && trustedHost && !url.username && !url.password && !url.port && !url.hash) {
        if (url.hostname === 'wa.me' && !url.search) {
          const number = digits(url.pathname.replace(/^\\/+|\\/+$/g, ''));
          if (/^\\d{8,16}$/.test(number)) return 'https://wa.me/' + number;
        }
        if (url.hostname === 'api.whatsapp.com' && /^\\/send\\/?$/.test(url.pathname)) {
          const normalized = normalizeYemeniPhone(url.searchParams.get('phone'));
          if (normalized) return 'https://api.whatsapp.com/send?phone=' + digits(normalized);
        }
      }
    } catch { /* Invalid configured URL falls back to the normalized phone. */ }
  }
  const phone = normalizeYemeniPhone(branch.whatsappPhone);
  return phone ? 'https://wa.me/' + digits(phone) : '';
}

export function phoneHref(value) {
  const phone = normalizeYemeniPhone(value);
  return phone ? 'tel:' + phone : '';
}
