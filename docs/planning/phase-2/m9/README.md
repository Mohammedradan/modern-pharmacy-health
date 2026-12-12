# M9 — Web and Android Integration

**Branch:** `implementation/phase-2-m9-client-integration`  
**Baseline:** M0–M8 merged; isolated v1 platform API and the new branch-scoped operational, sales and finance services.  
**Status:** M9.1–M9.13 merged, including customer storefront, controlled account activation, staff order operations, courier delivery and dispatch, inventory monitor, Android network hardening and automated APK builds. M9.14 catalog browser, M9.15 goods receiving, M9.16 supplier invoices, M9.17 supplier payments and M9.18 supplier returns/credit notes are also merged. M9.19 controlled inventory transfers and adjustments is merged. M9.20 product detail, effective barcode and branch-aware price visibility is merged. M9.21 controlled catalog product creation/editing, barcode assignment and branch pricing is merged. M9.22 category and unit-of-measure administration is merged. M9.23 effective-dated product-unit conversion management is merged. M9.24 prescription image validation and private delivery hardening is merged. M9.25 branch-scoped support workflows is merged. M9.26 customer and staff support interfaces is merged. M9.27 private prescription uploads and pharmacist review, M9.28 prescription-required product enforcement, M9.29 Android HTTPS/LAN origin-policy tests, M9.30 platform-only web/API runtime cutover, and M9.31 safe shared-catalog product lifecycle are merged. M9.32 archived-product stock restoration guard is also merged. Remaining work is physical-device Android/LAN acceptance and the controlled production cutover.  
**Scope:** connect the existing customer, administration and courier experiences to the new platform API without reintroducing legacy direct-database business logic.

## Objective

Reuse the established Arabic web and Android user experiences while replacing their legacy data and command paths with the M0–M8 platform services. The web and Android clients are presentation/API consumers only. All authorization, validation, pricing, stock allocation, order transitions, invoice/payment posting and accounting effects remain server-owned.

## Existing surfaces discovered

- `server/public/`: existing responsive web experience (customer, administration and courier).
- `server/server.mjs` and legacy server routes: current legacy web runtime; must not be treated as the new platform source of truth.
- `server/platform-server.mjs` and `server/src/platform/`: isolated v1 platform API.
- `android/src/com/modernpharmacy/app/MainActivity.java`: Android connection/WebView and native integration entry point.
- `android/build.ps1`: reproducible APK build path.

Before changing UI behavior, create a route/screen inventory and map each action to an existing v1 endpoint. Missing endpoints must be implemented as server-owned platform handlers, not simulated in the client.

## Included

1. A typed/documented API contract for authentication, catalog, inventory, customers, orders, fulfillment/courier, sales, invoices, payments and finance reads.
2. A single web API client that handles base URL, JSON, session credentials, CSRF, request IDs, no-store responses, normalized errors and safe retry rules.
3. Authentication and branch context derived from server sessions; clients cannot choose or spoof actor identity, permissions or branch scope.
4. Customer flow: catalog/search, product detail, cart, server quote, order submission, order status and order history.
5. Administration flow: catalog visibility, inventory read/operations permitted to the role, order review/acceptance, reservation/fulfillment visibility, sale conversion, invoice and payment views/actions permitted to the role.
6. Courier flow: only assigned deliveries, with server-validated state transitions and no direct inventory or payment posting.
7. Android integration: connection configuration, API origin handling, session lifecycle, offline/network errors, secure WebView settings, file/photo picker compatibility and LAN connection regression.
8. Accessibility and Arabic RTL behavior across desktop, mobile web and Android.
9. API contract, browser, Android build and LAN end-to-end tests using synthetic fixtures.
10. A controlled migration path from legacy screens to platform-backed screens with no silent dual-write or fallback to legacy stock/order tables.

## Non-negotiable invariants

- The platform API is the only write path for new operational records.
- The browser and Android app never write SQLite or derive authoritative balances.
- Never trust client-supplied price, discount, tax, cost, stock, branch, role, actor ID, courier assignment or status.
- Server session and CSRF protections remain mandatory for state-changing browser requests.
- Resource-level authorization is enforced by the server for every request; hiding a button is not authorization.
- Customer users see only their own orders/invoices; couriers see only assigned deliveries; branch staff are constrained to their authorized branch and permissions.
- Order submission is non-posting; acceptance/reservation, sale posting, inventory issue, dispatch, delivery, invoice and payment remain separate server transitions.
- FEFO batch selection and WAC accounting remain server-owned and independent.
- Idempotency keys are used for commands that may be retried after network loss; do not blindly retry non-idempotent writes.
- No credentials, session tokens, prescription images or private customer data in logs, URLs, analytics or client error messages.
- LAN HTTP is for local synthetic development only. Production remote access requires HTTPS and secure deployment configuration.
- Do not remove legacy UI paths until equivalent platform-backed behavior and regression tests exist.

