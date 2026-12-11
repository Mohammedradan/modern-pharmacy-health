# Phase 1 — Final Detailed Audit and Phase 2 Handover

**Project:** Modern Pharmacy Health  
**Branch:** `audit/phase-1`  
**Baseline:** `planning/phase-0` (approved v1.1)  
**Date:** 2026-12-11  
**Status:** Static repository audit completed; implementation not started

## 1. Executive decisions

1. The Android APK is **not a customer-only app**. It is a role-neutral WebView client for the same web application. After login it exposes customer, admin, or delivery-agent workflows according to the authenticated account.
2. The Android native layer does not implement its own business API client. It loads the server's web UI; the JavaScript frontend calls the REST endpoints listed below. Therefore Android depends on the frontend/API contract indirectly, not through hard-coded native endpoint calls.
3. The current price storage unit is confirmed: **integer hundredths of one Yemeni rial**. For example, database value `1200` is displayed as `12.00 ر.ي`. The UI divides by 100 for display and multiplies by 100 (rounded to an integer) on save.
4. No SQLite database file is committed under `server/data/` in the repository tree; that directory is explicitly ignored by `server/.gitignore`. The runtime creates `server/data/pharmacy.sqlite` and seeds sample products/demo users if the relevant tables are empty. The README's table claiming a sample DB is included in the package is inconsistent with the current Git-tracked tree.
5. Together with the owner's confirmation that there is no real business data and the system has not been deployed, the recommended v1 path is a **new clean database/schema**, not a production data migration. Keep the legacy schema only as a reference during redesign; do not migrate its demo rows.
6. The AI health assistant and local model runtime are **deferred and isolated from v1 scope**. They must not be a dependency of core pharmacy operations or the Phase 2 critical path.
7. Preserve useful storefront, customer, prescription-intake, delivery, and support experiences. Rebuild the stock, purchasing, sales, reservation, payment, accounting, audit, and backup engines on the approved Phase 0 architecture.

## 2. Android application audit

### 2.1 What the APK actually is

`android/src/com/modernpharmacy/app/MainActivity.java` implements a native connection screen and a WebView container. It:

- asks the user for the pharmacy server URL and stores it in SharedPreferences;
- accepts HTTPS URLs, or HTTP only for private IPv4 ranges;
- loads the same-origin server web application into a JavaScript-enabled WebView;
- disables file:// access and mixed content, and blocks third-party cookies;
- opens selected external health-information sources in the system browser;
- provides a native image picker for JPG/PNG prescription uploads;
- displays a connection error if the server cannot be reached.

The loaded frontend explicitly supports three roles: customer, administrator, and delivery agent. The README also documents all three login roles and describes management and courier actions. Therefore it is incorrect to classify the APK as customer-only.

### 2.2 Native-to-server relationship

The Java Activity does **not** contain direct `/api/...` request calls. It loads the root web page and the frontend's JavaScript performs the API requests using same-origin `fetch('/api/...')`. The WebView shares the browser cookie session for that origin.

Consequences:

- The API contract is primarily the web frontend's contract.
- Android is coupled to the server's frontend assets and API behavior.
- Changing endpoint names, payloads, authentication cookies, or response shapes can break Android even if the native Java source itself is unchanged.
- The native image picker is coupled to the frontend's file input and the server's prescription upload format.

### 2.3 Current API contract observed in the frontend

These endpoints were identified in `server/public/app.js` and `server/public/support-ui.js`, with server handling in `server/server.mjs` and `server/support.mjs`.

