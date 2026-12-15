/**
 * Unified typed facade over the shared `server/public/platform-api.js`
 * browser client. Import from here — never from the raw JavaScript module.
 */
export {
  PlatformApiError,
  createPlatformApi,
  readPlatformCsrfCookie,
} from '../../../server/public/platform-api.js';
export type {
  PlatformApi,
  PlatformApiErrorOptions,
  PlatformApiOptions,
  PlatformRequestOptions,
} from '../../../server/public/platform-api.js';
