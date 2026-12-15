/**
 * Authentication and session contracts for the versioned platform API.
 *
 * Wire shapes mirror `GET /api/v1/auth/session` and the self-registration
 * endpoints exactly. Pure types only: no imports, no dependencies.
 * Fields are mutable and optionals carry `| undefined` so Zod schemas in
 * `web/src/contracts/` can bind them with `satisfies z.ZodType<...>`.
 */

/** The nine active role codes seeded by the authorization catalog. */
export const ACTIVE_ROLES = [
  'owner',
  'branch_manager',
  'pharmacist',
  'cashier',
  'inventory_officer',
  'accountant',
  'courier',
  'support_agent',
  'customer',
] as const;

/** Strict union of the nine active role codes. */
export type ActiveRole = (typeof ACTIVE_ROLES)[number];

/** How the storefront handles customer self-registration. */
export const SELF_REGISTRATION_MODES = ['auto_approve', 'manual_approval', 'disabled'] as const;

export type SelfRegistrationMode = (typeof SELF_REGISTRATION_MODES)[number];

/** Entity profile attached to a session user, as returned by `/auth/session`. */
export interface SessionEntity {
  profileId: string;
  categoryCode: string;
  categoryName: string;
  status: string;
  businessName: string | null;
  landingRoute: string | null;
  enabledModules: string[];
  themeAccent: string | null;
  icon: string | null;
}

/**
 * The full session user of `GET /api/v1/auth/session`.
 * `roles` only carries active role codes (`roles.is_active = 1`).
 */
export interface SessionUser {
  id: string;
  display_name: string;
  phone: string | null;
  email: string | null;
  roles: ActiveRole[];
  permissions: string[];
  entity: SessionEntity | null;
}

/** The subset the navigation helpers read. */
export interface SessionNavigationUser {
  roles?: readonly string[] | undefined;
  permissions?: readonly string[] | undefined;
  entity?: { categoryName?: string | null | undefined } | null | undefined;
}

/**
 * The stripped identity view the access form keeps: id, roles, permissions and
 * the entity category. `entity` mirrors the wire's `.nullish()` semantics.
 */
export interface SessionIdentity {
  id: string;
  roles: ActiveRole[];
  permissions: string[];
  entity?: { categoryName: string } | null | undefined;
}

export type SessionIdentityResponse =
  | { authenticated: false }
  | { authenticated: true; user: SessionIdentity };

export type SessionResponse =
  | { authenticated: false }
  | { authenticated: true; user: SessionUser };

/** POST /api/v1/auth/login — a signed-in session on success. */
export interface AuthenticatedSession {
  authenticated: true;
  csrfToken: string;
  expiresAt: string;
}

/**
 * POST /api/v1/auth/register with `manual_approval`: the account exists but
 * cannot sign in until an administrator approves it.
 */
export interface PendingRegistration {
  authenticated: false;
  approvalRequired: true;
  registrationStatus: 'pending';
  message: string;
}

export type RegistrationOutcome = AuthenticatedSession | PendingRegistration;

/**
 * The minimal outcome flags the access form reads: a POST that established a
 * session versus a registration awaiting approval.
 */
export type RegistrationOutcomeView =
  | { authenticated: true }
  | { authenticated: false; approvalRequired: true; registrationStatus: 'pending' };
