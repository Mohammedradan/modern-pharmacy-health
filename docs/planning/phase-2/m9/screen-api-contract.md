# M9.1 — Existing Screen to Platform API Contract

**Baseline inspected:** `main` at M8 merge commit `d911b4e24ff85d0ad77ed409d245f0f0efbaf7cc`.  
**Client source:** `server/public/app.js`, `catalog.js`, `index.html`, Android `MainActivity.java`.  
**Platform source:** `server/src/platform/services/dispatcher.js` and the versioned HTTP handlers.

## 1. Current client behavior (legacy contract)

The current web client calls the unversioned API through a small helper:

| Current client call | Current purpose | M9 disposition |
|---|---|---|
| `GET /api/me` | Restore legacy user | Replace with platform session bootstrap plus an explicit identity/context response |
| `POST /api/demo` | Enter demo role without normal authentication | Remove from platform-backed client; use enrolled synthetic users and real login |
| `POST /api/login`, `POST /api/register`, `POST /api/logout` | Legacy authentication | Replace with versioned auth endpoints; self-registration is not currently part of platform auth |
| `GET /api/products` | Legacy product list | Replace with `GET /api/v1/catalog/products`; adapt product/category/unit/price fields |
| `GET /api/orders`, `POST /api/orders`, `PATCH /api/orders/:id` | Combined legacy order list, create and arbitrary state update | Replace with explicit order commands and fulfillment transitions; never send generic state patches |
| `GET /api/admin` | Aggregate admin dashboard data | No equivalent aggregate endpoint currently exists; build read models or make separate authorized reads |
| `POST/PATCH /api/products` | Product data and stock edited together | Split catalog product/price management from inventory receipt/adjustment commands |
| `POST /api/agents` | Create courier through legacy admin endpoint | Use identity/branch membership/role workflows; no one-call courier provisioning endpoint currently exists |
| `GET /api/orders/:id/image` | Legacy prescription image | No equivalent platform prescription-upload/read API was found; keep unavailable until secure upload/storage contract exists |

These are behavioral incompatibilities, not URL-only substitutions. The old client expects one combined order status and direct product stock fields, while the platform intentionally separates orders, reservations, sales, inventory issues, fulfillment, invoices and payments.

## 2. Versioned endpoints verified in source

| Capability | Verified endpoint(s) | Notes |
|---|---|---|
| Authentication | `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/session` | Login and controlled enrollment start a session after Origin validation. Other writes, including refresh/logout, require Origin and CSRF validation. |
| Catalog reads | `GET /api/v1/catalog/products`, `GET /api/v1/catalog/categories`, `GET /api/v1/catalog/units`, `GET /api/v1/catalog/barcodes/:code` | Product list is paginated/searchable. Do not assume legacy `name/english/price/stock` shape. |
| Catalog writes | `POST /api/v1/catalog/products`, `PATCH /api/v1/catalog/products/:id`, `POST /api/v1/catalog/products/:id/prices`, `POST /api/v1/branches/:branchId/catalog/products/:productId/prices` plus unit/barcode/category routes | All writes are permission-checked and idempotent where required. Price is not stock. |
| Inventory | `GET /api/v1/inventory/balances`, `GET /api/v1/inventory/batches`, `GET/POST /api/v1/inventory/locations`, `POST /api/v1/inventory/receipts`, `POST /api/v1/inventory/receipts/:id/lines`, `POST /api/v1/inventory/receipts/:id/post`, `POST /api/v1/inventory/reservations`, `POST /api/v1/inventory/reservations/:id/release`, `POST /api/v1/inventory/transfers`, `POST /api/v1/inventory/adjustments`, `POST /api/v1/inventory/quarantine/release`, `POST /api/v1/inventory/reconcile` | Stock changes only through explicit inventory commands; quantities are exact base units. |
| Customer/order | `POST /api/v1/customers`, `GET/POST /api/v1/customers/:id/addresses`, `GET/POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/(review|accept|reject|cancel|revalidate)` | Customer ownership/resource policy must be verified in service and tests; order submission is not a sale. |
| Fulfillment/courier | `POST /api/v1/fulfillments/:id/(prepare|ready|assign-courier|dispatch|collect|deliver|fail)`, `GET /api/v1/courier/assignments` | Courier delivery/failure commands check the active assignment for the authenticated courier. |
| Sales | `POST /api/v1/sales`, `GET /api/v1/sales/:id`, `POST /api/v1/sales/:id/(post|cancel)`, `POST /api/v1/orders/:id/convert-to-sale` | Sale posting is distinct from order acceptance and fulfillment. |
| Finance | `POST /api/v1/sales/:id/invoice`, `GET /api/v1/invoices/:id`, `POST /api/v1/invoices/:id/payments`, `GET /api/v1/payments/:id`, `POST /api/v1/payment-methods`, cashbox/shift routes, customer-account routes, FX rate routes | M8 invoice/payment operations require explicit permissions and idempotency keys. |
| Identity | Branch member and role assignment routes in `identity/http-identity.js` | Must inspect exact route shapes and permissions before wiring admin account management. |

The dispatcher routes only known prefixes to their handlers. Unknown or unimplemented paths return 404; clients must not silently fall back to the legacy API.

## 3. Screen/action mapping

| Existing screen/action | Platform path | Status |
|---|---|---|
| Customer catalog/search | Catalog products/categories | Available; response adapter and public/customer read policy need validation |
| Customer cart and price display | Catalog product + branch price data | Partial; quote/availability endpoint and exact price response need contract decision |
| Customer checkout/order submit | `POST /api/v1/orders` | Available for non-posting order creation; client payload mapping required |
| Customer order history | None | **Blocked:** `GET /api/v1/orders` is branch-wide; it does not filter by authenticated customer. Do not expose it to customer sessions |
| Prescription upload/view | None | Blocked pending secure upload/storage API |
| Admin order list/review/accept/reject | Orders list + explicit order actions | Available; response adaptation required |
| Admin courier assignment | Fulfillment assign-courier | Available; courier identity provisioning/listing gap |
| Courier assigned deliveries | `GET /api/v1/courier/assignments` | Available |
| Courier start/complete delivery | Fulfillment dispatch/deliver | Available with lifecycle mapping; current UI's direct state patch is forbidden |
| Admin product editing | Catalog product/category/price | Partial; replace combined product+stock form |
| Admin inventory editing | Inventory receipt/adjustment/transfer | Available as explicit commands; UI workflows required |
| Admin customer list | No verified list endpoint | Gap; add branch-scoped customer read model if required |
| Admin dashboard aggregate | No verified endpoint | Gap; add permission-scoped read model or compose reads |
| POS/sale/invoice/payment | Sales and finance endpoints | Available in services; not represented by current legacy UI |
| Support UI | None | **Blocked:** legacy support endpoints have no v1 dispatcher/handler equivalents; keep support on legacy only until a dedicated scoped support API is designed and tested |