## Implementation sequence

### M9.1 — Contract and screen inventory
- Enumerate all current web screens, routes, forms, API calls and Android entry points.
- Map each user action to a v1 endpoint, permission and expected response.
- Identify missing endpoints and incompatible legacy assumptions.
- Publish the contract matrix and explicitly mark unsupported actions; do not invent behavior.

### M9.2 — Shared web API layer
- Add a single fetch/client module with normalized response/error handling.
- Integrate session bootstrap, CSRF, branch context, request correlation and no-store behavior.
- Add tests for unauthorized, forbidden, expired session, validation, conflict, network timeout and idempotent replay.

### M9.3 — Customer experience
- Connect catalog/search and product availability reads.
- Build cart display from catalog identifiers and quantities; request server-side quotes.
- Submit non-posting orders through the platform API and render server state/history.
- Preserve prescription upload safeguards; if platform upload support is absent, keep that flow explicitly unavailable rather than sending it to legacy storage.

### M9.4 — Administration experience
- Connect customers, orders, inventory, catalog and fulfillment screens to platform APIs.
- Enforce server-owned review, acceptance, reservation and sale conversion.
- Connect invoices, payment methods, cash shifts and payment posting only through finance endpoints.
- Remove legacy direct stock/order writes from each migrated screen.

### M9.5 — Courier experience
- Load assigned deliveries only.
- Submit allowed delivery transitions through courier/fulfillment endpoints.
- Verify that changing IDs, branch values or order states client-side cannot broaden access.

### M9.6 — Android and LAN integration
- Review WebView JavaScript, file access, mixed-content and cleartext traffic settings.
- Keep the API origin configurable for local LAN development; validate scheme and reject malformed origins.
- Verify reconnect behavior, session expiry, offline states, upload picker and app resume.
- Build APK in CI or documented SDK environment and record artifact hash/version.

### M9.7 — Cutover and regression
- Run web/API/Android tests against a fresh migrated database.
- Run multi-user and multi-branch isolation tests.
- Run LAN tests on a trusted local network with synthetic data.
- Confirm legacy database routes are not called by migrated screens.
- Document remaining legacy-only features and block production cutover until explicitly resolved.

## Acceptance gates

- Every migrated screen/action has a documented API mapping and permission.
- No migrated client path writes legacy operational tables.
- Server ignores or rejects forged actor, branch, price, cost, stock, status and courier fields.
- Customer, staff and courier isolation tests pass.
- Browser CSRF/session tests pass for every mutation.
- Duplicate/retried order and payment commands are idempotent.
- Order/reservation/sale/issue/fulfillment/payment lifecycle remains separate and consistent.
- UI handles validation errors, conflicts, expired sessions and offline/reconnect states without corrupting local state.
- Arabic RTL, keyboard navigation and small-screen layouts remain usable.
- Android build succeeds; connection origin, WebView security and file picker tests pass.
- Fresh database migration, full platform suite, browser integration and LAN regression pass before PR merge.

## Explicitly deferred

- Production deployment, public internet exposure, payment gateway integration and live prescription storage until security/deployment requirements are approved.
- Advanced accounting reports and supplier settlement screens.
- Any feature requiring a new business rule not already approved in the Phase 2 blueprint or M0–M8 contracts.

## Current next action

M9.29–M9.32 completed Android origin-policy regression, platform-only runtime cutover, safe shared-catalog product lifecycle and the guard against restoring stock to archived products. Automated catalog lifecycle and Android build gates are green. The only remaining release blockers are physical-device Android/LAN acceptance, production deployment controls, verified backup restoration and the explicitly authorized controlled cutover. See RELEASE-ACCEPTANCE.md for the required evidence and rollback boundary. Customer account ownership and customer-scoped order history are enforced by the platform; do not remove legacy data or enable dual-write during cutover.

## 25. Controlled inventory transfers and adjustments (M9.19)

