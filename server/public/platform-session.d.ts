import type { SessionUser } from '../contracts/auth.js';

/**
 * Precise types for the untyped `platform-session.js` shared module.
 * The JavaScript implementation stays the single runtime source.
 */

export interface PageDescriptor {
  path: string;
  label: string;
  icon: string;
  description?: string | undefined;
  entity?: boolean | undefined;
  available?: ((can: (permission: string) => boolean) => boolean) | undefined;
}

/** The user fields the navigation helpers read. */
export interface SessionNavigationUser {
  roles?: readonly string[] | undefined;
  permissions?: readonly string[] | undefined;
  entity?: { categoryName?: string | null | undefined } | null | undefined;
}

/** One list for navigation, dashboard shortcuts and permitted post-login destinations. */
export declare const dashboard: PageDescriptor;

export declare function roleLabel(user: SessionNavigationUser): string;

/**
 * Permitted pages of a signed-in user. May contain `undefined` because the
 * treatment-request shortcut is pushed through `Array.find`.
 */
export declare function pagesFor(user: SessionNavigationUser): Array<PageDescriptor | undefined>;

export declare function staffPortalAvailable(user: SessionNavigationUser): boolean;

export declare function pagePath(pathname: string): string;

/** Only literal, known local paths are allowed as return targets. */
export declare function safeReturnTo(
  value: string | null | undefined,
  pages?: readonly (PageDescriptor | undefined)[],
): string;

export declare function accountingPage(user: SessionNavigationUser): PageDescriptor | undefined;

export declare function destinationFor(
  user: SessionNavigationUser,
  returnTo?: string | null | undefined,
): string;

export declare function authPath(path: string, returnTo: string | null | undefined): string;

/** Resolves the session user of `/auth/session`, or `null` for guests and 401s. */
export declare function sessionUser(api: { session(): Promise<unknown> }): Promise<SessionUser | null>;

export declare function inAndroidApp(userAgent: string): boolean;

export declare function preparePage(): void;
