/**
 * Unified typed facade over `server/src/platform/catalog/quantity.js`.
 * Import from here — never from the raw JavaScript module.
 */
export {
  SQLITE_MAX_INTEGER,
  convertToBase,
  normalizeConversion,
  normalizeLookupCode,
  normalizeSearchText,
} from '../../../server/src/platform/catalog/quantity.js';
export type {
  ConversionRatio,
  ConversionRatioInput,
  ConvertToBaseInput,
} from '../../../server/src/platform/catalog/quantity.js';