| Method | Endpoint | Current purpose | v1 disposition |
|---|---|---|---|
| GET | `/api/me` | Return current session user or null | Redesign under versioned auth contract |
| POST | `/api/login` | Email/password login; sets session cookie | Rebuild auth; remove demo assumptions from production |
| POST | `/api/register` | Customer registration | Retain customer registration concept; redesign |
| POST | `/api/demo` | Select seeded demo role/account | Development-only; never expose in production |
| POST | `/api/logout` | Clear session | Retain behavior; version contract |
| GET | `/api/products` | Public active product catalog | Retain concept; new catalog response |
| GET | `/api/orders` | Customer/agent/admin order listing, role-filtered | Replace with explicit customer orders, fulfillment, and operational queries |
| POST | `/api/orders` | Customer catalog/request order creation | Redesign; order submission must not be treated as a sale or directly decrement on-hand stock |
| GET | `/api/orders/:id/image` | Retrieve prescription image for authorized customer/admin | Retain secure prescription access with new authorization/storage policy |
| PATCH | `/api/orders/:id` | Admin/agent order state changes, assignment, price | Split into explicit review, reservation, fulfillment, dispatch, and delivery actions |
| GET | `/api/admin` | Admin products, agents, customers | Replace with permission-scoped resource endpoints |
| POST | `/api/agents` | Admin creates delivery agent | Retain staff onboarding concept; redesign around users, roles, and branch membership |
| POST | `/api/products` | Admin creates product | Replace with catalog/product service; stock is not a product field |
| PATCH | `/api/products/:id` | Admin edits product and directly sets stock | Split catalog edits from inventory adjustment; no direct balance writes |
| GET | `/api/support` | Support workspace/tickets | Retain basic support module |
| POST | `/api/support/chat` | AI-assisted support chat | Deferred; not part of v1 |
| GET | `/api/support/ai` | AI readiness/status | Deferred; not part of v1 |
| POST | `/api/support/tickets` | Create customer support ticket | Retain |
| POST | `/api/support/tickets/:id/draft` | Generate AI draft reply | Deferred; manual reply remains sufficient for v1 |
| POST | `/api/support/tickets/:id/reply` | Staff reply to ticket | Retain |
| PATCH | `/api/support/settings` | Support absence/deputy settings | Optional; defer unless operationally required for v1 |

The current API also serves static assets from the same origin. The exact response payloads and role checks should be captured as contract tests before any temporary compatibility adapter is written.

### 2.4 Recommended Android/API strategy

- Keep the native Android shell and its server-connection concept as a reusable client, rather than preserving the old business API unchanged.
- The redesigned web frontend and Android WebView should consume one documented, versioned API (recommended prefix: `/api/v1`).
- Release frontend and API changes together. For the current demo APK, backward compatibility is not a business-data migration requirement.
- If the old APK must remain usable during development, provide a short-lived compatibility adapter only for safe read-only/customer-support behavior. Do **not** emulate old order creation by subtracting stock or map old admin stock edits to direct balance updates.
- After the new Android APK and web UI are verified against the new API, retire the legacy endpoints.
- Revisit Android transport security before production: require HTTPS for non-demo deployment, define trusted server enrollment, and avoid relying on unrestricted cleartext LAN operation for real customer/prescription data.

## 3. Price unit and database disposition

### 3.1 Confirmed legacy unit

Evidence in the current source:

- `server/schema.sql`: `products.price`, `orders.total`, and `order_items.unit_price` are INTEGER columns with non-negative checks.
- `server/public/app.js`: `money(value)` formats `value / 100` and appends `ر.ي`.
- Product edit form displays `p.price / 100` and accepts `step=".01"`.
- Product save sends `Math.round(Number(price) * 100)`.
- Special-order total input uses the same `step=".01"` and is multiplied by 100 before submission.
- `server/public/catalog.js` seeds values such as 1200, 1800, 2400, 700, and 850.

Therefore:
- stored integer 1200 = 12.00 YER;
- stored integer 850 = 8.50 YER;
- one stored unit = 0.01 YER;
- the current UI supports up to two decimal places in YER.

This resolves the meaning of the old `/100` conversion. It does **not** make the legacy monetary design sufficient for Phase 0's multi-currency, historical FX, cost precision, and accounting requirements.

### 3.2 Is there data to migrate?

Repository evidence:

- `server/.gitignore` contains `data/`.
- The Git-tracked `server/` directory contains `schema.sql`, source, and public assets, but no `server/data/pharmacy.sqlite` file.
- `server/server.mjs` creates the data directory and opens `pharmacy.sqlite` on startup; it seeds sample catalog rows and demo accounts when tables are empty.
- `server/README.md` says the database is initialized automatically when the data directory is empty, but its contents table also lists a sample database file. The latter statement is stale/inconsistent with the tracked tree.
- `README-AR.md` also describes a bundled demo database; that claim should be corrected in later documentation cleanup.

A locally generated ignored database could exist on an individual developer machine and cannot be inferred from the GitHub repository. The project owner has confirmed that no real business data exists and the application has not been deployed.

### 3.3 Decision for v1

**Use a new clean database and new schema. No legacy production-data migration is planned.**

