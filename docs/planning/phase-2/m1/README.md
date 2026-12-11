# M1 — Platform Foundation

**Branch:** `implementation/phase-2`  
**Status:** Initial foundation slice committed; execution tests still need to be run in a Node.js 24 environment.  
**Scope:** Migration infrastructure and foundational identity/branch/security tables only.

## What is included

- A checksummed SQLite migration runner at `server/src/platform/migrations.js`.
- An isolated CLI command: `npm run migrate`.
- A new v1 database path: `server/data/modern-pharmacy-v1.sqlite`, overridable with `PHARMACY_V1_DB`.
- Initial migration `0001_platform_foundation.sql` with:
  - branches and global user identities;
  - password credential records and hashed session-token records;
  - roles, permissions, branch memberships and scoped role assignments;
  - currency configuration, with YER initially configured as the base currency and two minor-unit decimals, matching the verified legacy display convention;
  - append-only audit log enforced by SQLite triggers for ordinary SQL UPDATE/DELETE;
  - idempotency-key storage;
  - application settings.
- Node's built-in test runner and focused migration tests.

## Important isolation and safety boundary

The existing demo server still uses the legacy `server/schema.sql` and `server/pharmacy.sqlite` data model. M1 deliberately does **not** switch the running application to the new database yet.

The v1 migration command writes only to `modern-pharmacy-v1.sqlite` by default. It does not migrate, overwrite, delete or modify the ignored legacy local database. No production or customer data migration is attempted.

Do not point `PHARMACY_V1_DB` at the legacy database path. The v1 schema is a clean foundation and the legacy demo schema is not compatible with it.

## Run locally

Requirements: Node.js 24 or newer.

From `server/`:

```bash
npm test
npm run migrate
```

To use a different isolated v1 database path:

```bash
PHARMACY_V1_DB=./data/phase2-test.sqlite npm run migrate
```

The test suite creates temporary databases and removes them after each test.

## Current design choices

- Opaque TEXT identifiers; the final UUID version remains a documented decision before business-domain migrations.
- Global user identity with optional phone/email fields; login identifier policy is not yet implemented or frozen.
- Branch-specific role assignments are tied to branch membership; global role assignments are represented separately.
- Currency amount scale is explicit. YER is initialized with two minor-unit decimals because the audited legacy UI used values in hundredths of a Yemeni rial; local statutory/accounting validation remains a separate requirement.
- Audit rows are append-only through database triggers and normal application APIs must also deny mutation.
- Migration checksums prevent silent edits to already-applied migrations.

## Not yet included

- No changes to existing login, session handling, catalog, orders or storefront routes.
- No POS, purchasing, batch inventory, reservation or accounting business tables.
- No default branch or demo user is seeded by this migration; a controlled bootstrap command is a separate M1 task.
- No migration has been run against the developer's local database from this remote commit.
- No test execution is claimed in this document.

## M1 exit criteria

1. Run `npm test` successfully under Node.js 24+.
2. Run migration twice against a fresh temporary v1 DB; first run applies migration and second run is a no-op.
3. Verify foreign keys, unique default branch, role scoping, append-only audit triggers and migration checksum behavior.
4. Add a controlled bootstrap routine that creates exactly one default branch and initial owner identity without hard-coded demo credentials.
5. Add startup readiness checks for schema version and SQLite capabilities.
6. Document backup/restore compatibility for the new DB.
7. Keep the legacy server behavior unchanged until a deliberate v1 application cutover milestone is approved.