## 4. Android security observations

The existing Android shell:
- Restricts HTTP origins to private IPv4 addresses and permits HTTPS.
- Rejects userinfo, query, fragment and non-root paths in the configured origin.
- Disables file access and mixed content, disables third-party cookies, and opens only same-origin navigation inside the WebView.
- Provides a constrained image picker for JPEG/PNG.

Before M9 cutover:
- Verify manifest cleartext/network security policy matches the runtime private-LAN HTTP rule.
- Verify session cookie persistence and CSRF handling between WebView and platform API.
- Add WebView lifecycle/session expiry/reconnect tests.
- Ensure upload flows are disabled until a platform upload endpoint is implemented; the native picker alone does not establish safe server storage.

## 5. M9.1 blockers before UI implementation

1. The current `GET /api/v1/catalog/products` requires `catalog.product.read`; customer/public catalog access must be explicitly designed rather than granting staff permissions to customers.
2. The current platform authentication surface has no public `demo` login or self-registration; test users must be provisioned through controlled enrollment.
3. **Confirmed security blocker:** `listOrders()` filters only by `branch_id` and optional status; `GET /api/v1/orders` authorizes `orders.read` and returns the branch list. `GET /api/v1/orders/:id` likewise checks branch membership/resource existence only. Neither endpoint enforces customer ownership. The `customers` table has no `user_id` relation, and customer creation currently requires staff `orders.create`. Do not grant customers `orders.read` or call these endpoints from customer history.
4. The platform has no prescription upload/read API; the legacy image endpoint cannot be reused.
5. Admin dashboard/customer list/courier account provisioning have no verified complete read/provisioning endpoint. Identity routes only add an already-existing user to a branch, manage branch role/status, or change account status; they do not create/enroll the account.
6. Support is a separate migration blocker: `support-ui.js` calls `support`, `support/chat`, `support/tickets`, `support/settings`, ticket draft/reply and `support/ai`. These endpoints are absent from the v1 dispatcher. Customer ticket ownership, staff visibility, order references, AI context and deputy settings need separate authorization contracts; do not proxy these calls into legacy routes during customer cutover.
7. Customer pricing/cart quoting must use server-resolved prices and availability; the current client calculates totals locally. `createOrder()` already snapshots the server-resolved catalog price at submission, but there is no standalone quote endpoint and no pre-submit availability quote; stock reservation/availability is enforced later in the acceptance flow.
8. Product edit form currently mutates stock and price together; split catalog pricing from inventory commands.
9. The old `PATCH /api/orders/:id` allows a generic state payload; platform commands must be action-specific.

## 6. Exit criteria for M9.1

- [x] Enumerate current web API calls and their legacy assumptions.
- [x] Identify existing platform endpoint families and route shapes.
- [x] Inspect Android origin validation, WebView settings and file picker.
- [x] Inspect customer resource-level filtering: confirmed branch-wide exposure risk; customer ownership model is absent. Customer-facing endpoint remains blocked until a dedicated ownership contract and isolation tests exist.
- [x] Implement and test a server-derived customer identity mapping and customer-scoped order reads. Verified after M9.32: customer routes derive the ID exclusively from the authenticated session link (section 9), and `server/test/platform-http-customer.test.js` covers linked-order scoping, detail ownership and link revocation.
- [x] Define a storefront catalog policy that does not grant staff catalog permissions to customer accounts. Verified after M9.32: the customer role receives only `customer.self.read` (`platform-http-customer.test.js`), and storefront publication follows the section 10 policy.
- [x] Inspect exact identity route shapes and support UI dependencies; account provisioning and support API are confirmed gaps.
- [x] Agree/implement missing quote, customer-read, courier-provisioning and prescription decisions before UI cutover. Verified after M9.32: quote endpoint with tests (`platform-http-storefront.test.js`), customer-read routes (section 9), prescription intake and pharmacist review with tests (`platform-http-prescriptions.test.js`, M9.27–M9.28), and the courier-provisioning decision recorded under "Identity and courier provisioning" — a controlled multi-step identity workflow until a dedicated audited endpoint exists.

**Decision:** M9 implementation must begin with API contract gaps and adapters. Do not refactor the existing UI against assumptions that the new API is a drop-in replacement.

## 7. Confirmed customer identity and authorization findings

The schema and handlers were inspected directly:

- `users` and `customers` are separate entities; no verified foreign key or mapping connects a login to a customer.
- `createCustomer()` is a staff workflow guarded by `orders.create`. It can reuse a customer by normalized phone and link that customer to a branch; it is not a customer self-registration flow.
- `POST /api/v1/orders` accepts a `customerId` in the request body and verifies only that the customer is active and linked to the selected branch. This is appropriate for an authorized staff order-entry workflow, but is not a safe customer self-service contract.
- `GET /api/v1/orders` calls `listOrders()` which filters by branch and status only. The detail endpoint checks branch membership only. Customer-facing history must not use either route.
- `GET /api/v1/customers/:id/addresses` also checks branch access, not authenticated customer ownership. It is a staff/branch operation, not a customer self-service endpoint.
- `GET /api/v1/catalog/products`, categories and units require the staff permission `catalog.product.read`; there is no verified storefront/public catalog visibility policy.

### Required design before customer UI integration