- Start from a newly versioned schema and explicit migration framework.
- Do not carry over seeded demo accounts, sample orders, or sample stock balances as business opening balances.
- Recreate any desired demo catalog as clearly marked fixtures/test data, separate from production initialization.
- Preserve the old integer-hundredths convention only as documented legacy knowledge. The new monetary model must follow Phase 0's explicit currency and precision rules.
- Add a one-time development reset procedure for ignored local databases, with a clear warning that it deletes demo data. Do not add an automatic destructive reset to normal startup.
- Before deleting any local development database, confirm it contains only disposable demo data; the GitHub source inspection cannot inspect ignored local files.

## 4. AI health assistant scope isolation

The following components exist today:

- `server/support-ai.mjs`
- `server/health-knowledge.mjs`
- `server/start-with-ai.mjs`
- `START-AI.cmd`, `START-PHONE-AI.cmd`
- AI chat/draft/status routes in support and frontend modules
- documentation files describing AI support/health chat

**v1 decision:** defer the AI health assistant and local model runtime. They are not prerequisites for POS, inventory, purchasing, fulfillment, or accounting.

For v1:
- retain basic support tickets and manual staff replies;
- keep AI modules out of the critical server startup path;
- hide AI controls and do not load/download a local model;
- retain source/documentation in a separate deferred feature area if useful, but do not let it expand the v1 test matrix;
- revisit only after the operational core is stable, with a separate safety, clinical governance, privacy, and local regulatory review.

## 5. Final separation map

### 5.1 Keep — reuse the useful product experience

| Existing capability | Decision | Notes |
|---|---|---|
| Arabic responsive storefront and visual identity | Keep and refine | Preserve useful UX, accessibility, and localization |
| Product browsing/search and category presentation | Keep the experience | Connect to redesigned shared catalog; remove stock-as-product-field assumptions |
| Customer account concept | Keep | Rebuild authentication, authorization, sessions, and branch-aware staff access |
| Delivery contact/address capture | Keep | Normalize address/contact data and validate workflow |
| Prescription image intake | Keep | Retain upload capability with secure access, retention, and audit controls |
| Customer order history/status tracking | Keep the experience | Map to explicit order/fulfillment statuses, not financial sale status |
| Courier assignment and delivery status UX | Keep and redesign | Link to dispatch/fulfillment records and branch scope |
| Basic support tickets/manual replies | Keep | AI-generated replies deferred |
| Android connection screen and WebView shell | Keep as a starting point | Update origin handling, secure transport, error/retry states, and API version |

### 5.2 Redesign — retain the business concept, replace its model

| Existing area | Redesign required |
|---|---|
| Product administration | Separate shared product catalog, product classification, sellable units, barcodes, and branch-specific enablement/prices |
| Product price display/editing | Currency-aware pricing and explicit precision; no implicit /100 assumptions |
| Order lifecycle | Distinguish online order, review, reservation, fulfillment, delivery, sale, invoice, and payment |
| Customer/employee roles | Explicit permissions, branch membership, staff roles, and audited privileged actions |
| Prescription review | Controlled review/approval workflow, restricted access, and retention policy |
| Delivery management | Branch-aware dispatch, assignment, delivery confirmation, and exception handling |
| Admin dashboard | Replace counts of generic orders with operational KPIs derived from authoritative records |
| Support workflow | Keep manual ticket workflow, scope it by branch/permissions, defer AI |
| Android/web API | Versioned contracts and shared role-aware client behavior |

### 5.3 Build from scratch — authoritative operational core

1. **Platform foundation:** configuration, environment separation, migrations, structured logging, API versioning, error contracts.
2. **Identity and access:** users, roles/permissions, branch membership, sessions, audit events.
3. **Multi-branch structure:** branches, default active branch, branch-scoped operational entities, shared catalog rules.
4. **Catalog and units:** products, categories, barcodes, base/sell units, exact integer/rational conversion rules.
5. **Purchasing:** suppliers, purchase orders/invoices, receiving, landed-cost allocation, supplier returns.
6. **Batch inventory:** batches, expiry, stock locations, FEFO, quarantine, inventory count/adjustment workflows.
7. **Stock ledger:** immutable stock movements, source references, no direct balance edits, balance reconciliation.
8. **Reservation and online orders:** available-to-promise, reservation TTL, atomic reserve/release/convert; orders never post revenue.
9. **POS and sales:** sale documents, invoice lines, batch allocation, one-time issue, void/return links, idempotency.
10. **Payments and cash operations:** payment methods, cashboxes, shifts, receipts, customer credit and settlement.
11. **Currencies and accounting:** transaction currency, historical FX snapshots, FX settlement differences, chart of accounts, balanced journal entries.
12. **Returns:** linked original sale/purchase, quantity limits, quarantine and approved disposition.
13. **Backup/restore:** consistent SQLite backups, three layers, monitoring, real restore drills and integrity checks.
14. **Automated tests:** domain unit tests, API integration, concurrency/idempotency, branch isolation, unit conversion, LAN/offline-external-internet, and restore tests.

