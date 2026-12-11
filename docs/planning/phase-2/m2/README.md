# M2 — Identity, Branch Access, Permissions, Audit and Authentication

**Branch:** `implementation/phase-2-m2`  
**Baseline:** M0 approved technical blueprint and M1 merged platform foundation.  
**Status:** Authorization services and initial authentication primitives implemented; awaiting automated validation and further security hardening.  
**Scope:** New v1 platform only. No legacy application cutover.

## Implemented authorization slice

- Migration `0002_authorization_catalog.sql`: explicit global/branch permission scope, nine system role templates and initial role grants.
- `authorization.js`: active identity, permission grant, role status and branch membership checks.
- `branches.js`: accessible branch listing and default/requested branch resolution after membership validation.
- `roles.js`: branch role assignment/revocation requiring `roles.assign`, rejecting self-assignment and protecting System Owner.
- `audit.js`: structured append-only audit events.
- Bootstrap assigns the owner role globally and within the default branch.
- Tests cover role grants, branch isolation, inactive membership, global scope, audit immutability and role assignment boundaries.

## Implemented authentication primitives

- Migration `0003_authentication_controls.sql` adds idle session expiry, a CSRF token digest, persistent login-attempt storage and one-time credential-enrollment records.
- `authentication.js` implements versioned scrypt password hashing/verification, one-time enrollment consumption, password authentication, opaque random session tokens stored as SHA-256 digests, session validation, CSRF token verification, and session revocation.
- Tests cover password verification, enrollment single-use, indistinguishable public login failure codes, session token digest storage, expiry, CSRF verification and session revocation.

## Security boundaries and known gaps

- These are service primitives, not a complete HTTP authentication integration. No login/logout HTTP endpoints, cookie issuance, Origin enforcement, CSRF middleware, login throttling policy, recovery flow, or user activation/deactivation command is claimed complete.
- Enrollment-token issuance is deliberately not exposed as an unauthenticated function or route. A separately authorized local setup operation must create and deliver a short-lived token; no default password or shared setup secret is permitted.
- Session cookie policy remains: production HTTPS, `Secure; HttpOnly; SameSite=Lax; Path=/`, host-only cookie. Cookie and Origin enforcement must be implemented in the versioned HTTP layer.
- The current session creation returns raw token and CSRF token once to its trusted caller. They must never be logged, persisted in plaintext, returned in ordinary API JSON, or placed in URLs.
- Login-attempt storage exists, but throttling and account privacy controls still need implementation before exposure to untrusted clients.
- Password scrypt parameters require benchmarking on supported server hardware before release.
- Authorization functions expect user IDs derived from verified sessions, never request JSON.
- Permission grants do not replace resource-level checks for customer ownership, prescriptions, order visibility or assigned courier deliveries.
- System Owner is highly privileged and should not be used for routine sales operations.
- No legacy database, server startup, or routes were modified.

## Validation

GitHub Actions runs Node.js 24, the complete server test suite, and fresh database migration/idempotency checks. The new authentication slice is not accepted until the run associated with its latest commit completes successfully. No manual deployment or production security certification is claimed.

## Remaining M2 work

1. Confirm CI results for migration 0003 and authentication tests; fix any failures.
2. Benchmark and review scrypt parameters.
3. Implement controlled enrollment-token issuance for initial owner setup.
4. Implement HTTP login/logout/session middleware with secure cookies and Origin/CSRF checks.
5. Implement persistent login throttling and security event auditing without logging secrets.
6. Implement user deactivation/reactivation with transactional session revocation.
7. Add resource-level policy interfaces and tests for customer-owned records and assigned deliveries.
8. Integrate into versioned API routes only; keep legacy cutover separate.