1. Add a server-owned, auditable user-to-customer association with uniqueness and lifecycle rules. The association must be created only through a trusted, verified account-linking workflow; never accept `customerId` as proof of identity.
2. Add dedicated customer-self endpoints. The authenticated session resolves the customer ID on the server. Customer order list/detail and addresses must filter through that mapping and return not-found for another customer's resources.
3. Keep staff order-entry routes separate. Staff may create an order for a branch-linked customer under `orders.create`; customer self-service order creation must derive its customer ID from the session and validate the selected active storefront branch server-side.
4. Add a storefront catalog read policy that explicitly controls product visibility, sellable units, branch prices and availability. Do not assign `catalog.product.read` to customers merely to make the current route work.
5. Add a server-side quote operation that calculates current price and availability from authoritative catalog/inventory data. The browser cart is display state only; submitted client totals are never authoritative.
6. Add tests for two customers and two branches: customer A cannot list, read, or access addresses/orders belonging to B; changing IDs or branch values cannot widen access; staff branch permissions continue to work.

The exact association verification process, storefront branch-selection policy and customer account enrollment policy remain business/security design decisions. Keep the customer integration blocked until those rules are specified and covered by tests.

## 8. Additional integration gaps confirmed

### Support

The existing `support-ui.js` depends on legacy reads and commands for support state, chat, tickets, staff settings, ticket drafts/replies and AI readiness. The platform dispatcher currently routes only auth, finance, sales, inventory, orders/customers/fulfillment/courier, catalog and identity; there is no support handler. This is not a URL rewrite. A future support API must separately enforce customer ticket ownership, staff branch/role visibility, order-reference authorization, restricted deputy-setting permissions and safe AI context handling. Do not migrate support UI or preserve silent legacy fallback until these contracts and tests exist.

### Identity and courier provisioning

The identity handler supports branch membership listing/addition, branch member activation, role assignment/revocation and global account activation/deactivation. It does not create user records, issue credential-enrollment tokens or provide a complete courier onboarding workflow. Courier provisioning must therefore remain an explicitly controlled multi-step admin workflow until a dedicated audited orchestration endpoint is specified. Never expose enrollment tokens through the ordinary browser API response or logs.

### Android cleartext policy

`AndroidManifest.xml` currently sets `usesCleartextTraffic="true"` at application scope, while `MainActivity` validates configured origins at runtime. Runtime URL validation is useful but does not narrow the manifest's app-wide cleartext allowance for other networking code. Treat HTTP as synthetic local-LAN development only; before production distribution, tighten the network security policy and require HTTPS for remote use. Do not silently change this setting until the local-LAN connectivity design has a tested compatible policy.

**Decision:** M9 implementation must begin with API contract gaps and adapters. Do not refactor the existing UI against assumptions that the new API is a drop-in replacement.

### Browser-to-platform network boundary

The current web shell is served by the legacy `server/server.mjs`, while the v1 API runs as a separate `server/platform-server.mjs` process (default loopback port `3211`). The platform HTTP server accepts only `/api/v1/*`, does not serve the web assets, and currently has no CORS/preflight handling. A browser module cannot safely assume it can call the platform process directly from the legacy web origin: cross-origin JSON mutations require a deliberate credentialed CORS policy and preflight support, which do not currently exist.

**Integration default:** use a same-origin `/api/v1/*` reverse-proxy route from the web origin to the loopback platform server, preserving the browser `Origin`, session `Cookie`, `X-CSRF-Token`, content type and response `Set-Cookie` headers. The web server proxy is configured by `PHARMACY_PLATFORM_PROXY_URL` (loopback only); the platform server should use `PHARMACY_TRUSTED_PROXY_ADDRESSES=127.0.0.1` when the proxy connects over IPv4 so login throttling can use the original client address. Keep `PHARMACY_ALLOWED_ORIGINS` set to the browser's actual origin. Trust forwarded client IP only when the proxy peer is explicitly configured as trusted and overwrites the forwarding header. Do not enable wildcard CORS or expose the platform listener publicly as a shortcut. Proxy tests cover cookie round-trip, CSRF/Origin preservation, method/path restrictions, client-IP trust and upstream failure handling.


### Shared sign-in and workspace navigation

`/login.html` is the only sign-in form. `/enroll.html` redeems a one-time credential token, not a public registration. Both check `GET /api/v1/auth/session` before displaying a form and again after a successful POST. The default destination is `/` for staff (including the owner and courier) and `/storefront.html` for a linked customer. `returnTo` may override this only for a known local workspace available to the signed-in user.

The session user retains `id`, `display_name`, `phone` and `email` and adds `roles` and `permissions` arrays for the shared menu and visible controls. These are UI hints, **not** an authorization decision or a complete grant inventory. Branch screens use the active default branch; account linking uses a separate authorized branch picker. The server checks identity, membership, permissions and resource ownership independently for each API operation.

`platform-shell.js` checks the session before showing a protected workspace or loading its data. An absent session or HTTP 401 sends the browser to login; a forbidden resource or network failure is not a request to sign in again. Dashboard shortcuts and the responsive sidebar use one page registry in `platform-session.js`. The Android WebView keeps the native toolbar and exposes the menu independently of the browser header.

### Session and CSRF token lifecycle

`GET /api/v1/auth/session` returns only `{ authenticated, user }`; it does not return the raw CSRF token because only its hash is stored server-side. The login and refresh handlers return the CSRF token in JSON. A memory-only browser client would lose it on reload, and a one-token-per-session rotation endpoint would create cross-tab races by invalidating another tab's token.

**Implemented browser contract:** issue a separate `__Host-pharmacy_csrf` cookie alongside the HttpOnly session cookie on enrollment/login/refresh. The CSRF cookie is `Secure` in secure-cookie mode, host-only, `Path=/`, `SameSite=Lax`, and deliberately not `HttpOnly` so same-origin JavaScript can read it and echo it in `X-CSRF-Token`. The opaque session cookie remains `HttpOnly`. Because the cookie is shared across tabs, refresh updates the token for all tabs without keeping a stale per-tab token in memory. Logout clears both cookies. The server continues to verify the echoed token against the session's stored hash and still requires an exact allowlisted `Origin` for mutations. The browser client skips the CSRF cookie prerequisite only for `POST /api/v1/auth/login` and `POST /api/v1/auth/enroll`. For every other write it reads the CSRF cookie at request time, failing before fetch if absent. It must not store the session token in JavaScript-accessible storage.


#### Local LAN development configuration

