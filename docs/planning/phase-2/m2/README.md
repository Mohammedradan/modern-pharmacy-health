# M2 — Identity, Branch Access, Permissions and Audit

**Branch:** `implementation/phase-2-m2`  
**Baseline:** M0 approved technical blueprint and M1 merged platform foundation.  
**Status:** Initial authorization, branch access, role management and audit service slice implemented; validation is running in GitHub Actions.  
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

## Implemented

- Migration `0002_authorization_catalog.sql`:
  - explicit permission scope (`global` or `branch`);
  - system role templates: owner, branch manager, pharmacist, cashier, inventory officer, accountant, courier, support agent and customer;
  - stable permission vocabulary and initial role-permission grants based on the M0 matrix.
- `authorization.js`: checks active user, permission grant, role status and branch membership; global permissions require a global role assignment.
- `branches.js`: lists accessible branches and resolves requested/default branch only after active membership validation.
- `roles.js`: branch role assignment/revocation requires `roles.assign`, rejects self-assignment, protects the System Owner role and writes audit events in the same transaction.
- `audit.js`: appends structured audit events; SQLite triggers remain the mutation barrier.
- Bootstrap updated to assign the owner role globally for explicit global permissions and within the default branch for branch operations.
- Automated tests cover role grants, branch isolation, inactive membership, global permission scope, audit immutability, role assignment/revocation and privilege boundaries.

## Security boundaries

- Authorization functions expect a user ID obtained from a verified server-side session. Never pass a user ID supplied by request JSON.
- Permission grants alone do not establish access to a specific customer, order, prescription, courier assignment or other resource. Resource-level authorization must be checked separately by the domain service.
- The System Owner role is highly privileged. It is intended for setup/emergency administration, not routine sales.
- The Customer role intentionally receives no branch-staff grants in this migration. Customer self-service requires ownership checks in customer-facing services.
- Authentication, password hashing/enrollment, secure cookie/session lifecycle, CSRF protection, login throttling and recovery are not implemented by this slice. M0 lists session cookies as a proposal pending security review.
- No UI role editor or branch switching UI is included; v1 remains one default branch in the UI.
- Role assignment commands currently reject duplicate assignments; API-level idempotency-key integration will be applied when the versioned command API is implemented.

## Validation

GitHub Actions uses Node.js 24 and runs the complete server test suite plus fresh migration/idempotency checks. The latest run must pass before this slice is accepted.

## Next M2 work

1. Confirm the current Actions run passes all M2 tests.
2. Add user activation/deactivation and session-revocation behavior after the authentication design is approved.
3. Complete security review for password hashing parameters, session token generation/storage, cookie flags, CSRF and login throttling.
4. Integrate authorization middleware into the versioned API when those routes are introduced; do not retrofit unsafe shortcuts into legacy routes.
5. Add resource-level policy interfaces for customer-owned records, prescriptions and assigned deliveries.
6. Add idempotency-key handling to mutating role commands as part of the versioned API transaction layer.
