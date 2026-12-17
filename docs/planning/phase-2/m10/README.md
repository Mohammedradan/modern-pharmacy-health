# M10 — Backup, Security and Release

**Baseline:** M0–M9 merged. The M9 release gate ([RELEASE-ACCEPTANCE.md](../m9/RELEASE-ACCEPTANCE.md)) is the acceptance target this milestone supplies evidence for.
**Status:** Working spec. `M10` is named in [technical-blueprint.md](../technical-blueprint.md) ("Three-layer backup, restore drills, security and full acceptance suite") with no folder until this document. Batches: M10.1–M10.4 delivered; the device worksheet and smoke-test record remain fill-in operator gates (§2, §5, §7).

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
| 2 — Consistent private-files set | Snapshot `PHARMACY_PRIVATE_FILES_DIR` together with the layer-1 database copy, with a manifest (file count, per-file hashes, migration version) so database metadata and prescription files restore as one unit | Implemented and tested (M10.1) |
| 3 — Retention and off-box copy | Operator-defined retention schedule plus a copy that survives host loss (explicit `PHARMACY_V1_BACKUP` destination and off-host replication of both layers) | Guidance below (M10.1); retention and off-host replication stay operator policy |

### Layer-3 retention and off-box guidance (M10.1)

Tooling stops at the host: `npm run backup` writes the snapshot as `<backup>.sqlite`, `<backup>.sqlite.manifest.json` and `<backup>.sqlite.files/` at the `PHARMACY_V1_BACKUP` destination, and the preflight warns when that destination is unset. Operators own the rest:

- **Retention:** keep a rolling window (for example daily for a week, weekly for a month) and keep at least one snapshot per release beside the release record; delete expired snapshots together with their `.manifest.json` and `.files/` siblings so incomplete sets never accumulate.
- **Off-box copy:** replicate all three parts of each snapshot — database, manifest and files directory — to storage that survives host loss; a copy on the same host is not off-box. Prefer encrypted transport and storage for prescription files (RELEASE-ACCEPTANCE §5).
- **Verification:** point `PHARMACY_V1_BACKUP` at the downloaded copy and run `npm run restore-drill` so the drill proves the off-host copy itself, not only the source.

## Restore drill

A repeatable drill that restores the latest backup into an isolated location and re-runs integrity, foreign-key, migration-version and accounting/WAC reconciliation checks, requiring zero unexplained differences (RELEASE-ACCEPTANCE §5 last bullet, §6). Scripted since M10.1: `npm run restore-drill` restores the snapshot into a throwaway directory, re-verifies the manifest hashes and migration metadata, reconciles accounting and WAC inventory branch by branch, prints a JSON report and exits 0 only with zero unexplained differences (1 on any failure, including tampering). Prescription files and their database metadata are restored together as a consistent set; a tampered database or file aborts the restore before anything is written over a target.

## Security suite

Already enforced by the CI suite (keep green). Since M10.3 the list below is also a **named evidence step in CI**: `npm run test:security` runs exactly these files as its own check (`Security suite evidence (M10.3 named list)`), so release evidence can point at a distinct result instead of the aggregate suite. Add any new security test to that script and to this table.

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
| Log redaction: no passwords, tokens, cookies or prescription bytes in any log sink | `platform-log-redaction.test.js` (static wiring assertions + sentinel flows through the real HTTP server) |

Deployment posture: `node verify-deployment.mjs` (M10.2, delivered with this document) statically checks the production posture described in `server/README.md` and RELEASE-ACCEPTANCE §3 before the runtime starts — explicit origin allowlist (HTTPS only in production; no wildcards, credentials, paths or loopback; LAN mode restricted to private IPv4), throttle secret ≥ 32 characters, secure cookies, `NODE_ENV=production`, private files outside the web root and present, local-filesystem database path, loopback API listener — with warnings for `PHARMACY_TRUSTED_PROXY_ADDRESSES` and an off-box `PHARMACY_V1_BACKUP`. It cannot verify firewall rules, certificates, log redaction or supervision; those stay host checks.

## Acceptance suite wiring

- **§1 automated evidence:** existing CI workflow URLs and commit SHAs are retained with the release record — generate the paste-ready list with `npm run release-evidence` (`server/release-evidence.mjs [--commit <sha> ...]`), which queries the Actions API per commit and flags commits with no runs (pass a PR head sha for merged PRs).
- **§2 physical device:** recorded in [device-acceptance-worksheet.md](../m9/device-acceptance-worksheet.md); never closed from CI, emulator or browser evidence.
- **T6 browser evidence:** `server/browser-tests/platform-rtl-browser.e2e.mjs` is part of the `Phase 2 platform validation` CI job. It covers the current React access/store/staff/customer routes in Chromium at five viewport profiles; it does not exercise the Android Java WebView bridge, OS camera/document picker, APK origin enforcement on a handset, or actual Wi-Fi loss/rejoin. Treat it as supplemental §1 evidence only.
- **§3 static subset:** covered by `verify-deployment.mjs`; the rest (TLS termination, firewall, supervision, log rotation, owner/pharmacist accounts) stays manual on the host.
- **§4, §5, §7:** legacy inventory and owner acceptance remain operator gates; the pre-go-live smoke test is recorded in the fillable [smoke-test-record.md](../m9/smoke-test-record.md).

## Candidate batches

| Batch | Scope | Status |
|---|---|---|
| M10.1 | Layer-2 private-files snapshot with manifest, layer-3 retention/off-box guidance, scripted restore drill with integrity/FK/migration/WAC reconciliation | **Delivered — #116** |
| M10.2 | Deployment preflight `server/verify-deployment.mjs` + tests + README usage | Delivered with this document |
| M10.3 | Security-suite consolidation: named evidence list in CI + log-redaction assertion | **Delivered — #117** |
| M10.4 | Release evidence packaging: workflow SHA list, completed worksheet, smoke-test record template | **Delivered — #118** (worksheets stay fill-in operator gates) |

## Non-goals

- No legacy dual-write, no demo fixtures in production, no business-logic changes.
- Physical-device checks, host verification and production cutover cannot be signed off by tooling; they stay manual gates with recorded evidence.