For the current Android/LAN test mode, keep the platform listener bound to loopback (`PHARMACY_PLATFORM_HOST=127.0.0.1`) and let the web server be the only LAN-facing process. Configure `PHARMACY_PLATFORM_PROXY_URL=http://127.0.0.1:3211`, `PHARMACY_TRUSTED_PROXY_ADDRESSES=127.0.0.1`, and `PHARMACY_ALLOWED_ORIGINS` to the exact browser origin (scheme, LAN host and web-server port). Because local LAN HTTP cannot use `Secure` cookies, set `PHARMACY_SECURE_COOKIES=false` only for this loopback-bound synthetic development setup; the platform server already rejects insecure cookies when its own bind host is not loopback. Production must use HTTPS, secure cookies and an explicit trusted-proxy list appropriate to its deployment.


## 9. Customer identity isolation slice (M9.3 foundation)

Migration `0011_customer_account_links.sql` introduces `customer_user_links` with one active customer per user and one active user per customer. Link identity fields are immutable and history cannot be deleted; revocation is recorded with actor, timestamp and reason. The `customer` role receives only the global `customer.self.read` permission. The branch-scoped `customers.account.link` permission is granted to System Owner and Branch Manager.

A trusted staff member links an already-provisioned platform account through `POST /api/v1/branches/:branchId/customers/:customerId/account-link`. The customer must already be linked to that branch, the account must be active and not a branch staff account, and the account's normalized phone must exactly match the customer's normalized phone. The current verification method is deliberately `in_person`; the staff member must record a short verification note without entering sensitive identity-document numbers. Revoke through `POST /api/v1/branches/:branchId/customers/:customerId/account-link/revoke`. Account creation/enrollment and phone OTP delivery remain separate controlled workflows; this API does not create a user or expose enrollment tokens.

Customer sessions now have dedicated global self-read routes:

- `GET /api/v1/customer/me`
- `GET /api/v1/customer/orders`
- `GET /api/v1/customer/orders/:orderId`
- `GET /api/v1/customer/addresses`

These routes derive the customer ID exclusively from the authenticated session's active link. Order history is filtered by that customer ID across branches; order detail checks the same ownership relation and returns a sanitized customer DTO without internal event/audit actor details. The legacy staff routes `/api/v1/orders` and `/api/v1/customers/:id/addresses` remain branch-scoped and are not customer routes. The customer role is not granted `orders.read`, `catalog.product.read`, or any staff permission.

**Still blocked:** customer catalog visibility, storefront branch discovery, quote/availability, customer self-service order submission, prescription upload, support migration and customer account provisioning/OTP. Do not expose the legacy UI customer screens until the remaining storefront and account enrollment contracts are implemented.


## 10. Storefront publication and quote contract (M9.4 foundation)

Migration `0012_storefront_publication.sql` adds explicit branch storefront settings (disabled by default) and per-branch product visibility. Only System Owner and Branch Manager receive `storefront.manage`. A product cannot be published unless it is active and has at least one current sellable unit with an effective price in the storefront's configured currency. Hidden or unpublished products are not returned by customer storefront reads.

The new endpoints are:

- `PATCH /api/v1/branches/:branchId/storefront` — staff enables/disables a branch storefront and configures its currency and pickup/delivery availability.
- `PATCH /api/v1/branches/:branchId/storefront/products/:productId` — staff publishes or hides one product for that branch.
- `GET /api/v1/storefront/branches` — authenticated linked customers see only active branches with enabled storefronts.
- `GET /api/v1/storefront/branches/:branchId/products` — returns only active, explicitly published products and currently priced sellable units. Stock is exposed as an availability flag, not an internal quantity.
- `POST /api/v1/storefront/quote` — server resolves the branch currency, published product/unit, effective price and available saleable stock. The server computes line totals using integer minor currency units and returns whether every line is currently available. Quote is read-only and does not reserve stock; acceptance remains the reservation boundary and must revalidate.

Customer storefront endpoints require the global `customer.self.read` permission from the authenticated session. Client-supplied prices, currency, stock, branch permissions or customer IDs are not authoritative. Storefront branch selection is validated against enabled active branch settings. No legacy catalog fallback is permitted.

**Still blocked:** customer self-service order submission must derive the customer ID from the active account link, revalidate the quote and branch fulfillment policy on the server, and remain non-posting until staff acceptance/reservation. Prescription upload, support API, customer account creation/OTP and courier account provisioning remain separate work.


## 11. Customer storefront order submission (M9.5 foundation)

Migration `0013_customer_storefront_orders.sql` grants the linked `customer` role the global `customer.self.order` permission. `POST /api/v1/storefront/orders` accepts the selected enabled branch, fulfillment method, delivery address/notes and product-unit quantities, plus an `Idempotency-Key` header. It does not accept customer identity, contact identity, currency, unit price, line total or order total as authoritative input.

The server derives the customer ID, display name and phone from the active session-to-customer link; derives currency from the enabled branch storefront; checks that the selected fulfillment method is enabled; creates immutable customer-to-branch access when needed; requires every product to remain published with an effective price; and rechecks aggregate saleable stock across all lines inside the order transaction. The order is created with channel `storefront` and status `submitted`. No sale, invoice, payment or stock reservation is created. Staff acceptance remains the point at which reservation occurs and must revalidate availability. A repeated idempotency key with the same request returns the original order; a different request conflicts.

This is still not a full checkout UI cutover. The customer app must show the server quote, submit only product/unit quantities and delivery selections, and treat the resulting submitted order as pending staff review. Do not imply that the order is accepted, sold or reserved at submission time.


## 12. Customer storefront web page (M9.6 foundation)

The customer workspace is available at `/storefront.html` through the shared navigation. It uses the shared same-origin `platform-api.js` client exclusively; it does not call the legacy `/api/login`, `/api/register`, `/api/orders` or `/api/products` routes, and it does not store session credentials in browser storage.

After shared sign-in, the page supports customer profile validation, enabled branch selection, published product search, unit selection, server-side quote refresh, delivery/pickup selection, saved-address selection or manual delivery address, idempotent order submission, and customer order history/detail. It explains that submission is not sale or reservation. Monetary formatting uses the currency's `minor_unit_scale` returned by storefront APIs. The platform web server serves this page and proxies `/api/v1/*`; the platform server must also be running with `PHARMACY_ALLOWED_ORIGINS` set to the exact storefront origin and a valid `PHARMACY_AUTH_THROTTLE_SECRET`.

