# M10 — Backup, Security and Release

**Baseline:** M0–M9 merged. The M9 release gate ([RELEASE-ACCEPTANCE.md](../m9/RELEASE-ACCEPTANCE.md)) is the acceptance target this milestone supplies evidence for.
**Status:** Working spec. `M10` is named in [technical-blueprint.md](../technical-blueprint.md) ("Three-layer backup, restore drills, security and full acceptance suite") with no folder until this document. Batches: M10.2 delivered; M10.1, M10.3 and M10.4 not started.

## Objective

Make production cutover provable: backups that restore as one consistent set, a security posture asserted by tests plus a deployment preflight, and an acceptance suite that cleanly separates automated evidence from the physical-device and owner gates.

## Non-negotiable invariants

- Synthetic data until every RELEASE-ACCEPTANCE gate is signed off (§data policy).
- The platform database and `PHARMACY_PRIVATE_FILES_DIR` prescription files are backed up and restored as one consistent set (§6).
- Never restore by enabling legacy writes or copying balances between databases (§6).
- No passwords, activation tokens, session cookies, prescription bytes or other secrets in logs or release records (§3, §7).
- Evidence (device results, approver, workflow URLs) is recorded outside the repository; this repo stores only the runbook, worksheet and tooling.

## Three-layer backup

| Layer | What | Status |
|---|---|---|
| 1 — Verified database copy | `npm run backup` → `data/backup.js`: SQLite online backup verified with `integrity_check`, foreign-key check and migration-metadata count | Implemented and tested |
| 2 — Consistent private-files set | Snapshot `PHARMACY_PRIVATE_FILES_DIR` together with the layer-1 database copy, with a manifest (file count, per-file hashes, migration version) so database metadata and prescription files restore as one unit | **Gap — M10.1** (today `backup.mjs` copies the database only) |
| 3 — Retention and off-box copy | Operator-defined retention schedule plus a copy that survives host loss (explicit `PHARMACY_V1_BACKUP` destination and off-host replication of both layers) | **Gap — policy and tooling — M10.1** |

## Restore drill

A repeatable drill that restores the latest backup into an isolated location and re-runs integrity, foreign-key, migration-version and accounting/WAC reconciliation checks, requiring zero unexplained differences (RELEASE-ACCEPTANCE §5 last bullet, §6). Manual today; scripted under M10.1. Prescription files and their database metadata must be restored together as a consistent set.

## Security suite

Already enforced by the CI suite (keep green):

| Area | Tests |
|---|---|
| Android connection-origin policy | `android-network-policy.test.js` (+ host-side Java assertions in every APK build) |
| Request policy: session, Origin, CSRF, branch | `platform-request-policy.test.js` |
| Session lifecycle | `platform-session.test.js` |
| Authentication, throttling, enrollment | `platform-authentication.test.js`, `platform-http-authentication.test.js` |
| Authorization and permissions | `platform-authorization.test.js` |
| Prescription privacy and review | `platform-http-prescriptions.test.js` |
| Support ownership/branch isolation | `platform-http-support.test.js` |
| Customer self-service scoping | `platform-http-customer.test.js` |

Deployment posture: `node verify-deployment.mjs` (M10.2, delivered with this document) statically checks the production posture described in `server/README.md` and RELEASE-ACCEPTANCE §3 before the runtime starts — explicit origin allowlist (HTTPS only in production; no wildcards, credentials, paths or loopback; LAN mode restricted to private IPv4), throttle secret ≥ 32 characters, secure cookies, `NODE_ENV=production`, private files outside the web root and present, local-filesystem database path, loopback API listener — with warnings for `PHARMACY_TRUSTED_PROXY_ADDRESSES` and an off-box `PHARMACY_V1_BACKUP`. It cannot verify firewall rules, certificates, log redaction or supervision; those stay host checks.

## Acceptance suite wiring

- **§1 automated evidence:** existing CI workflow URLs and commit SHAs are retained with the release record.
- **§2 physical device:** recorded in [device-acceptance-worksheet.md](../m9/device-acceptance-worksheet.md); never closed from CI, emulator or browser evidence.
- **§3 static subset:** covered by `verify-deployment.mjs`; the rest (TLS termination, firewall, supervision, log rotation, owner/pharmacist accounts) stays manual on the host.
- **§4, §5, §7:** legacy inventory, pre-go-live smoke test and owner acceptance remain operator gates.

## Candidate batches

| Batch | Scope | Status |
|---|---|---|
| M10.1 | Layer-2 private-files snapshot with manifest, layer-3 retention/off-box guidance, scripted restore drill with integrity/FK/migration/WAC reconciliation | Not started |
| M10.2 | Deployment preflight `server/verify-deployment.mjs` + tests + README usage | Delivered with this document |
| M10.3 | Security-suite consolidation: named evidence list in CI + log-redaction assertion | Not started |
| M10.4 | Release evidence packaging: workflow SHA list, completed worksheet, smoke-test record template | Partial — worksheet delivered |

## Non-goals

- No legacy dual-write, no demo fixtures in production, no business-logic changes.
- Physical-device checks, host verification and production cutover cannot be signed off by tooling; they stay manual gates with recorded evidence.
