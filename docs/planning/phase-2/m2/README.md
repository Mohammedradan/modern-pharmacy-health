# M2 — Identity, Branch Access, Permissions and Audit

**Branch:** `implementation/phase-2-m2`  
**Baseline:** M0 approved technical blueprint and M1 merged platform foundation.  
**Status:** Initial authorization/catalog/branch/audit service slice in progress.  
**Scope:** Authorization primitives and role templates. No legacy application cutover.

## M0 rules applied

- Authorization combines active identity, permission, branch membership, resource scope and contextual rules.
- Hiding UI controls is not authorization; the server must enforce every command.
- Operational permissions are branch-scoped.
- Global permissions require explicit global role assignments.
- A default branch does not imply membership.
- Courier assignment and customer ownership remain additional resource-level checks.
- Role templates are configurable grants, not user identities.
- Exceptional approvals require contextual threshold/reason/audit checks in the relevant business service.

## Implemented in this slice

- Migration `0002_authorization_catalog.sql`:
  - explicit permission scope (`global` or `branch`);
  - system role templates: owner, branch manager, pharmacist, cashier, inventory officer, accountant, courier, support agent and customer;
  - stable permission vocabulary;
  - initial role-permission grants based on the M0 matrix.
- `authorization.js`: checks active user, permission grant, role status and branch membership; global permissions require a global role assignment.
- `branches.js`: lists accessible branches and resolves requested/default branch only after active membership validation.
- `audit.js`: appends structured audit events; SQLite triggers remain the mutation barrier.
- Bootstrap updated to assign the owner role globally for explicit global permissions and within the default branch for branch operations.
- Automated tests for role grants, branch isolation, inactive membership, global permission scope and audit immutability.

## Security boundaries

- `hasPermission` expects a user ID obtained from a verified server-side session. Never pass a user ID supplied by request JSON.
- Permission grants alone do not establish access to a specific customer, order, prescription, courier assignment or other resource. Resource-level authorization must be checked separately by the domain service.
- The System Owner role is highly privileged. It is intended for setup/emergency administration, not routine sales.
- The Customer role intentionally receives no branch-staff grants in this migration. Customer self-service requires ownership checks in customer-facing services.
- Authentication, password hashing/enrollment, secure cookie/session lifecycle, CSRF protection, login throttling and recovery are not implemented by this slice. M0 lists session cookies as a proposal pending security review.
- No UI role editor or branch switching UI is included; v1 remains one default branch in the UI.

## Validation

GitHub Actions runs on Node.js 24 and executes the full server test suite plus fresh migration/idempotency checks. A failing run is not accepted; fix the code and rerun before progressing.

## Next M2 work

1. Validate latest Actions run and fix all failures.
2. Add role assignment/revocation services with permission checks, branch membership validation and audit events.
3. Add user activation/deactivation and session-revocation behavior when the authentication design is approved.
4. Complete security review for password hashing parameters, session token generation/storage, cookie flags, CSRF and login throttling.
5. Integrate authorization middleware into the versioned API only when those API routes are introduced; do not retrofit unsafe shortcuts into the legacy routes.
6. Add resource-level policy interfaces for customer-owned records, prescriptions and assigned deliveries.