There is intentionally no public registration form. The account must already be provisioned and linked through the controlled customer-account workflow. The legacy customer UI remains unchanged; the new page is a parallel entry point until the full cutover regression and remaining account enrollment/support/prescription requirements are complete.


## 13. Controlled customer account provisioning and activation (M9.7 foundation)

The branch-scoped `customers.account.link` permission now supports controlled account provisioning:

- `POST /api/v1/branches/:branchId/customers/:customerId/account-provision` — after in-person identity verification, creates a platform user from the customer's normalized phone/display name when no matching account exists, links the account, grants only the global customer role, and issues a 15-minute one-time credential-enrollment token when the account has no credential.
- `POST /api/v1/branches/:branchId/customers/:customerId/credential-enrollment` — reissues a token for an already-linked account that still has no credential. Reissue invalidates previous unconsumed tokens.
- `/enroll.html` — the customer enters the account ID and one-time token supplied by the pharmacy, then sets a password of at least 12 characters. The token is hashed at rest, consumed once, and the user is signed in after successful activation.

No public registration endpoint was added. Account creation requires the branch permission, an active customer record in that branch, an E.164-normalized customer phone, an in-person verification note, and rejection of any target account that is a branch staff account. Existing account phone formats are checked before creating a new account to avoid duplicate identities. If the customer already has credentials, the existing account is linked without issuing a new token. Enrollment tokens are returned only in no-store responses to authorized staff and must be handed to the customer in person; no SMS/email delivery provider is assumed or claimed.


## 14. Staff customer-account management UI (M9.8 foundation)

The controlled enrollment workflow now has a staff-facing page at `/customer-account-admin.html`. It uses the platform session and branch-scoped `customers.account.link` permission. `GET /api/v1/branches` returns only active branches where the signed-in operator has that permission; `GET /api/v1/branches/:branchId/customers` returns active branch customers with only the account-link/credential status needed for this task. It does not expose the linked user ID in the directory.

The page supports customer search, in-person verification notes, account creation/linking, enrollment-token reissue, and one-time display/copy of the account ID and token. Enrollment secrets are not written to browser storage. Staff must hand the token and account ID to the customer in person; the customer completes activation at `/enroll.html`. This remains separate from the legacy admin UI and requires a platform staff session.


## 14. Staff order operations web page (M9.8 partial)

The protected `/operations.html` workspace provides a branch-scoped order queue, order details, and explicit order lifecycle actions through the shared `platform-api.js` client:

- `GET /api/v1/orders` and `GET /api/v1/orders/:id` for the authenticated staff member's authorized branch.
- `POST /api/v1/orders/:id/review`, `/accept`, and `/reject` for review and acceptance/reservation workflows.
- `POST /api/v1/fulfillments/:id/prepare`, `/ready`, and `/collect` for preparation and pickup completion.

Every mutation carries a fresh idempotency key and the shared client supplies the CSRF token. The UI does not write inventory, sale, invoice, or payment records and does not use legacy APIs. Delivery dispatch is enabled only after the staff member loads a courier from the server-authorized roster and assigns that courier; the page then exposes dispatch as a separate action. Existing legacy administration screens remain untouched until equivalent behavior and regression coverage are complete.


## 15. Courier delivery workspace (M9.9 partial)

A separate `/courier.html` workspace authenticates a courier through the platform session and loads only `GET /api/v1/courier/assignments`. It renders the assigned order number, customer contact and delivery details. Once the server reports the fulfillment as `dispatched`, the courier can submit only one of two outcomes through `POST /api/v1/fulfillments/:id/deliver` or `/fail`, each with a fresh idempotency key. The server independently checks the authenticated user is the active courier assigned to that fulfillment and enforces the dispatched state and active reservation.

The courier page cannot assign couriers, dispatch orders, view the branch-wide order queue, or access another courier's deliveries. Successful or failed completion revokes the assignment server-side, so the completed task disappears from the active queue. The legacy courier screen remains unchanged pending end-to-end regression.


## 16. Staff courier roster, assignment and dispatch (M9.10)

The staff order API now exposes `GET /api/v1/couriers`, requiring `fulfillment.dispatch` in the authenticated default branch. The response includes only active branch members with an active role granting `fulfillment.deliver.assigned`; it does not accept a branch or role from the browser. Order detail now includes the active courier ID/name when present.

The staff operations page can select a courier from that roster, call the existing `POST /api/v1/fulfillments/:id/assign-courier`, then separately call `POST /api/v1/fulfillments/:id/dispatch`. The server still validates the courier permission, ready delivery state, active reservation and assignment before dispatch. The courier UI remains outcome-only and cannot self-assign or dispatch. Tests cover roster visibility, permission denial, assigned courier details and the existing delivery isolation flow.


## 17. Read-only inventory monitor (M9.11)

A separate `/inventory.html` page provides a staff-facing read-only view using the shared platform API:

- `GET /api/v1/inventory/balances` for on-hand, reserved and available base quantities by location and batch.
- `GET /api/v1/inventory/batches` for batch status, expiry, receipt date and quantities.
- `GET /api/v1/inventory/locations` for the active branch's storage locations.

All reads require the authenticated branch's `inventory.read` permission. The browser aggregates display-only totals using integer arithmetic and filters records locally. It deliberately omits batch cost values and has no stock mutation controls; receipts, transfers, adjustments, quarantine releases and reconciliation remain separate server-owned commands and will be integrated in a later step with role and approval checks.


## 18. Android network hardening (M9.12)

The default Android manifest now disables cleartext traffic. A separate `AndroidManifest.lan.xml` permits HTTP only for an explicitly selected local-development build via `build.ps1 -AllowLanHttp`; the default build remains HTTPS-only. The build script chooses the manifest from an explicit switch rather than silently enabling HTTP.

The WebView also blocks cross-origin subresources, while retaining the existing same-origin navigation policy, private IPv4 validation for LAN HTTP, HTTPS-only external health-reference allowlist, disabled file access, blocked mixed content and disabled third-party cookies. This does not replace a real device/LAN end-to-end test; the Android SDK build and trusted-LAN regression remain outstanding acceptance gates.


## 19. Automated Android build verification (M9.13)

