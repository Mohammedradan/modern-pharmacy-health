/**
 * في الذاكرة المؤقتة فقط: ما علِمه هذا الجلسة عن الأصناف —
 * السعر إن كان معروضًا بالفعل عبر مسار موجود (اختيار الصنف،
 * السلة، المستند) وعلم الوصفة. لا نطلب تفاصيل الأصناف الـ16
 * في الشبكة أبدًا؛ البطاقة تعرض السعر متى كان معروفًا فقط.
 */

export type KnownPrice = {
  amountMinor: string;
  minorUnitScale: number;
  currencyCode: string;
};

const prices = new Map<string, KnownPrice>();
const prescription = new Set<string>();

export function rememberPrice(productId: string, price: KnownPrice): void {
  prices.set(productId, price);
}

export function knownPrice(productId: string): KnownPrice | undefined {
  return prices.get(productId);
}

export function markRx(productId: string): void {
  prescription.add(productId);
}

export function isRx(productId: string): boolean {
  return prescription.has(productId);
}
