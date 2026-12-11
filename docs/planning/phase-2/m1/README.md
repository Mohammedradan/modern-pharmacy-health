# M1 — Platform Foundation

**Branch:** `implementation/phase-2`  
**Status:** Initial foundation slice and automated Node.js 24 validation are committed; bootstrap, readiness checks and backup/restore documentation remain outstanding.  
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
- GitHub Actions validation workflow at `.github/workflows/phase2-m1-validation.yml`, using Node.js 24.

## Automated validation

The first GitHub Actions run completed successfully:

- Workflow: **Phase 2 M1 validation**
- Run: [#1](https://github.com/Mohammedradan/modern-pharmacy-health/actions/runs/48835254646)
- Node.js 24 setup: passed.
- `npm test`: passed.
- Fresh isolated database migration: passed.
- Second migration run: passed and confirmed no migration was applied again.

This validates the current migration/test slice in GitHub Actions. It does not mean all M1 exit criteria are complete.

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
- No startup readiness checks have been added yet.
- No backup/restore drill has been performed for the new database.
- No production cutover or legacy database migration is included.

## Remaining M1 exit criteria

1. Add a controlled bootstrap routine that creates exactly one default branch and initial owner identity without hard-coded demo credentials.
2. Add startup readiness checks for schema version and SQLite capabilities.
3. Document backup/restore compatibility for the new DB and add a practical isolated restore verification.
4. Extend automated tests where needed for migration checksum tampering and relevant failure/rollback behavior.
5. Keep the legacy server behavior unchanged until a deliberate v1 application cutover milestone is approved.