A Windows GitHub Actions workflow now installs the pinned Android 32 platform/build-tools and invokes the repository's PowerShell build script twice: once with the secure default manifest and once with the explicit LAN HTTP development switch. Both APKs are uploaded as short-lived validation artifacts (seven-day retention) and use ephemeral demo signing material generated on the runner. These artifacts are not production-signed releases. This workflow verifies compilation, packaging, alignment and APK signature verification; a physical-device LAN test remains separate.


## 20. Read-only catalog browser (M9.14)

A separate `/catalog-browser.html` page uses the shared platform API to read `GET /api/v1/catalog/products` with server-side search and SKU cursor pagination, plus `GET /api/v1/catalog/categories` and `/units` for descriptive labels. It displays SKU, product name, generic name, category, base unit, tracking policy and active status. The page is read-only and does not display prices or stock balances; those remain in dedicated workflows. All catalog reads require the authenticated session and `catalog.product.read` permission.


## 21. Controlled goods receiving (M9.15)

A separate `/receiving.html` staff workspace creates a draft goods receipt, adds one product line, and posts it through the existing inventory commands. It uses the shared platform session client and requires `inventory.receipt.post` for the receiving context and all receipt mutations. The product-unit read endpoint `GET /api/v1/catalog/products/:id/units` requires `catalog.product.read` and returns only active catalog products' purchase-enabled unit versions, conversion ratios, precision policy and validity dates. The receiving context endpoint returns only active saleable locations in the authenticated branch and the active base accounting currency.

The browser converts entered purchase-unit cost to a base-unit `unitCostScaled` using integer arithmetic and half-up rational rounding at the existing 10^6 major-currency scale. Quantity conversion remains authoritative in the inventory service, which rejects fractional base quantities and whole-only purchase units that violate their precision policy. The server still validates batch and expiry tracking, receiving location, rejected quantity/quarantine availability, branch scope, CSRF, idempotency and atomic posting. The UI retains its draft ID and per-step idempotency keys during the current page session so a retry does not duplicate a receipt or line. Draft recovery after a browser reload is not yet included.


## 22. Supplier master and supplier invoices (M9.16)

The `/purchasing.html` staff workspace manages branch-scoped suppliers and posts supplier invoices against a single posted goods receipt whose source type is `supplier`. API endpoints: `GET/POST /api/v1/suppliers`, `GET /api/v1/purchase-receipts`, and `GET/POST /api/v1/purchase-invoices`, with branch permission checks and idempotency on writes.

A supplier invoice is a three-way control point between supplier, posted receipt and supplier invoice number. Each posted receipt can be invoiced once. The server derives the invoice value from accepted saleable receipt quantities multiplied by their stored scaled unit costs; client-submitted totals are not trusted. For this first increment, supplier invoices are restricted to the active base accounting currency and must exactly match the receipt's inventory value. This deliberately avoids silently booking price, freight, tax or FX variances until dedicated variance and multi-currency workflows are implemented.

Receipt posting already debits inventory and credits GRNI. Supplier invoice posting debits GRNI and credits the new accounts-payable control account, creates an immutable supplier ledger credit, and writes an immutable audit event in the same idempotent transaction. Supplier payments, debit notes, invoice variances, multi-currency supplier invoices and invoice-to-multiple-receipt matching are explicitly outside M9.16.


## 23. Supplier payments and settlement (M9.17)

The purchasing workspace records supplier disbursements through `POST /api/v1/supplier-payments`, lists payment history through `GET /api/v1/supplier-payments`, and exposes active cash/bank-transfer methods through `GET /api/v1/payment-methods`. Supplier invoice rows include paid and outstanding amounts derived from immutable allocations.

A payment request contains a payment method, a positive amount in the active base currency, and one or more allocations. All allocations in a single payment must belong to the same supplier and active base currency; the allocation sum must exactly equal the payment amount. Partial payments and multiple payments per invoice are supported. One payment may be allocated to multiple invoices for the same supplier. The service uses an immediate database transaction and idempotency key, checks outstanding balances under the write lock, and rejects overpayment.

Cash disbursements require the actor's own open shift, matching base currency and sufficient available shift cash. The cash movement is recorded as an immutable outflow. Bank transfers do not use a cash shift and require an external transfer reference. Only cash and bank-transfer methods are supported for supplier disbursements; other tender types are intentionally rejected. The existing `bank_clearing` control account is used for bank transfer postings.

Every payment is first created pending, receives its complete allocation set, and can transition to posted only when the allocation total equals the payment amount. Posted payments, allocations and payment-ledger entries are immutable. The supplier payment ledger records `payment_debit` entries, reducing the supplier's credit balance. The journal debits `accounts_payable` and credits `cash_on_hand` or `bank_clearing`. Cash movement, payment allocations, supplier ledger, journal, audit event and idempotency response are committed atomically.

This increment is restricted to the active base currency. FX supplier payments, wallet/card disbursements, bank-account statement reconciliation, supplier refunds and payment reversals are not included. The workspace currently enters one invoice allocation per UI payment; the API supports multiple invoices for the same supplier.


## 24. Supplier returns and credit notes (M9.18)

The purchasing workspace posts supplier returns through `POST /api/v1/supplier-returns`, lists posted returns through `GET /api/v1/supplier-returns`, and loads returnable receipt-line stock through `GET /api/v1/purchase-invoices/:invoiceId/returnable-lines`. Purchase invoice balances now show paid, returned and outstanding amounts; supplier payment allocation checks subtract posted credit notes as well.

A return is tied to one posted supplier invoice and its original posted goods receipt. Each return line identifies the exact original receipt line, batch and original saleable receiving location. The location must still contain sufficient unreserved stock. The service checks accepted receipt quantity less all prior returns, current unreserved inventory, branch ownership, return date and invoice outstanding amount under an immediate transaction. A return cannot exceed the unpaid invoice balance after existing payments and previous returns. This prevents supplier credit balances and refund obligations in this increment.

The credit-note amount is calculated server-side from the original receipt unit costs and active base-currency scale. Inventory is relieved at current product weighted-average carrying value. Any difference between supplier credit and current inventory carrying value is posted to the inventory variance control account. The stock movement is a posted `return_out` movement linked to the exact return lines; WAC events, movement lines, immutable supplier return ledger, accounts-payable journal, audit event and idempotency response are committed atomically.