## 6. Recommended Phase 2 implementation sequence

The order below minimizes rework by establishing invariants before building screens.

| Order | Work package | Required output / exit gate |
|---:|---|---|
| 1 | Phase 2 technical blueprint | Module boundaries, API conventions, DB migration strategy, transaction/idempotency policy, logging and error conventions |
| 2 | Clean platform foundation | New schema/migrations, config profiles, health checks, API versioning, test harness |
| 3 | Identity, permissions, branches, audit | Default branch works; staff authorization is branch-aware; privileged changes produce audit records |
| 4 | Catalog and unit model | Shared product catalog, sell units, exact conversions; unit-conversion acceptance tests pass |
| 5 | Purchasing and receiving | Supplier documents and batch receipt create ledger-backed stock; weighted average cost is calculated deterministically |
| 6 | Inventory ledger and controls | No direct balance mutation; FEFO, expiry, quarantine, count/adjustment, reconciliation tests pass |
| 7 | POS sales and payment foundation | Sale and issue are atomic/idempotent; payment records are separate; no negative stock |
| 8 | Reservations and online orders | Reservation is not a sale; TTL/release/conversion are atomic; no double deduction or revenue |
| 9 | Returns, credit, currencies, accounting | Linked returns, credit controls, FX snapshots/settlements, balanced journal entries |
| 10 | Web workflows and dashboard | Customer storefront/orders, admin operations, purchasing, POS, inventory, finance, and delivery UIs use the new services |
| 11 | Android integration | Updated APK uses the versioned API and supports customer/admin/courier roles; connection and upload flows verified |
| 12 | Backup, restore, security and acceptance | Actual restore drills, permission/security tests, concurrency and LAN acceptance suite pass |

### Phase 2 non-negotiable acceptance gates

- 10 cartons × 10 strips × 10 tablets = 1000 smallest units; sell 2 strips + 1 tablet = 21; remaining = 979, while invoice preserves entered units.
- A reservation changes available-to-promise, not physical on-hand quantity and not revenue.
- Converting a reservation to sale/issue is atomic and idempotent; retry cannot create a second sale or second stock deduction.
- A sale cannot allocate expired, blocked, quarantined, or unavailable batches; FEFO is applied where tracking is required.
- No stock balance can be edited directly through ordinary APIs.
- Branch-scoped records cannot be read or modified across branches without explicit permission.
- External internet loss does not stop local LAN sales while the local server/network remain healthy; stale external orders are reconciled without negative stock.
- Every posted payment/journal is traceable and balanced.
- Backup restoration is tested on a clean environment, not merely backup file creation.

## 7. Explicitly out of Phase 2 critical path

- AI health assistant and local model downloads/runtime.
- Advanced analytics and forecasting.
- Advanced accounting UI beyond the approved double-entry foundation.
- Public multi-branch switching UI; the database and service boundaries are branch-aware from day one, while v1 operates one default branch.
- External payment gateway integration unless later required; payment methods remain configurable and manual/local methods are supported first.

## 8. Verification boundaries and remaining operational checks

This document is based on static GitHub source inspection. The app, SQLite database, Android APK, and LAN setup were not run in this audit. No claim is made that build, runtime, security, or restore tests passed.

The following checks belong in implementation/acceptance rather than expanding the legacy-code audit:
- build and install the APK on a representative Android device;
- test server disconnect/reconnect and image upload on a real LAN;
- inspect any developer-local ignored `server/data/` database before a deliberate reset;
- execute the new automated test suite and real backup/restore drills.

## 9. Git and scope safety

- This report is saved on `audit/phase-1`.
- No application code, database schema, or APK was changed.
- `main` and `planning/phase-0` were not modified by this final audit update.
- The next implementation work should begin on a dedicated Phase 2 implementation branch after this audit and Phase 2 plan are approved.

**Phase 1 conclusion:** the legacy app is a useful storefront/order/delivery prototype and a source of reusable UX, but it is not a foundation to extend for the authoritative inventory, sales, and accounting engine. A clean v1 database and a coordinated versioned API/client redesign are the lowest-risk path.
