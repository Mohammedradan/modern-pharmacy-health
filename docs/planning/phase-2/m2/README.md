# M2 — Identity, Branch Access, Permissions, Audit and Authentication

**Branch:** `implementation/phase-2-m2`  
**Baseline:** M0 approved technical blueprint and M1 merged platform foundation.  
**Status:** Authorization/authentication services and isolated v1 authentication + identity HTTP APIs are implemented; validation and security review are ongoing.  
**Scope:** New v1 platform only. No legacy application cutover.

## Implemented authorization slice

- Migration `0002_authorization_catalog.sql`: explicit global/branch permission scope, nine system role templates and initial role grants.
- `authorization.js`: active identity, permission grant, role status and branch membership checks.
- `branches.js`: accessible branch listing and default/requested branch resolution after membership validation.
- `roles.js`: branch role assignment/revocation requiring `roles.assign`, rejecting self-assignment and protecting System Owner.
- `audit.js`: structured append-only audit events.
- Bootstrap assigns the owner role globally and within the default branch.
- Tests cover role grants, branch isolation, inactive membership, global scope, audit immutability and role assignment boundaries.

## Implemented authentication services

- Migration `0003_authentication_controls.sql` adds idle session expiry, a CSRF token digest, persistent login-attempt storage and one-time credential-enrollment records.
- `auth/authentication.js` implements versioned scrypt password hashing/verification, trusted-authorizer-gated enrollment issuance, one-time enrollment consumption, password authentication, opaque random session tokens stored as SHA-256 digests, session validation, CSRF token verification, and session revocation.
- Enrollment tokens expire within a bounded 1–30 minute window, are stored only as SHA-256 digests, and are returned once to a trusted caller. Issuance is audited and a new issuance invalidates earlier unused tokens.
- `auth/http-auth.js` provides isolated `/api/v1/auth/enroll`, `/login`, `/logout`, `/refresh`, and `/session` handlers with exact Origin allowlisting, host-only HttpOnly SameSite=Lax cookies, CSRF validation on logout and refresh, atomic session/CSRF token rotation, HMAC-keyed persistent login throttling, generic credential errors, and authentication audit events.
- `http-server.js` provides bounded JSON request parsing and baseline response security headers.
- `identity/http-identity.js` exposes branch membership listing (`GET /api/v1/branches/:branchId/users`), adding an existing platform user to a branch (`POST` on the same path), activating/deactivating membership (`PATCH /api/v1/branches/:branchId/users/:userId/status`), and role assignment/revocation (`POST /api/v1/branches/:branchId/users/:userId/roles`). Mutations require a verified session, exact Origin, CSRF, active branch membership and the corresponding `users.manage` or `roles.assign` permission. Changes are audited; deactivation revokes branch-scoped role assignments, and the final active branch member cannot be removed.
- `request-policy.js` provides the shared policy gate for future business APIs: verified session identity, active branch resolution, permission checks, Origin/CSRF checks for mutations, and mandatory opt-in resource-level checks for individual records.
- `platform-server.mjs`, `dispatcher.js` and `npm run platform:start` expose the new v1 authentication and identity APIs independently of the legacy storefront server. The transport accepts bounded JSON for GET/POST/PATCH and routes the auth namespace separately from identity administration.
- `enroll-owner.mjs` and `npm run platform:enroll-owner` provide a trusted interactive local-terminal operation to issue the initial System Owner enrollment token; it requires the bootstrapped owner ID and verifies the global setup permission.
- `reset-credential.mjs` and `npm run platform:reset-credential` provide trusted System Owner-assisted password recovery. The reset token is short-lived, one-time, stored only as a digest, and must be delivered out-of-band; consuming it replaces the password and revokes all existing sessions. The new process requires explicit allowed origins and a high-entropy throttle secret; production cannot disable Secure cookies.
- `0004_account_lifecycle.sql` adds the global `users.account.manage` permission for System Owner only. `setUserActive` and `PATCH /api/v1/users/:userId/status` provide audited global account activation/deactivation; deactivation atomically revokes every active session, and the final active System Owner cannot be disabled.
- Branch membership lifecycle remains separate from global account lifecycle. Deactivating a branch membership removes its branch-scoped role assignments; it does not disable the user's platform account or revoke sessions for other branches.

## Running the isolated platform authentication service