Return headers, lines and ledger entries are immutable after posting. A posted return debits `accounts_payable`; inventory is credited at current carrying value and the variance account absorbs any cost difference. The supplier ledger records `return_debit`, reducing the payable balance. The migration guards the exact movement-to-return-line relationship and prevents duplicate quantity returns beyond the accepted receipt.

This increment supports the active base currency only. A credit note applies to one supplier invoice. Returns are limited to stock still available and unreserved at its original saleable receiving location. The UI currently posts one line per return; the API supports multiple receipt lines from the same invoice. Returns against fully paid invoices, supplier refunds, supplier-credit carry-forward, supplier return to a different location, and reversal workflows are intentionally excluded pending a separate settlement design.


## 25. Controlled inventory operations (M9.19)

The staff inventory workspace retains read-only balances and batch views and adds two explicit mutation forms:

- Transfer: `POST /api/v1/inventory/transfers` with `batchId`, `productId`, `fromLocationId`, `toLocationId`, positive integer `quantityBase`, and mandatory `reason`.
- Adjustment: `POST /api/v1/inventory/adjustments` with `batchId`, `productId`, `locationId`, `direction` (`gain` or `loss`), positive integer `quantityBase`, and mandatory `reason`.

Both require an authenticated branch-scoped session, `inventory.adjust`, CSRF and an idempotency key. The server owns all validation and ledger effects: branch and location scope, available unreserved stock, batch status and expiry, quarantine restrictions, immutable stock movement, audit trail and WAC effects. The UI reloads balances only after a successful server response and never writes balance projections directly.

The UI does not expose cross-branch movement, approvals, supplier-return movement, or a direct balance-edit endpoint. Quarantine release remains a separate inspection-controlled command.


## 26. Catalog product detail, barcode and price visibility (M9.20)

The catalog browser opens a read-only detail panel for a selected product using `GET /api/v1/catalog/products/:id`. The authenticated branch context is derived from the session and `catalog.product.read` is required.

The response includes product metadata, unit versions, currently effective barcode mappings, and current prices for active currencies. Branch-specific price overrides take precedence over global prices for the same product unit and currency. Amounts remain integer minor units accompanied by `minorUnitScale`; the browser formats them using integer arithmetic. Historical barcode mappings and expired/future prices are not presented as current values.

The endpoint does not return inventory balances, WAC/cost, supplier data or private customer information and provides no write operation. Barcode creation and price changes remain on their separately authorized mutation endpoints.


## 27. Controlled catalog administration (M9.21)

The catalog browser exposes the following explicit staff commands; each is authorized independently by the server:

- Create product: `POST /api/v1/catalog/products`, permission `catalog.product.manage`.
- Update product metadata: `PATCH /api/v1/catalog/products/:id`, permission `catalog.product.manage`. SKU and base-unit identity are not editable through this form.
- Add a barcode to a current product-unit version: `POST /api/v1/catalog/products/:id/barcodes`, permission `catalog.product.manage`.
- Set a branch-specific price: `POST /api/v1/branches/:branchId/catalog/products/:productId/prices`, permission `catalog.price.change`. The branch ID is returned by the authenticated product-detail endpoint and is not user-selectable. Current active currencies are also returned by that endpoint.

All commands require CSRF and an idempotency key. The UI does not expose global price mutation, product deletion, direct stock changes or branch selection. Product creation is catalog-only and never creates stock; stock receipt, transfer and adjustment remain separate inventory commands.


## 28. Category and unit-of-measure administration (M9.22)

The catalog browser exposes audited catalog-master operations:

- `POST /api/v1/catalog/categories` creates a category with code, name, optional active parent and tracking policy.
- `PATCH /api/v1/catalog/categories/:id` updates name and tracking policy; the service enforces active product/child tracking constraints.
- `PATCH /api/v1/catalog/categories/:id/status` with `isActive:false` deactivates only an unused category with no active products or child categories.
- `POST /api/v1/catalog/units` creates a unit with code, name, optional symbol and precision policy.
- `PATCH /api/v1/catalog/units/:id` updates name and symbol while preserving stable code and precision.
- `PATCH /api/v1/catalog/units/:id/status` with `isActive:false` deactivates only a unit with no active base-product or conversion references.

Every write requires `catalog.product.manage`, CSRF protection and an idempotency key. Service operations append audit events. Read lists return active definitions only. The UI refreshes category/unit selectors after a successful mutation. No historical product-unit conversion, inventory balance or stock movement is rewritten.


## 29. Effective-dated product-unit conversion management (M9.23)

The product detail read includes each product-unit version with exact numerator and denominator, version number, `canPurchase`, `canSell`, `validFrom` and `validTo`. Catalog managers add a version through `POST /api/v1/catalog/products/:id/units`, permission `catalog.product.manage`, with `unitId`, positive integer `numerator` and `denominator`, boolean purchase/sale flags and normalized UTC `effectiveAt`.

The service versions the mapping by closing the prior open record and appending a new record. It enforces a strictly later effective timestamp and preserves immutable history. The base unit must remain exactly 1:1. At least one of purchase or sale must be enabled. The browser sends no inventory quantity or cost and cannot edit old conversion rows.


## 30. Prescription image validation and private delivery (M9.24)

The legacy `POST /api/orders` prescription-request flow accepts only `data:image/jpeg;base64,...` or `data:image/png;base64,...` payloads. The server enforces canonical base64 and a maximum decoded size of 5 MiB before inserting the BLOB. PNG parsing verifies signature, IHDR ordering/uniqueness, chunk bounds and CRCs, IDAT presence, terminal IEND and no trailing bytes. JPEG validation requires SOI, a frame marker prefix and terminal EOI. Client-supplied MIME metadata alone is never trusted.