The existing `/inventory.html` workspace now includes separate transfer and adjustment commands in addition to its read-only balance and batch views.

- Transfers use `POST /api/v1/inventory/transfers` and select a specific batch, source location, destination location, positive base-unit quantity and mandatory reason. The server checks branch ownership, active locations, available unreserved quantity, batch status and expiry, and prohibits moving quarantined stock into saleable storage outside the inspection-release workflow.
- Adjustments use `POST /api/v1/inventory/adjustments` and record either a physical gain or loss for a specific batch and location with a mandatory reason. The server checks the batch/location relationship and stock constraints, writes a posted immutable movement and audit event, and updates WAC for saleable stock.
- Both commands require the authenticated session's `inventory.adjust` permission, CSRF protection and a unique idempotency key. The browser does not calculate authoritative stock, costs or accounting values.
- The UI retains the command idempotency key when a request fails so the same submission can be safely retried; a successful command clears the form key and reloads server balances.
- Regression tests cover API authorization, CSRF, idempotent replay/conflict, source/destination balances and adjustment posting.

This increment does not add cross-branch transfers, approvals/two-person control, or automatic stock adjustment from catalog editing. Those remain separate workflows requiring explicit business rules.


## 26. Product detail, barcodes and effective prices (M9.20)

The staff catalog browser adds a product-detail panel backed by authenticated `GET /api/v1/catalog/products/:id`.

The endpoint returns the selected product, its unit versions, only currently effective barcode mappings, and active prices for the authenticated branch. For each product unit and active currency, a current branch price takes precedence over the current global price. Amounts are returned as integer minor units with the currency's minor-unit scale; the browser formats these values without floating-point arithmetic.

The UI exposes a detail action on each catalog card and displays the scientific name, base unit, tracking policy, active state, current barcodes and effective prices. The endpoint is read-only, requires `catalog.product.read`, derives branch context from the session, and uses no-store responses. It does not expose cost, inventory balances or mutation controls.

Regression coverage verifies authentication, missing products, currently effective barcode mappings, branch-price precedence over global price, and the browser's integer-safe rendering.


## 27. Controlled catalog management (M9.21)

The staff catalog browser now provides explicit catalog-master commands alongside read-only product search and detail:

- Create a product with SKU, name, optional generic name/category, base unit, tracking policy and split policy. Product creation does not create or modify stock.
- Update product metadata through the existing audited `PATCH /api/v1/catalog/products/:id` route. SKU and base-unit identity remain immutable in this workflow.
- Add a barcode mapping to a current product-unit version through `POST /api/v1/catalog/products/:id/barcodes`.
- Set a branch-specific price through `POST /api/v1/branches/:branchId/catalog/products/:productId/prices`. The active branch ID and currencies are supplied by the authenticated product-detail read; the browser never chooses an arbitrary branch.
- All writes use the existing catalog permissions, CSRF validation, idempotency keys and server-side domain validation. The UI retains a key for safe retry and refreshes the server read model after success.

Global price changes, product deletion, direct stock editing and cross-branch catalog administration are not exposed. Stock remains managed only through inventory workflows.


## 28. Category and unit-of-measure administration (M9.22)

The staff catalog browser now exposes the existing audited category and unit APIs:

- Create categories with a unique code, name, optional parent and tracking policy.
- Edit category name and tracking policy. Domain validation prevents strengthening a category beyond active product or child-category requirements.
- Create units with unique code, name, optional symbol and integer/decimal precision policy.
- Edit unit name and symbol without changing its stable code or precision policy.
- Deactivate categories and units only through the existing guarded status routes. The server refuses deactivation while active products/children or base-unit/conversion references remain.
- Refresh the active category/unit read models after every successful change; inactive definitions disappear from new product selectors.

All mutations retain server-side permission checks, audit events, CSRF protection and idempotency keys. No existing product-unit conversion history is rewritten, and no inventory balance or movement is affected. The catalog form's tracking options use the canonical domain enum (`batch_required_only`) to avoid invalid submissions.

Regression coverage includes browser controls and authenticated HTTP creation, update, and safe deactivation flows. Physical-device Android/LAN regression and final cutover remain outstanding.


## 29. Effective-dated product-unit conversions (M9.23)

The staff catalog product-detail panel now shows the complete product-unit conversion history, including unit, exact numerator/denominator ratio to the base unit, version number, purchase/sale eligibility and validity interval.

