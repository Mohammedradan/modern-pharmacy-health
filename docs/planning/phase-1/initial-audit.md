# Phase 1 — Initial Repository Audit

**Project:** Modern Pharmacy Health  
**Audit branch:** `audit/phase-1`  
**Baseline:** `planning/phase-0` (Phase 0 v1.1)  
**Status:** Initial static review; not a runtime or security certification  
**Date:** 2026-12-11

## 1. Executive summary

The current repository is a compact pharmacy storefront and delivery-order demonstration, not yet a pharmacy operations/ERP system. It has a Node.js HTTP server, SQLite schema, static Arabic web UI, a native Android WebView shell, customer orders, courier workflow, product catalog, prescription-image upload, support tickets, and an optional local AI support/health-information service.

The current code does not implement the core operational domains approved in Phase 0: point-of-sale sales, purchasing/receiving, batch and expiry control, stock movement ledger, reservations distinct from on-hand stock, returns/quarantine, branch isolation, cash shifts/registers, currencies/FX, accounting journals, immutable audit history, or backup/restore tooling.

The most important architectural gap is that the current order flow changes the product's on-hand stock directly. It does not create a separate reservation record or a stock movement, and delivery completion does not create a sale/payment/accounting transaction. This must be addressed before treating the current stock and order totals as authoritative pharmacy business records.

## 2. Repository inventory observed

### Root

- `README.md` is only a minimal title.
- `README-AR.md` documents the Android package, local server, LAN connection, and demo workflow.
- `modern-pharmacy-health.apk` is checked into the repository.
- `START-PHONE.cmd`, `START-PHONE-AI.cmd`, `START-AI.cmd`, and `START-PHONE.cmd` are launcher scripts.
- Main source areas are `server/`, `android/`, and `docs/`.

### Server

- `server/server.mjs`: single Node.js HTTP server; uses built-in `node:sqlite` `DatabaseSync`, synchronous SQL helpers, and a local transaction wrapper using `BEGIN IMMEDIATE`.
- `server/schema.sql`: current SQLite schema.
- `server/public/`: `index.html`, `app.js`, `catalog.js`, `style.css`, `support-ui.js`, and static images.
- `server/support.mjs`: support tickets, staff/deputy workflow, and AI support endpoints.
- `server/support-ai.mjs` and `server/health-knowledge.mjs`: optional local AI and predefined health-information logic.
- `server/start-phone.mjs`: selects a private IPv4 address and binds the server to it for LAN access.
- `server/start-with-ai.mjs`: optional Windows-oriented local AI runtime/model bootstrap with pinned SHA-256 checks.
- `server/package.json`: private ESM package, Node.js `>=24`, with only a `start` script; no declared test, migration, or build scripts.

### Android

- `android/src/com/modernpharmacy/app/MainActivity.java`: one native Activity that configures a server address and hosts the web application in a WebView.
- `android/AndroidManifest.xml`: min SDK 24, target SDK 32, Internet permission, and cleartext traffic enabled.
- `android/build.ps1`: custom Windows PowerShell build/sign/verify flow using Android SDK build tools and JDK.
- Android is a client shell around the server-hosted web UI; the reviewed source does not show a separate Android business database or offline transaction engine.

### Tests and automation

- No test files, test directory, migration directory, or CI workflow were present in the repository areas enumerated during this review.
- The package manifest exposes only `start`; automated test execution was not available from the repository scripts.
- This is a repository inspection finding, not proof that no untracked/local tests exist.

## 3. Confirmed functional behavior

1. Customer registration/login and demo account selection exist.
2. Customers can submit catalog orders or medicine-name requests and upload JPG/PNG prescription images.
3. Admins can review orders, set a price for a medicine-name request, assign a courier, manage products, and create courier accounts.
4. Couriers can move assigned orders through delivery and mark them delivered.
5. Customers can view their own orders and status events; admin order listing is broader.
6. Support tickets and an optional AI chat are present. Health-information logic contains predefined topics and routes some clinical questions away from the general support model.
7. Product prices are stored as integers in SQLite; the web UI converts entered/displayed values by dividing/multiplying by 100. The exact intended currency precision and legacy migration meaning still require a dedicated trace and decision.

## 4. Key findings and risks

### P0 — Core stock/order semantics are not compatible with Phase 0

- Catalog order creation checks `products.stock`, inserts order rows, then immediately executes `UPDATE products SET stock=stock-?`.
- Cancellation restores stock by updating the same product balance.
- There is no separate reservation table, no stock movement journal, no batch allocation, and no physical issue event.
- Marking an order delivered changes order state and appends an order event only; no sale document, payment, cash movement, or accounting posting is created.
- Consequently, the current `stock` field conflates available/on-hand/reserved quantities, and `delivered` is not a recorded financial sale.
- Admin product create/update accepts an arbitrary `stock` value and writes it directly to `products.stock`.

**Required direction:** introduce a ledger-backed stock model and separate order, reservation, sale, issue, and payment lifecycles. Do not reuse the current direct stock mutation as the future inventory authority.

### P0 — Missing pharmacy inventory and purchasing model

The current schema has a simple product row with name/category/price/stock/active fields. It does not contain suppliers, purchase documents/receipts, batches, expiry dates, stock locations, unit conversions, FEFO allocation, returns/quarantine, inventory counts, or per-branch balances/costs.

**Required direction:** design the product/unit/batch/stock movement/purchasing model from the approved Phase 0 data architecture before adding more UI features.

### P0 — No multi-branch data boundary

The reviewed schema has no branch table or branch ownership keys. User roles are global strings (`customer`, `agent`, `admin`); there is no branch membership/permission mapping.

**Required direction:** add explicit branch-aware service authorization and branch-owned operational records. Do not mechanically add `branch_id` to shared catalog entities.

