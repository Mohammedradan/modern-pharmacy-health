# M9 Release Acceptance and Controlled Cutover

**Status:** Prepared; physical-device acceptance and production cutover have not been performed.  
**Data policy:** Use synthetic data until all gates are signed off.  
**Runtime:** The platform-only runtime from M9.30 is the only approved web/Android entrypoint. The legacy demo runtime is not a production fallback.

This runbook is the final acceptance gate for M9. It distinguishes automated evidence already produced by CI from checks that require the actual pharmacy device, network, deployment host and responsible owner.

## 1. Evidence already automated

The following are enforced by the repository and CI; retain the latest successful workflow URLs and commit SHAs with the release record:

- Platform API, domain and HTTP regression suites.
- **T6 browser acceptance:** `server/browser-tests/platform-rtl-browser.e2e.mjs` runs Playwright Chromium for guest, owner-authorized staff and customer workspaces at 375×812, 390×844, 768×1024, 844×390 and 1440×900; it asserts Arabic RTL direction, document/element horizontal-overflow boundaries, mobile staff drawer behavior, customer profile access and 44px touch navigation targets. The CI run is evidence for emulated browser layouts only, not physical Android/WebView acceptance.
- Fresh database migrations and idempotent migration rerun.
- Backup integrity, foreign-key and accounting/WAC reconciliation tests.
- Android host-side connection-origin policy assertions.
- HTTPS-only release APK build and separate LAN-development APK build.
- Platform-only web runtime: static file isolation, API v1 proxy, legacy API rejection and startup health identity.
- Product lifecycle guards, branch isolation, permissions, prescription privacy and support isolation.

Automated APK compilation, origin-policy assertions and T6 Playwright viewport checks do not prove behavior on a real handset or the intended Wi-Fi network. Keep §2 pending until the physical-device worksheet is completed on the actual supported Android device and pharmacy Wi-Fi.

## 2. Physical-device acceptance (manual gate)

Use at least one supported Android 7+ device and the actual pharmacy Wi-Fi. Use synthetic accounts, products, orders and JPEG/PNG test images only.

Record the device model, Android version, app build/commit, test date, server origin type and result for each item.

| Check | Expected result | Result |
|---|---|---|
| HTTPS release APK with valid HTTPS origin | Connects successfully | Pending |
| HTTPS release APK with any HTTP origin, including private LAN | Rejects connection | Pending |
| LAN-development APK on the same trusted private Wi-Fi | Connects only to the configured private IPv4 origin | Pending |
| LAN-development APK with public HTTP, localhost, loopback or link-local origin | Rejects connection | Pending |
| WebView navigation and subresources | Same-origin only; cross-origin content blocked | Pending |
| HTTPS health reference | Opens externally only after deliberate user action | Pending |
| JPEG and PNG document picker | Selects content URI; cancellation handled safely | Pending |
| Prescription upload | Authenticated upload succeeds; image remains private | Pending |
| Wi-Fi loss/rejoin and server restart | Clear recoverable error; no silent origin change | Pending |
| Release artifact manifest | Cleartext disabled; LAN artifact remains development-only | Pending |

Do not mark this gate complete from emulator-only, browser-only or CI evidence.

Record results in the fillable [device-acceptance-worksheet.md](device-acceptance-worksheet.md), then transcribe them into the release record outside this repository (§7).

## 3. Production deployment gate

Before accepting real customer or prescription data, verify all of the following on the deployment host:

- Node.js 24 runtime and the documented platform-server.mjs deployment behind a trusted reverse proxy.
- HTTPS termination with a valid certificate; redirect or reject plaintext HTTP at the public edge.
- Exact PHARMACY_ALLOWED_ORIGINS; no wildcard or unused origins.
- PHARMACY_SECURE_COOKIES=true.
- A persistent, randomly generated PHARMACY_AUTH_THROTTLE_SECRET of at least 32 characters, stored outside source control.
- PHARMACY_PRIVATE_FILES_DIR outside the public web root, with least-privilege filesystem permissions and encrypted host/storage backups.
- Persistent SQLite location on a supported local filesystem; do not place the live database on an unreliable network share.
- Process supervision, restart policy, disk-space monitoring, log rotation and alerting. Logs must not contain passwords, activation tokens, session cookies, prescription bytes or other secrets.
- Firewall exposes only the HTTPS reverse-proxy port. The platform API listener and database are not exposed to the LAN or public internet.
- Owner account enrolled through the one-time trusted-terminal process; no bootstrap activation token is retained.
- At least one pharmacist account has the minimum required review permissions; ordinary support agents cannot read prescription images or approve prescriptions.
- Backup schedule, retention and restore operator are defined.

Do not use start-phone.mjs, start-platform.mjs or the LAN-development APK as the production deployment mode.

## 4. Database initialization and legacy handling

The current project is not approved for silent migration or dual-writing between the legacy demo database and the platform database.

1. Inventory the legacy database and identify whether it contains any real business data. Do not assume demo fixtures are production records.
2. If there is no real data, initialize a fresh platform database with the documented migration and owner-bootstrap commands. Keep the legacy database archived and read-only; do not copy demo fixtures into production.
3. If real data exists, stop and prepare a separately reviewed, repeatable migration plan. Map customers, products, units, branches, stock batches, supplier documents, orders, invoices, payments and accounting history. Reconcile opening stock and financial balances before enabling writes.
4. Take a verified backup before migration and a second backup immediately before cutover. Record integrity, foreign-key results, migration version and accounting/WAC reconciliation.
5. Never delete the legacy database or its files as part of the cutover. Retain a protected read-only archive until the owner approves the retention schedule and restore test.
6. Do not run legacy and platform systems as simultaneous write authorities. Pick one cutover timestamp and one authoritative database.

## 5. Pre-go-live smoke test

On the production-like deployment, with synthetic data:

- Enroll the owner and sign in; verify branch context comes from the session.
- Create one test product, publish it explicitly to one branch, receive a test batch and verify stock projections.
- Submit and accept a test order; verify reservation, sale, inventory issue, invoice and payment remain distinct lifecycle steps.
- Test a prescription-required order with an approved pharmacist review and verify an unrelated or unapproved prescription cannot satisfy it.
- Open a support ticket and verify customer ownership and branch isolation.
- Verify a courier sees only assigned deliveries.
- Archive a zero-stock test product and verify it disappears from all branch storefronts; reactivate it and verify it remains unpublished until explicit branch publication.
- Verify an archived product cannot receive stock through adjustment gain or movement reversal.
- Run inventory and accounting/WAC reconciliation; require zero unexplained differences.
- Restore the latest backup to an isolated location and repeat integrity, foreign-key and reconciliation checks (`npm run restore-drill` rehearses this into a throwaway directory).

Record results in the fillable [smoke-test-record.md](smoke-test-record.md), then transcribe them into the release record outside this repository (§7).

## 6. Rollback and incident boundary

- Before cutover, capture a verified backup and record the exact release commit and migration version.
- If a blocking issue occurs before real transactions, disable external access and restore the pre-cutover platform snapshot. Keep the legacy archive read-only.
- If real transactions have been accepted, do not simply restore an older database and discard them. Stop writes, preserve forensic copies, reconcile the transaction window and execute a reviewed recovery plan.
- Never roll back by enabling legacy writes or copying current balances directly between databases.
- Prescription files and their database metadata must be backed up and restored as a consistent set.

## 7. Release authorization

Production cutover remains blocked until the physical-device checklist is completed, production deployment controls are verified, backup restoration is demonstrated, and the responsible pharmacy owner explicitly accepts the release. Record the evidence and approver outside this code repository; do not store credentials or private customer data in the release record.