Authorized catalog managers can add a new conversion version using the existing `POST /api/v1/catalog/products/:id/units` command. The browser submits exact integer numerator and denominator values, purchase/sale eligibility and a normalized UTC effective timestamp. The service closes the prior open version and appends the replacement; prior conversion records remain immutable. The base unit remains exactly 1:1 and cannot be converted to a different ratio.

The detail API now includes purchase and sale flags for every conversion version. The UI offers only active alternative units and rejects a submission that enables neither purchasing nor selling. It does not rewrite historical stock movements, receipts, sale lines, WAC events or inventory quantities; historical transactions retain their recorded product-unit version.

Regression coverage verifies two successive conversion versions, preservation of the old version, the purchase/sale flags, and rejection of a non-1:1 base-unit conversion.


## 30. Prescription image validation and private delivery (M9.24)

The legacy customer prescription-request workflow remains JPG/PNG-only with a 5 MiB limit. Validation now runs on the server before the image is stored:

- Require a canonical base64 data URI with an explicit JPEG or PNG MIME type.
- Enforce the encoded and decoded size limits before persistence.
- For PNG, validate the signature, first/unique IHDR, chunk bounds and CRCs, presence of image data, a zero-length IEND and absence of trailing payload.
- For JPEG, require JPEG SOI, a frame marker prefix and EOI; reject truncated or MIME-mismatched payloads.
- Reject malformed, non-canonical base64 and unsupported formats rather than relying on the browser's filename or MIME declaration.

Prescription image reads remain restricted to the owning customer or an administrator. Responses are private and non-cacheable and now include `X-Content-Type-Options: nosniff` plus a sandboxed content security policy. No public image URL is introduced.

Regression tests cover valid PNG/JPEG samples, malformed data URIs, MIME mismatch, truncated/corrupt PNG chunks, trailing data and the 5 MiB boundary. Clinical interpretation and dispensing approval remain human pharmacy-team responsibilities; this change only validates image containers and protects access.


## 31. Branch-scoped support workflows (M9.25)

The new platform support workflow is implemented separately from the legacy support endpoints:

- Customer self-service routes create and list only tickets belonging to the authenticated, verified customer-account link. Customers can append messages only to their own open tickets.
- Ticket creation can optionally reference an order; the server verifies that the order belongs to the same customer and derives its branch rather than trusting a client-supplied branch.
- Staff queues and ticket access are branch-scoped and require explicit support permissions. Support-agent access is limited to the support workflow.
- Clinical tickets are excluded from ordinary support-agent lists and detail routes. Pharmacists use a separate clinical queue protected by `prescriptions.read`; replying or changing clinical ticket status requires `prescriptions.review`.
- Customer-visible messages are append-only. Ticket creation, messages and status changes are recorded in the append-only platform audit log.
- Ticket creation supports an idempotency key. The migration adds branch-scoped ticket records, append-only message records and the support command-key table.
- The workflow does not interpret prescriptions, recommend medication, approve dispensing or expose prescription files to ordinary support staff.

API surface:
- `GET/POST /api/v1/customer/support/tickets`
- `POST /api/v1/customer/support/tickets/:id/messages`
- `GET /api/v1/support/tickets`, `GET /api/v1/support/tickets/:id`
- `POST /api/v1/support/tickets/:id/messages`, `PATCH /api/v1/support/tickets/:id`
- `GET /api/v1/support/clinical-tickets`, `GET /api/v1/support/clinical-tickets/:id`
- `POST /api/v1/support/clinical-tickets/:id/messages`, `PATCH /api/v1/support/clinical-tickets/:id`

Regression coverage exercises customer ownership isolation, idempotent ticket creation, branch-scoped staff access, clinical queue segregation, pharmacist permissions, append-only messages, CSRF enforcement and audit events.


## 32. Customer and staff support interfaces (M9.26)

The platform support API has two workspaces behind the shared `/login.html` sign-in:

- `/customer-support.html` provides ticket creation, optional linking to one of the customer's own orders, ticket history and customer-visible threaded replies.
- `/staff-support.html` provides a branch-scoped support queue, ticket detail, customer replies and status changes.
- The staff UI selects the ordinary queue for `support.manage` and the clinical queue for `prescriptions.read` without general support access; the server remains the authority and never trusts a UI role flag.
- Clinical ticket detail, replies and status changes use the pharmacist-specific API paths and remain governed by `prescriptions.read` / `prescriptions.review`.
- The customer storefront and staff operations workspace link to their respective support pages.
- All text from tickets and messages is rendered as text, not interpreted as HTML. The pages use the shared same-origin platform API client and do not persist session or ticket content in browser storage.