First migrate and bootstrap the v1 database using the documented platform commands. The bootstrap command prints the owner ID. From a trusted local interactive terminal, issue the one-time enrollment token with `PHARMACY_OWNER_USER_ID=<owner-id> npm run platform:enroll-owner` (PowerShell: set the environment variable before running the command). Deliver the token only through a trusted local setup flow and complete enrollment within 15 minutes. To reset an existing account password, run `PHARMACY_OWNER_USER_ID=<owner-id> PHARMACY_RESET_USER_ID=<target-user-id> npm run platform:reset-credential` from the same trusted interactive terminal, then let the account owner complete the token through `POST /api/v1/auth/enroll`.

Then configure:

- `PHARMACY_V1_DB`: path to the v1 platform database.
- `PHARMACY_ALLOWED_ORIGINS`: exact comma-separated browser origins (scheme and host; no paths).
- `PHARMACY_AUTH_THROTTLE_SECRET`: random secret of at least 32 characters; keep it outside source control.
- `PHARMACY_PLATFORM_HOST` and `PHARMACY_PLATFORM_PORT`: listener configuration.
- `PHARMACY_TRUSTED_PROXY_ADDRESSES`: optional comma-separated direct proxy IP addresses. Only these peers may supply `X-Real-IP`; the reverse proxy must overwrite that header with the original client IP. `X-Forwarded-For` is intentionally ignored. Without this setting, throttling uses the direct TCP peer address.
- `NODE_ENV=production`: production mode, which requires Secure cookies.
- `PHARMACY_SECURE_COOKIES=false`: local development only and only with a loopback bind address.

Start with `npm run platform:start` from `server/`. The production listener must remain behind a trusted HTTPS reverse proxy and must not be exposed directly to the public internet. Do not reuse the legacy storefront database.

## Security boundaries and remaining gaps

- The new platform server is intentionally isolated; it does not replace or modify `server/server.mjs`, legacy storefront routes, or the legacy database.
- Enrollment-token issuance is restricted to the interactive local owner-setup CLI, which verifies the global System Owner permission. The `/api/v1/auth/enroll` endpoint accepts only the short-lived one-time bearer token and binds it to the target user; token issuance itself is never available over public HTTP.
- Logout enforces Origin and CSRF. Business mutation routes do not yet exist in this isolated server; when introduced, they must share authenticated-session, Origin, CSRF, branch-scope, permission, and resource-ownership middleware before being exposed.
- No self-service password recovery channel, MFA, customer ownership policies, courier assignment policies, or business API routes are claimed complete. The M0 data model remains a design blueprint; customer/order/prescription/fulfillment tables do not yet exist in the executable platform schema, so concrete record-ownership queries are deliberately deferred until their M3+ migrations and service contracts exist. Password recovery currently requires a trusted local System Owner action and out-of-band token delivery.
- Session tokens and CSRF tokens must never be logged, persisted in plaintext, returned in ordinary API JSON, or placed in URLs. The CSRF token is returned only once at login and retained by the trusted client for logout and future protected mutations.
- Login throttling uses HMAC-derived identifier/source keys. The HMAC secret must be stable across restarts and protected like an application secret. Behind a reverse proxy, configure only its exact direct IP in `PHARMACY_TRUSTED_PROXY_ADDRESSES` and configure it to overwrite `X-Real-IP`; untrusted forwarding headers are ignored.
- Password scrypt parameters require benchmarking on supported server hardware before release. Run `cd server && npm run platform:benchmark-scrypt -- 5` on each supported deployment device; the command performs one warm-up and reports hash/verify min, median and max timings without printing credentials. Record results by device and repeat under representative concurrent load before setting release thresholds.
- Authorization functions expect user IDs derived from verified sessions, never request JSON.
- Permission grants do not replace resource-level checks for customer ownership, prescriptions, order visibility or assigned courier deliveries.
- System Owner is highly privileged and should not be used for routine sales operations.
- No legacy database, server startup, or routes were modified.

## Validation

GitHub Actions runs Node.js 24, the complete server test suite (including shared request-policy tests), and fresh database migration/idempotency checks. The authentication service and HTTP transport tests must pass on the latest branch head before M2 acceptance. No manual deployment or production security certification is claimed.

## Remaining M2 work

1. Apply the shared authentication/Origin/CSRF/branch/permission gate to future business routes.
2. Implement concrete resource-level policy queries and tests alongside the actual customer, prescription, fulfillment and courier-assignment schemas; do not infer ownership from request-supplied IDs.
3. Benchmark scrypt on target hardware and review operational throttling/secret rotation.
4. Evaluate self-service recovery only after a verified out-of-band delivery provider exists; review account lifecycle behavior under multi-owner and concurrent administration scenarios.
5. Validate the platform server behind HTTPS reverse proxy and test session rotation under realistic browser behavior.
6. Integrate platform services into business APIs only after these controls; keep legacy cutover separate.
