/**
 * Unified typed facade over `server/public/customer-phone.js`, returning the
 * branded `NormalizedYemenPhone` from the shared contracts layer.
 */
import { normalizeYemeniPhone as normalize } from '../../../server/public/customer-phone.js';
import {
  asNormalizedYemenPhone,
  isNormalizedYemenPhone,
  type NormalizedYemenPhone,
} from '../../../server/contracts/identifiers.js';

export type { NormalizedYemenPhone };
export { isNormalizedYemenPhone };

/** Normalizes any Yemeni mobile spelling to `+9677xxxxxxxx`, or `null`. */
export function normalizeYemeniPhone(value: string): NormalizedYemenPhone | null {
  const normalized = normalize(value);
  return normalized === null ? null : asNormalizedYemenPhone(normalized);
}