Browser contract tests verify the pages, API routes, queue separation, navigation links and absence of legacy support API calls.


## 33. Private prescription intake and pharmacist review (M9.27)

Prescription images are now handled by the platform API rather than relying only on the legacy order-image endpoint:

- Customers upload raw JPEG/PNG bytes to `POST /api/v1/customer/prescriptions`; the HTTP layer permits a 5 MiB request body only on this exact route. The client supplies an optional owned order through the `orderId` query parameter.
- The server validates the actual image container before writing it. Images are stored outside the public web root under `PHARMACY_PRIVATE_FILES_DIR` (default `server/data/private`), with private directory/file modes and random storage keys. Original filenames are never used.
- The database stores immutable attachment metadata and customer/branch ownership, not public file paths. Upload commands are idempotent; customer image reads require the active verified account link.
- Staff image reads require branch-scoped `prescriptions.read`. Review actions require `prescriptions.review` and an active pharmacist role; a broad manager/owner permission alone is insufficient.
- Review transitions are explicit: `pending_review → in_review → approved|rejected`. Rejection requires a reason. Every transition creates an append-only prescription event and audit event.
- Image downloads use private, non-cacheable attachment responses with `nosniff` and a restrictive CSP. The UI previews images through short-lived Blob URLs and revokes them when closed.
- Customer and pharmacist interfaces are linked from the storefront and operations workspaces. Approval is a review record only; it does not create a sale, dispense medicine or provide automated clinical advice.

Regression coverage includes raw upload limits, file validation, private storage and permissions, customer isolation, idempotency, pharmacist-only review transitions, audit history and browser contracts.

## 34. Prescription-required product enforcement (M9.28)

The catalog now records whether each product requires a prescription. This policy is managed through the existing audited product create/update APIs and catalog interface, exposed in product detail/list and storefront product data, and disclosed to customers before they add the product to a cart.

Order creation snapshots the prescription requirement into each immutable order line. Later catalog edits do not rewrite historical order requirements. Order acceptance is blocked when any line requires a prescription unless an approved prescription exists for the same order, customer and branch. The approval must come from the pharmacist-only M9.27 review workflow; an unrelated customer's or order's approval cannot satisfy the check.

The acceptance guard runs before stock reservation, so a blocked order does not reserve inventory. Existing products default to not requiring a prescription, preserving current catalog behavior. The system does not infer prescription requirements from medicine names or provide clinical advice.

Regression tests cover catalog create/read/update validation and audit, order-line snapshots after catalog changes, blocking acceptance without approval, and acceptance after a correctly linked pharmacist approval. Migration 0022 is included in fresh database and backup readiness expectations.


Pharmacist review detail now includes the linked order number, status, and immutable line snapshots (product names/SKUs and quantities). This gives the reviewer the context needed to compare the submitted image with the requested order before approval; unlinked prescriptions are clearly identified and cannot satisfy an order's approval gate. Pharmacist image responses are explicitly private and non-cacheable.


## 35. Android/LAN regression hardening (M9.29)

The Android connection-origin policy is extracted into a pure-Java helper so it can be tested on the host runner without an Android emulator. Every APK build now executes assertions for HTTPS origins, private RFC1918 IPv4 LAN addresses, normalization, and rejection of public HTTP, loopback, link-local, invalid ranges, credentials, non-root paths, query/fragment data and invalid ports before compiling the application.

The Android README now contains a physical-device acceptance checklist covering secure and LAN APK behavior, WebView origin boundaries, the JPEG/PNG document picker, network loss/recovery, and the cleartext-disabled release manifest. Automated CI can build both APK variants and run the deterministic origin-policy suite; it cannot prove behavior on the pharmacy's actual handset/Wi-Fi. Device acceptance therefore remains a documented pre-production gate and must be recorded with synthetic data.


## 36. Platform-only runtime and Android entrypoint cutover (M9.30)

The Android LAN launcher previously started the legacy `server.mjs` demo runtime on the API port, which meant the Android app could not reliably reach the new platform API through the legacy proxy. This milestone adds a dedicated platform web server that serves only public client assets and proxies only `/api/v1/*` to the loopback platform API. Legacy `/api/*` endpoints are not exposed by this runtime.

