/**
 * Zod schemas for the sensitive authentication responses, bound to the shared
 * server contracts so any drift breaks `tsc` immediately.
 */
import { z } from 'zod';
import {
  ACTIVE_ROLES,
  SELF_REGISTRATION_MODES,
  type AuthenticatedSession,
  type PendingRegistration,
  type RegistrationOutcome,
  type RegistrationOutcomeView,
  type SelfRegistrationMode,
  type SessionIdentity,
  type SessionIdentityResponse,
  type SessionResponse,
} from '../../../server/contracts/auth.js';
import type { ActiveRole } from '../../../server/contracts/auth.js';
import { Expect, Equals } from './shared';

export const activeRole = z.enum(ACTIVE_ROLES);
type _activeRole = Expect<Equals<z.infer<typeof activeRole>, ActiveRole>>;

export const selfRegistrationMode = z.enum(SELF_REGISTRATION_MODES);
type _selfRegistrationMode = Expect<Equals<z.infer<typeof selfRegistrationMode>, SelfRegistrationMode>>;

const sessionEntity = z.object({
  profileId: z.string(),
  categoryCode: z.string(),
  categoryName: z.string(),
  status: z.string(),
  businessName: z.string().nullable(),
  landingRoute: z.string().nullable(),
  enabledModules: z.array(z.string()),
  themeAccent: z.string().nullable(),
  icon: z.string().nullable(),
});

const sessionUser = z.object({
  id: z.string(),
  display_name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  roles: z.array(activeRole),
  permissions: z.array(z.string()),
  entity: sessionEntity.nullable(),
});

/** `GET /api/v1/auth/session` with the full user profile. */
export const sessionSchema = z.discriminatedUnion('authenticated', [
  z.object({ authenticated: z.literal(false) }),
  z.object({ authenticated: z.literal(true), user: sessionUser }),
]) satisfies z.ZodType<SessionResponse>;
type _sessionExact = Expect<Equals<z.infer<typeof sessionSchema>, SessionResponse>>;

const sessionIdentity = z.object({
  id: z.string().min(1),
  roles: z.array(activeRole),
  permissions: z.array(z.string().min(1)),
  entity: z.object({ categoryName: z.string().min(1) }).nullish(),
});

/** The navigation subset: what `platform-session.js` reads from the user. */
export const sessionIdentitySchema = z.discriminatedUnion('authenticated', [
  z.object({ authenticated: z.literal(false) }),
  z.object({ authenticated: z.literal(true), user: sessionIdentity }),
]) satisfies z.ZodType<SessionIdentityResponse>;
type _sessionIdentityExact = Expect<Equals<z.infer<typeof sessionIdentitySchema>, SessionIdentityResponse>>;

/** A signed-in session as returned by login, enrollment and auto-approved registration. */
export const authenticatedSessionSchema = z.object({
  authenticated: z.literal(true),
  csrfToken: z.string(),
  expiresAt: z.string(),
}) satisfies z.ZodType<AuthenticatedSession>;
type _authenticatedExact = Expect<Equals<z.infer<typeof authenticatedSessionSchema>, AuthenticatedSession>>;

/** The 202 body of a registration awaiting administrator approval. */
export const pendingRegistrationSchema = z.object({
  authenticated: z.literal(false),
  approvalRequired: z.literal(true),
  registrationStatus: z.literal('pending'),
  message: z.string(),
}) satisfies z.ZodType<PendingRegistration>;
type _pendingExact = Expect<Equals<z.infer<typeof pendingRegistrationSchema>, PendingRegistration>>;

export const registrationOutcomeSchema = z.union([
  authenticatedSessionSchema,
  pendingRegistrationSchema,
]) satisfies z.ZodType<RegistrationOutcome>;
type _outcomeExact = Expect<Equals<z.infer<typeof registrationOutcomeSchema>, RegistrationOutcome>>;

/**
 * The minimal flags `submit()` reads: a POST that established a session versus
 * a registration awaiting approval. Anything else stays `uncertain`.
 */
export const registrationOutcomeViewSchema = z.discriminatedUnion('authenticated', [
  z.object({ authenticated: z.literal(true) }),
  z.object({
    authenticated: z.literal(false),
    approvalRequired: z.literal(true),
    registrationStatus: z.literal('pending'),
  }),
]) satisfies z.ZodType<RegistrationOutcomeView>;
type _viewExact = Expect<Equals<z.infer<typeof registrationOutcomeViewSchema>, RegistrationOutcomeView>>;
