import { z } from 'zod';
import { currencyDisplay } from '../lib/formatters';
import { api } from '../dashboard';
import type { PlatformRequestOptions } from '../lib/api-client';
import { formatCurrency, formatNumber } from '../lib/formatters';

const text = z.string();
const categorySchema = z.object({
  code: text,
  nameAr: text,
  description: text.nullish(),
  kind: z.enum(['customer', 'entity']).optional(),
  allowSelfRegistration: z.boolean().optional(),
  requiresAdminApproval: z.boolean().optional(),
  autoPublishOffers: z.boolean().optional(),
  enabledModules: z.array(text).optional(),
  customFields: z.array(z.object({ key: text, label: text, type: text, required: z.boolean() }).passthrough()).optional(),
  isActive: z.boolean().optional(),
}).passthrough();
export type Category = z.infer<typeof categorySchema>;

const entitySchema = z.object({
  profileId: text,
  businessName: text,
  ownerName: text.nullish(),
  phone: text.nullish(),
  categoryCode: text,
  categoryName: text,
  status: z.enum(['pending', 'approved', 'suspended', 'rejected']),
  offersCount: z.number().int().nonnegative().optional(),
  publishedOffersCount: z.number().int().nonnegative().optional(),
}).passthrough();
export type EntityProfile = z.infer<typeof entitySchema>;

const offerSchema = z.object({
  offerId: text,
  title: text,
  description: text.nullish(),
  kind: z.enum(['offer', 'service', 'package']),
  status: z.enum(['draft', 'pending_review', 'published', 'paused', 'rejected']),
  pausedFrom: z.enum(['pending_review', 'published']).nullable().optional(),
  decisionNote: text.nullish(),
  isFeatured: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
  priceMinor: z.union([z.number(), z.string()]).nullish(),
  discountPercent: z.number().nullish(),
  currencyCode: text.nullish(),
  minorUnitScale: z.int().min(0).max(6).nullable().optional(),
  startsAt: text.nullish(),
  endsAt: text.nullish(),
  targetCategories: z.array(text).optional(),
  entity: z.object({ businessName: text.nullish(), categoryCode: text.nullish(), categoryName: text.nullish() }).passthrough().nullish(),
}).passthrough();
export type Offer = z.infer<typeof offerSchema>;

export const categoryList = z.object({ categories: z.array(categorySchema) });
export const entityList = z.object({
  profiles: z.array(entitySchema),
  total: z.number().int().nonnegative().optional(),
  filteredTotal: z.number().int().nonnegative().optional(),
  byStatus: z.record(text, z.number().int().nonnegative()).optional(),
});
export const offerList = z.object({
  offers: z.array(offerSchema),
  total: z.number().int().nonnegative().optional(),
  filteredTotal: z.number().int().nonnegative().optional(),
  byStatus: z.record(text, z.number().int().nonnegative()).optional(),
  featured: z.number().int().nonnegative().optional(),
});
export function priceMinorInput(value: string) {
  const digits = value.trim().replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String.fromCharCode(code - (code >= 0x06f0 ? 0x06f0 : 0x0660) + 0x30);
  });
  if (!/^\d{1,10}$/.test(digits) || BigInt(digits) > 1_000_000_000n) throw new Error('أدخل مبلغًا صحيحًا بوحدة العملة الصغرى.');
  return String(BigInt(digits));
}
export function formatOfferPrice(offer: Offer) {
  if (offer.discountPercent != null) return `خصم ${formatNumber(offer.discountPercent)}٪`;
  if (offer.priceMinor == null) return '—';
  if (typeof offer.priceMinor === 'number' && !Number.isSafeInteger(offer.priceMinor)) return 'السعر غير متاح بدقة آمنة';
  const value = String(offer.priceMinor);
  if (!/^\d+$/.test(value)) return 'السعر غير متاح';
  const code = offer.currencyCode ?? '';
  if (offer.minorUnitScale != null) return formatCurrency(value, offer.minorUnitScale, code);
  const amount = formatNumber(BigInt(value));
  return `${amount}${code ? ' ' + currencyDisplay(code) : ''} · بوحدة صغرى؛ مقياس العملة غير متاح`;
}
export const pageSize = 25;
export const pageCount = (total: number | undefined, current: number, loaded: number) =>
  Math.max(current, Math.ceil((total ?? (current - 1) * pageSize + loaded) / pageSize));
export const numberText = (value: number) => formatNumber(value, { maximumFractionDigits: 0 });
export function problem(error: unknown) {
  return error instanceof Error ? error.message : 'تعذّر إكمال الطلب. حاول مجددًا.';
}
export function mutate(path: string, body: Record<string, unknown>) {
  const options: PlatformRequestOptions = { method: 'PATCH', body };
  return api.request(path, options);
}