- `start-platform.mjs` applies idempotent migrations, starts `platform-server.mjs` on loopback, verifies its explicit `/api/v1/health` identity, then starts the same-origin web client.
- `start-phone.mjs` now launches this paired runtime, binds the web client to the selected private IPv4 interface, keeps the API port loopback-only, and configures the exact LAN Origin and development-only non-Secure cookies required for HTTP.
- `START-WINDOWS.cmd` and `npm start` now select the platform runtime; the old demo is available only through the explicit `npm run start:legacy` command.
- The protected dashboard at `/` and the shared navigation link to workspaces available to the signed-in staff member. Customers enter the storefront instead. See the [shared sign-in contract](screen-api-contract.md#shared-sign-in-and-workspace-navigation).
- Static serving rejects path traversal, unsupported file types and symlinks escaping the public root. The web runtime applies no-store, nosniff, referrer and restrictive CSP headers, including Blob image support for private prescription previews.
- Runtime tests verify static path isolation, versioned API proxying, rejection of legacy endpoints, health identity and an end-to-end start of the API/web pair against an isolated migrated database.

The LAN launcher is for synthetic-data development only. Owner bootstrap and one-time credential enrollment remain explicit trusted-terminal setup steps. Production requires the standalone platform API behind a trusted HTTPS reverse proxy, secure cookies, a strict Origin allowlist and a persistent throttle secret. Physical-device Wi-Fi, WebView and image-picker acceptance remains a manual pre-production gate.


## 37. Safe shared-catalog product lifecycle (M9.31)

The product master is shared across branches, so archive/reactivation is now an explicit global-owner operation rather than an ordinary branch catalog edit. Branch staff continue to control only their own storefront publication.

Before archive, the service checks every branch for non-zero on-hand/reserved balances, active reservations, non-terminal orders and draft goods-receipt lines. If any dependency remains, the operation is rejected without changing the product or storefronts. A successful archive marks the master product inactive, hides every branch storefront publication, and writes a global product audit event plus branch-level visibility audit events. It never deletes product, stock, purchase, order or accounting history.

Only the global System Owner permission `catalog.product.archive` can archive or reactivate. Reactivation does not automatically republish the item; each branch must explicitly publish it again. The catalog detail UI exposes the control only when the server confirms the global permission. Migration 0023 adds the permission and assigns it only to the owner role.


## 38. Archived-product inventory restoration guard (M9.32)

The M9.31 archive checks prevent products with stock from being archived, but historical inventory movements can later be reversed and manual adjustments can add stock. Without a lifecycle guard, those operations could restore stock to a product after it had been archived.

- Manual inventory adjustment gains now require the product master to be active. Loss adjustments remain available for controlled correction of existing quantities.
- Reversing a posted stock movement is rejected when the reversal would restore quantity to an archived product. The error directs an authorized operator to reactivate the product first.
- Reversal operations that only remove stock remain available, preserving the ability to correct inventory without reopening the product.
- Reactivation does not republish the product; normal branch publication remains a separate explicit action.
- Regression coverage archives a product after reducing its balance to zero, then verifies both a manual gain and reversal of the prior loss are rejected without creating movements or changing the zero balance.

This is a lifecycle integrity guard, not a deletion or history rewrite. Existing stock movements, valuation events, and audit records remain immutable.


## 39. Final release acceptance and controlled cutover (M9.33)

The release acceptance runbook now separates automated CI evidence from manual and deployment-specific gates.

- Physical-device acceptance is required on an actual supported Android device and the intended pharmacy Wi-Fi; CI and emulator checks are not substitutes.
- Production requires the platform API behind trusted HTTPS termination, strict Origins, Secure cookies, a persistent throttle secret, private prescription storage, monitoring and a verified backup/restore process.
- Legacy data must be inventoried. If there is no real business data, initialize a fresh platform database and keep the legacy database read-only. If real data exists, prepare a separately reviewed migration and reconciliation plan.
- Legacy and platform databases must never be simultaneous write authorities. No destructive deletion of legacy data is part of this release.
- A production go-live remains blocked until device acceptance, production controls, restore verification and explicit pharmacy-owner authorization are recorded.

The detailed checklist, pre-go-live smoke test and rollback boundary are in RELEASE-ACCEPTANCE.md. This milestone documents the gate; it does not claim that a physical device test or production deployment has already occurred.
