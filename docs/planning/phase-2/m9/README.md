# M9 — Web and Android Integration

**Branch:** `implementation/phase-2-m9-client-integration`  
**Baseline:** M0–M8 merged; isolated v1 platform API and the new branch-scoped operational, sales and finance services.  
**Status:** M9.6 customer storefront, M9.7 controlled account activation, M9.8 staff order operations, M9.9 courier delivery, M9.10 courier assignment/dispatch, M9.11 read-only inventory monitor, M9.12 Android network hardening and M9.13 automated Android APK build merged; M9.14 read-only catalog browser is in progress. Courier, inventory/catalog administration, support, prescription handling, Android/LAN regression and final cutover remain open.  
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

Continue M9.14 with catalog product detail, barcode and price visibility, then add controlled goods receipt, transfer and adjustment workflows with complete permission, idempotency and ledger validation. Physical-device Android/LAN regression remains outstanding. Customer account ownership and customer-scoped order history are now enforced by the platform; the storefront and controlled enrollment are merged. Do not remove legacy screens until every corresponding platform workflow, Android/LAN regression and cutover gate is verified.