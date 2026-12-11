# M2 — Authentication and Session Security Design

**Status:** Design baseline for implementation review; no authentication code is claimed by this document.
**Applies to:** The new v1 platform database and the future versioned API only.
**Legacy boundary:** The legacy server, legacy database and current customer storefront authentication are not changed by this design.

## 1. Security objectives

- Authenticate identities using server-verified credentials; never trust a user ID, role, branch ID or permission list supplied in request JSON.
- Store password verifiers, not plaintext or reversibly encrypted passwords.
- Store only a cryptographic digest of opaque session tokens in SQLite.
- Make session expiry, revocation and user deactivation effective on the next authenticated request.
- Prevent cross-site request forgery for cookie-authenticated state changes.
- Avoid account enumeration and uncontrolled password-guessing attempts.
- Keep authentication failures and security-sensitive changes auditable without logging passwords, raw tokens, cookies or recovery secrets.

## 2. Password credential policy

Use Node.js built-in `crypto.scrypt` so the implementation does not add a native dependency. The initial reviewed parameter set is:

- random salt: 16 bytes minimum;
- derived key: 64 bytes;
- `N=2^15`, `r=8`, `p=1`;
- explicit bounded `maxmem` above the calculated working memory;
- algorithm identifier and parameter version stored with the verifier.

The parameters must be benchmarked on the actual supported server hardware before release. The verifier format must be versioned so parameters can be upgraded after successful authentication. Compare derived keys with `timingSafeEqual` after checking equal lengths.

New credentials must be established through a one-time enrollment flow. Bootstrap must continue to create no password. Do not ship a default password, shared setup secret or credential in source control. Enrollment tokens must be random, single-use, short-lived, stored hashed, and invalidated after use. The initial owner enrollment must require an explicit local administrative setup action.

Password policy should reject commonly compromised passwords using a local denylist where feasible, allow password managers and long passphrases, and avoid arbitrary periodic password changes. Require a credential change after recovery or suspected compromise.

## 3. Session token and lifecycle

- Generate an opaque token using at least 32 cryptographically random bytes.
- Send the raw token only in a cookie; persist SHA-256(token) in `sessions.token_hash`. Never persist or log the raw token.
- Session cookie name: `__Host-pharmacy_session`; attributes: `Secure; HttpOnly; SameSite=Lax; Path=/`, with no Domain attribute. Production must use HTTPS. Local HTTP development must use an explicitly separate development configuration and cookie name; it must never silently weaken production settings.
- Rotate the token after login, privilege elevation, password change, recovery and other credential-sensitive events. Revoke the previous session in the same transaction.
- Enforce an absolute lifetime and an idle lifetime on every request. Initial targets: 12-hour absolute lifetime and 30-minute idle lifetime for staff sessions; customer session duration may be separately configured after UX review. These are proposed defaults, not regulatory requirements.
- Update last-seen timestamps with throttling to avoid a write on every request.
- Logout revokes the current session server-side and expires the cookie.
- Password reset, user deactivation and security incident response must revoke all sessions for that user.
- Session validation must join the active user and reject revoked, expired or inactive records.

The current `sessions` table has `created_at`, `expires_at`, `revoked_at` and `last_seen_at`. Before implementation, add an explicit idle-expiry field or derive idle expiry from last_seen_at using a configured duration. Do not overload the absolute `expires_at` meaning.

## 4. CSRF and browser request protections

Because authentication uses cookies, every state-changing browser request must carry a CSRF token validated server-side. Use a synchronizer token bound to the authenticated session, delivered to the same-origin application through a non-cookie response mechanism and submitted in a dedicated request header. Store only its digest in the session record. Reject missing or mismatched tokens.

Also:
- validate the request Origin against the configured application origin for state-changing browser requests;
- reject cross-origin credentialed requests; do not use wildcard CORS;
- use JSON content types for API mutations and reject unexpected content types;
- use SameSite as defense in depth, not as the only CSRF defense;
- never put session or CSRF tokens in URLs.

Non-browser LAN clients must use an explicitly documented authentication flow and must not bypass session validation or authorization.

## 5. Login throttling and account privacy

- Return the same public error for unknown user, wrong password and disabled account.
- Apply throttling by normalized account identifier and source address, with bounded exponential delay and temporary lockout; avoid permanent lockout that enables denial of service.
- Use a dummy scrypt verification for unknown accounts to reduce timing differences.
- Record security events (login success/failure, throttling, logout, password change, enrollment, recovery, session revocation) without recording secrets.
- Do not trust forwarded IP headers unless the immediate proxy is explicitly trusted and configured.

## 6. User activation and session revocation

User deactivation must be a single transaction that:
1. marks the user inactive;
2. revokes all active sessions;
3. appends an audit event with actor, target, branch scope, reason, request ID and timestamp.

Reactivation must not restore old sessions. The user must authenticate again. Removing branch membership must block branch access immediately; whether it revokes all sessions or only invalidates branch context is a policy choice for the API layer, but no request may continue using stale branch authorization.

## 7. Authorization integration contract

- Resolve identity only from a validated session.
- Resolve branch context through active membership on every request that performs branch work.
- Call permission checks in the server-side command handler, not only in UI routes.
- Perform resource-level checks after loading the resource from the database: customer ownership for customer records/orders/prescriptions; assigned-courier identity for delivery updates; branch match for all branch-owned records.
- A permission such as `orders.read` does not itself grant access to every order.
- Use transaction boundaries so authorization-sensitive state changes, domain writes and audit events commit or roll back together.
- Return non-enumerating not-found/forbidden responses where revealing resource existence would disclose another user's data.

## 8. Required acceptance tests

1. Correct password authenticates; incorrect and unknown account responses are indistinguishable.
2. Plaintext passwords and raw session tokens never appear in the database, logs or API responses.
3. Session token digest lookup succeeds; raw token is never accepted from query parameters or request JSON.
4. Expired, idle-expired, revoked and inactive-user sessions are rejected.
5. Logout, password change, recovery and deactivation revoke the intended sessions.
6. Session rotation invalidates the previous token atomically.
7. Missing, invalid and cross-session CSRF tokens reject mutations.
8. Invalid Origin and cross-origin credentialed requests are rejected.
9. Login throttling applies without permanent account lockout or account enumeration.
10. Customer A cannot read Customer B's order or prescription even when both are authenticated.
11. A courier cannot update a delivery not assigned to that courier.
12. Branch membership removal blocks branch operations immediately.
13. Authentication and security audit events contain no secrets.
14. Existing legacy routes and the legacy database remain unchanged until a separately approved cutover.

## 9. Implementation sequence

1. Review and approve this design and benchmark scrypt on target hardware.
2. Add the minimal migration for session CSRF/idle-expiry data and one-time enrollment records.
3. Implement credential hashing/verification and owner enrollment.
4. Implement session creation, validation, rotation, logout and revocation.
5. Implement CSRF, Origin validation and login throttling.
6. Implement user activation/deactivation with transactional session revocation and audit.
7. Add resource-level policy helpers and tests against real domain tables when those tables are introduced.
8. Integrate into versioned API routes only; keep legacy cutover separate.

No authentication, session, CSRF or password implementation is complete until the automated tests above run successfully on Node.js 24 and a security review is recorded.
