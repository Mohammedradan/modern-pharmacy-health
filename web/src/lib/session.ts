/**
 * Unified typed facade over the shared `server/public/platform-session.js`
 * navigation module. Import from here — never from the raw JavaScript module.
 */
export {
  accountingPage,
  authPath,
  dashboard,
  destinationFor,
  inAndroidApp,
  pagePath,
  pagesFor,
  preparePage,
  roleLabel,
  safeReturnTo,
  staffPortalAvailable,
  sessionUser,
} from '../../../server/public/platform-session.js';
export type {
  PageDescriptor,
  SessionNavigationUser,
} from '../../../server/public/platform-session.js';