### P0 — No financial/accounting records

The schema has order totals and product prices but no payment records, payment methods, cashboxes, shifts, customer balances/credit ledger, currencies, exchange rates, FX settlements, chart of accounts, or journal entries.

**Required direction:** keep order totals as commercial document data only; implement payment and accounting records as separate linked transactions according to Phase 0.

### P1 — No audit ledger or backup/restore workflow

There is an order status event table, but no general append-only audit log for price, stock, permission, user, payment, or administrative changes. No backup scheduling, SQLite backup workflow, off-device copy, restore command, or restore verification tests were found in the reviewed files.

**Required direction:** implement the approved audit events and three-layer backup design, then prove recovery with actual restore drills.

### P1 — Demo authentication must remain isolated from production

The server seeds demo customer/admin/agent accounts with a fixed demo password and exposes a demo-login endpoint. This is suitable only for a clearly isolated demo. The session token is random and stored as a SHA-256 digest; passwords use scrypt. Session cookies are HttpOnly and SameSite=Strict, and the server sets several useful response security headers.

However, the current local HTTP deployment does not set the Secure cookie attribute, and the Android manifest permits cleartext traffic. There is no visible production-mode switch that disables demo login/seeding. No rate-limiting or login lockout mechanism was found in the reviewed server routes.

**Required direction:** create explicit demo/development/production configuration, remove demo identities and demo login from production, require HTTPS for production, and add authentication abuse controls and security tests before deployment.

### P1 — Runtime and client architecture are LAN/demo-oriented

The normal server defaults to loopback; the phone launcher selects a private LAN interface and a separate port. Android embeds the server UI in a JavaScript-enabled WebView. This is consistent with a local demo, but it is not yet a complete production deployment or offline-client architecture.

**Required direction:** preserve the central-server model. Specify device enrollment, trusted LAN operation, HTTPS deployment, connection recovery, and explicit server-unavailable behavior. Do not add independent client-side business databases.

### P1 — AI/health support requires a separate product-safety review

Support and health-information code are real existing features and should not be deleted as part of a core ERP redesign. The reviewed code contains guardrails against medication/dose recommendations and routes some clinical requests to predefined information or pharmacy staff. However, this static code review does not validate medical accuracy, source currency, language quality, model behavior, or suitability under local pharmacy regulations.

**Required direction:** preserve the feature as a separately permissioned support module; perform a clinical-content, localization, privacy, and model red-team review before production use. It must not be treated as a substitute for pharmacist review.

## 5. Phase 0 alignment matrix

| Approved Phase 0 area | Current repository evidence | Initial status |
|---|---|---|
| Central local server + SQLite | Node HTTP server and local SQLite | Partial |
| LAN browser/Android clients | Phone launcher and Android WebView | Partial |
| Multi-branch schema and permissions | No branches or branch memberships in schema | Missing |
| Product catalog | Products table and storefront | Partial |
| Unit conversion and batch/FEFO | Not present | Missing |
| Ledger-backed stock movements | Direct product stock updates | Missing / incompatible |
| Separate reservations and sales | Order creation decrements stock; no sale record | Missing / incompatible |
| Purchasing and receiving | Not present | Missing |
| Returns and quarantine | Not present | Missing |
| Customer credit and payment methods | Not present | Missing |
| Currencies and FX | No currency/rate/settlement model | Missing |
| Double-entry accounting foundation | No accounts/journals | Missing |
| Audit log | Order state events only | Missing |
| Three-layer backup and restore drills | Not present in reviewed source | Missing |
| Automated tests | No test files/scripts found in enumerated repository | Missing / unverified |
| Support tickets | Present | Existing feature to preserve/review |
| Prescription upload | Present for JPG/PNG | Existing feature to preserve/review |
| AI/health information | Optional local AI + curated health logic | Existing feature; requires safety review |

## 6. Files reviewed

- `server/package.json`
- `server/schema.sql`
- `server/server.mjs`
- `server/support.mjs`
- `server/support-ai.mjs`
- `server/health-knowledge.mjs`
- `server/start-phone.mjs`
- `server/start-with-ai.mjs`
- `server/README.md`
- `server/public/index.html`
- `server/public/app.js`
- `server/public/catalog.js`
- `server/public/support-ui.js`
- `android/AndroidManifest.xml`
- `android/src/com/modernpharmacy/app/MainActivity.java`
- `android/build.ps1`
- `README-AR.md`
- Phase 0 planning documents under `docs/planning/phase-0/`

## 7. Git safety and verification boundary

A GitHub compare of `main` against `planning/phase-0` reported the planning branch 11 commits ahead and 0 behind. The compare listed only the five Phase 0 planning documents as additions; no application source files were changed by Phase 0. The `main` branch was not modified.

This audit is based on repository source inspection through GitHub. The application was not launched, the database was not opened or migrated, the Android APK was not installed, and no automated or manual runtime tests were executed. Findings about runtime behavior are therefore code-derived, not test-certified.

## 8. Recommended next audit work (before implementation)

1. Complete endpoint-by-endpoint review of authorization, input validation, order state transitions, and transaction boundaries.
2. Trace every price conversion and document the existing integer-price unit before any data migration.
3. Inventory all frontend screens/actions and map each to current API endpoints and intended Phase 0 workflows.
4. Review Android lifecycle, file chooser, origin validation, connection failure behavior, and build reproducibility.
5. Define a clean migration/rebuild strategy for the development database; do not assume the repository contains the local ignored database.
6. Turn the Phase 0 acceptance criteria into executable tests, especially stock/reservation/sale idempotency, unit conversions, branch isolation, LAN-only operation, rollback, and backup restoration.

**No application code or database schema was changed as part of this audit.**
