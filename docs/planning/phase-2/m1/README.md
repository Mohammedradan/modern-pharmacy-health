# M1 — Platform Foundation

**Branch:** `implementation/phase-2`  
**Status:** Migration foundation, controlled bootstrap, readiness checks and isolated verified-backup test are implemented. Automated Node.js 24 validation is required before M1 is accepted.  
**Scope:** Platform foundation only; the legacy application has not been cut over.

## Included

- Checksummed SQLite migration runner and isolated `npm run migrate`.
- Initial platform schema: branches, users, credentials, sessions, roles, permissions, memberships, currencies, audit log, idempotency keys and app settings.
- Controlled initial setup: `npm run bootstrap`.
- Database readiness checks: `server/src/platform/readiness.js`.
- SQLite online backup and verification utility: `npm run backup`.
- Automated tests for migrations, bootstrap, readiness and backup verification.
- GitHub Actions workflow using Node.js 24.

## Validation workflow

The initial M1 slice passed:
- [Run #1](https://github.com/Mohammedradan/modern-pharmacy-health/actions/runs/48835254646)

A second run after documentation update also passed:
- [Run #2](https://github.com/Mohammedradan/modern-pharmacy-health/actions/runs/48835418498)

The new bootstrap/readiness/backup tests are included in the latest commit and must pass in the next Actions run before this expanded slice is treated as validated.

## Isolated database boundary

The v1 database defaults to `server/data/modern-pharmacy-v1.sqlite`, or the path in `PHARMACY_V1_DB`. Do not point it at the legacy database. Existing server startup, routes and legacy data are unchanged. No legacy data migration or production cutover is included.

## Local commands (Node.js 24+)

From `server/`:

```bash
npm test
npm run migrate
```

Bootstrap requires explicit owner details and refuses a database that already contains any branch or user:

```bash
PHARMACY_OWNER_NAME="Initial Owner" PHARMACY_OWNER_PHONE="+9677XXXXXXXX" npm run bootstrap
```

You may provide `PHARMACY_OWNER_EMAIL` instead of a phone number. The bootstrap creates one default branch, one owner identity, branch membership, the system owner role assignment and an audit event in one transaction.

**Important authentication limitation:** bootstrap intentionally does not create a password credential or a login session. It is identity/branch initialization only. The owner cannot authenticate until a secure credential-enrollment flow is implemented in the identity phase. No default password or demo credential is generated.

Create and verify an isolated SQLite backup:

```bash
PHARMACY_V1_BACKUP="./data/modern-pharmacy-v1.backup.sqlite" npm run backup
```

The backup utility uses SQLite's online backup API, then opens the copy and checks SQLite integrity, foreign-key consistency, migration metadata and readiness. This automated isolated verification is not yet a full operational disaster-recovery drill involving separate physical storage or off-site copies.

## Readiness checks

The readiness module checks:
- foreign-key enforcement on the active connection;
- JSON function availability;
- STRICT table support via the migrated branches table;
- presence of applied migration metadata;
- SQLite quick integrity check.

It is currently a callable platform utility and test target. It is not wired into the legacy server startup, intentionally avoiding an application cutover.

## Remaining M1 exit criteria

1. Confirm the latest GitHub Actions run passes all newly added bootstrap/readiness/backup tests.
2. Add checksum-tampering and migration-failure rollback tests.
3. Decide and implement secure owner credential enrollment before enabling login for the bootstrapped owner.
4. Perform a documented restore drill to a clean environment and verify records, schema, foreign keys and balances as business tables are introduced.
5. Keep legacy server behavior unchanged until a separately approved v1 cutover milestone.
