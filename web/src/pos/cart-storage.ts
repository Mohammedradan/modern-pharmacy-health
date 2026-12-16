import { z } from 'zod';
import type { Row } from './model';

// No patient, customer, price, or payment data is stored in the browser.
const item = z.object({ productId: z.string().min(1).max(200), productUnitId: z.string().min(1).max(200), quantity: z.string().max(19) });
const record = z.discriminatedUnion('state', [
  z.object({ state: z.literal('draft'), savedAt: z.number(), items: z.array(item).max(100) }),
  z.object({ state: z.literal('pending') }),
]);
export type CartRecord = z.infer<typeof record>;
const lifetime = 24 * 60 * 60 * 1000;
export function cartKey(user: string, branch: string) {
  return 'pharmacy.pos.cart.v1:' + encodeURIComponent(user) + ':' + encodeURIComponent(branch);
}
export function readCart(user: string, branch: string): CartRecord | null {
  const raw = localStorage.getItem(cartKey(user, branch));
  if (!raw) return null;
  const parsed = record.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error('بيانات السلة المحفوظة غير صالحة.');
  if (parsed.data.state === 'draft' && (parsed.data.savedAt > Date.now() || Date.now() - parsed.data.savedAt > lifetime)) {
    localStorage.removeItem(cartKey(user, branch));
    return null;
  }
  return parsed.data;
}
export function saveCart(user: string, branch: string, rows: Row[]) {
  if (!rows.length) return localStorage.removeItem(cartKey(user, branch));
  const snapshot = record.parse({ state: 'draft', savedAt: Date.now(), items: rows.map(({ productId, productUnitId, quantity }) => ({ productId, productUnitId, quantity })) });
  localStorage.setItem(cartKey(user, branch), JSON.stringify(snapshot));
}
export function markCartPending(user: string, branch: string) {
  localStorage.setItem(cartKey(user, branch), JSON.stringify({ state: 'pending' }));
}
export function clearCart(user: string, branch: string) {
  localStorage.removeItem(cartKey(user, branch));
}