`GET /api/orders/:id/image` is authorized for the owning customer or an administrator only; unknown, non-owned and missing images return not-found. Successful responses use the stored validated MIME type, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`. Images are not exposed through public storefront URLs.


## 31. Branch-scoped support workflows (M9.25)

Customer routes require the authenticated global `customer.self.read` permission and resolve customer identity exclusively through the active verified `customer_user_links` relation:

- `GET /api/v1/customer/support/tickets` — list only the caller's tickets and customer-visible messages.
- `POST /api/v1/customer/support/tickets` — create a ticket with `category`, `subject`, `message`, optional `orderId`, and `Idempotency-Key`. If an order is supplied, its ownership is checked and its branch is derived server-side.
- `POST /api/v1/customer/support/tickets/:id/messages` — append a customer-visible message to the caller's own ticket.

Staff routes require branch membership and permissions:

- `GET /api/v1/support/tickets`, `GET /api/v1/support/tickets/:id` require `support.manage`.
- `POST /api/v1/support/tickets/:id/messages` requires `support.reply`.
- `PATCH /api/v1/support/tickets/:id` requires `support.manage` and accepts a validated status plus optional active branch assignee.
- Clinical tickets are deliberately excluded from ordinary support queues and details. The isolated `/api/v1/support/clinical-tickets` list/detail routes require `prescriptions.read`; clinical replies and status changes require `prescriptions.review`. The support-agent role does not receive those prescription permissions.

Ticket categories are `delivery`, `complaint`, `account`, `clinical` and `other`; statuses are `open`, `in_progress`, `waiting_customer`, `resolved` and `closed`. Message bodies are append-only and limited to 2,000 characters. All writes require the existing origin/CSRF policy. Ticket creation is idempotent, branch and customer ownership are checked server-side, and ticket/message/status changes produce immutable audit events. Clinical support is a human review queue only; no automated diagnosis, prescribing or dispensing approval is provided.


## 32. Customer and staff support interfaces (M9.26)

`/customer-support.html` uses the shared `platform-api.js` client and requires an authenticated customer account. It loads `GET /customer/orders` for the optional order selector and `GET /customer/support/tickets` for the customer's own ticket history. Ticket creation posts `category`, `subject`, `message` and optional owned `orderId` to `POST /customer/support/tickets` with a fresh `Idempotency-Key`. Replies append to `POST /customer/support/tickets/:id/messages`. It does not use legacy `/api/support` routes or browser storage.

`/staff-support.html` uses the same platform API client. It requests `GET /support/tickets` for `support.manage` and `GET /support/clinical-tickets` for prescription readers without general support access. Ticket details, replies and status updates are sent to the route family matching the ticket category. The UI makes no authorization decisions: the platform handler enforces branch membership, support permissions and pharmacist permissions on every request. The shared navigation includes the appropriate support workspace for each user.


## 33. Private prescription intake and pharmacist review (M9.27)

Customer API:
- `POST /api/v1/customer/prescriptions?orderId=:id` accepts a raw request body with `Content-Type: image/jpeg` or `image/png`, a maximum of 5 MiB, an active customer account link, CSRF protection and an `Idempotency-Key`. `orderId` is optional; when supplied, ownership is verified against the linked customer and the branch is derived from the order.
- `GET /api/v1/customer/prescriptions` lists only the authenticated customer's metadata.
- `GET /api/v1/customer/prescriptions/:id/image` returns an attachment only when the active account link owns the prescription.

Staff API:
- `GET /api/v1/prescriptions` and `GET /api/v1/prescriptions/:id` require branch-scoped `prescriptions.read`.
- `GET /api/v1/prescriptions/:id/image` applies the same branch resource check.
- `POST /api/v1/prescriptions/:id/review/start` moves `pending_review` to `in_review`.
- `POST /api/v1/prescriptions/:id/review/decision` accepts `decision=approved|rejected`; rejection requires a note of at least 8 characters.

Review routes require both the `prescriptions.review` permission and the active `pharmacist` role in the branch. Possession of owner/manager permissions alone does not authorize clinical review. Events and platform audit records are append-only. The upload route is the only HTTP route with the larger raw-body limit; all other platform JSON request limits remain unchanged. Files are stored outside the public directory with random keys and restrictive filesystem permissions. Responses are private and non-cacheable, and use `X-Content-Type-Options: nosniff` plus a sandboxed CSP. No API action interprets a prescription or authorizes dispensing.

## 34. Prescription-required product enforcement (M9.28)

Catalog product create/update accepts optional `requiresPrescription: boolean` (defaults to `false` for existing integrations and products). Product list/detail and the storefront product response expose the same boolean. The catalog UI allows authorized staff to set the flag; the storefront displays a prescription notice.

When an order is created, `order_lines.requires_prescription` snapshots the product policy. The order detail API exposes `requiresPrescription: boolean` per line. Changing the catalog policy later does not modify existing order lines.

Before accepting an order, the platform checks whether any line requires a prescription. If so, at least one `approved` prescription must be linked to that exact order, customer and branch. Otherwise acceptance returns a conflict and no stock reservation is created. The approval is produced by the M9.27 pharmacist-only review API. This check does not dispense or invoice the order.


The pharmacist-only prescription detail response includes the linked order (when present) and its immutable line snapshots. Review UI presents this context before approval; an unlinked prescription remains an archive/review record and cannot satisfy an order acceptance requirement. Staff image responses use `Cache-Control: private, no-store`.


## 37. Safe shared-catalog product lifecycle (M9.31)

`PATCH /api/v1/catalog/products/:id/status` accepts `{isActive:boolean}`. The caller must have branch catalog-management access for the active workspace and the global `catalog.product.archive` permission (assigned only to the System Owner). Product detail exposes `canManageLifecycle:boolean`.

Deactivation is rejected with HTTP 409 while any branch has non-zero on-hand/reserved inventory, an active stock reservation, a non-terminal order line, or a draft goods-receipt line for the product. A successful deactivation sets the shared product master inactive, hides all `branch_storefront_products` publication rows, and appends a global product audit event and per-branch visibility audit events. No historical records are deleted.

Reactivation sets the shared master active but deliberately leaves all storefront rows hidden. Branches must explicitly republish the product. Branch staff use the existing branch-scoped storefront visibility operation and cannot change global product lifecycle.


## 38. Archived-product stock restoration guard (M9.32)

The inventory adjustment command rejects `direction: "gain"` for an inactive product master. Loss adjustments remain permitted for controlled correction. The stock movement reversal command rejects any reversal line that would restore quantity to an inactive product, regardless of whether the destination is saleable or quarantine stock. The caller must reactivate the shared catalog product before restoring inventory. This server-side rule applies across branches and does not rely on UI visibility.
