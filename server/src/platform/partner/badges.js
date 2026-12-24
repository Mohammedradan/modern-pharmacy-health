/** Exact internal-queue badges shown when a routed request comes back to our pharmacists. */
export const PARTNER_RETURN_BADGES = Object.freeze({
  partner_rejected: 'حوّل من شريك رفض',
  partner_no_response: 'حوّل من شريك لم يرد',
});

export const PARTNER_SOURCE_LABELS = Object.freeze({
  wholesale_exchange: 'تبادل مع صيدلية شريكة',
  customer_order: 'طلب عميل',
  treatment_request: 'طلب علاج',
  external_api: 'طلب عبر واجهة الشريك',
});

export function partnerReturnBadgeLabel(code) {
  return PARTNER_RETURN_BADGES[code] ?? null;
}
