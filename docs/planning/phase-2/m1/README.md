# M1 — Platform Foundation

**Branch:** `implementation/phase-2`  
**Status:** Foundation slice implemented and validated by GitHub Actions on Node.js 24.  
**Scope:** Platform foundation only; the legacy application has not been cut over.

## Included

- Checksummed SQLite migration runner and isolated `npm run migrate`.
- Initial platform schema: branches, users, credentials, sessions, roles, permissions, memberships, currencies, audit log, idempotency keys and app settings.
- Controlled initial setup: `npm run bootstrap`.
- Database readiness checks: `server/src/platform/runtime/readiness.js`, also executed after `npm run migrate`.
- SQLite online backup and verification utility: `npm run backup`.
- Automated tests for migrations, checksum tampering, rollback, bootstrap, readiness and backup verification.
- GitHub Actions workflow using Node.js 24.

## Automated validation

Latest validation passed:
- [GitHub Actions run #13](https://github.com/Mohammedradan/modern-pharmacy-health/actions/runs/48836377563)
- Node.js 24 setup: passed.
- `npm test`: passed, including bootstrap, readiness, online backup verification, checksum tampering and failed-migration rollback.
- Fresh isolated database migration and idempotent rerun: passed.
- Post-migration readiness checks: passed.

Earlier baseline runs:
- [Run #1](https://github.com/Mohammedradan/modern-pharmacy-health/actions/runs/48835254646)
- [Run #2](https://github.com/Mohammedradan/modern-pharmacy-health/actions/runs/48835418498)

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

**Authentication limitation:** bootstrap intentionally does not create a password credential or login session. It is identity/branch initialization only. The owner cannot authenticate until a secure credential-enrollment flow is implemented in the identity phase. No default password or demo credential is generated.

Create and verify an isolated SQLite backup:

```bash
PHARMACY_V1_BACKUP="./data/modern-pharmacy-v1.backup.sqlite" npm run backup
```

The backup utility uses SQLite's online backup API, then opens the copy and checks SQLite integrity, foreign-key consistency, migration metadata and readiness. The automated test performs this verification in an isolated temporary environment. It is not yet a full operational disaster-recovery drill involving separate physical storage or off-site copies.

## Readiness checks

The readiness module checks:
- foreign-key enforcement on the active connection;
- JSON function availability;
- STRICT table support via the migrated branches table;
- presence of applied migration metadata;
- SQLite quick integrity check.

The migration CLI runs these checks after migrations. They are not wired into the legacy server startup, intentionally avoiding an application cutover. The future v1 server must call the readiness assertion before accepting requests.

## Deferred beyond this M1 slice

1. Secure owner credential enrollment and login/session implementation belong to the identity phase; bootstrap creates no usable login credential.
2. A full operational restore drill to separate storage remains necessary before production use. The current automated test verifies a clean isolated backup copy, not off-site disaster recovery.
3. Keep legacy server behavior unchanged until a separately approved v1 cutover milestone.
