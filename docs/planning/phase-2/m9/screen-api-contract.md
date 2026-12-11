# M9.1 — Existing Screen to Platform API Contract

**Baseline inspected:** `main` at M8 merge commit `d911b4e24ff85d0ad77ed409d245f0f0efbaf7cc`.  
**Client source:** `server/public/app.js`, `catalog.js`, `index.html`, Android `MainActivity.java`.  
**Platform source:** `server/src/platform/dispatcher.js` and the versioned HTTP handlers.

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
| Authentication | `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/session` | Login/refresh issue HttpOnly session cookie and CSRF token; mutations require Origin and CSRF validation. Enrollment exists but is controlled bootstrap, not public registration. |
| Catalog reads | `GET /api/v1/catalog/products`, `GET /api/v1/catalog/categories`, `GET /api/v1/catalog/units`, `GET /api/v1/catalog/barcodes/:code` | Product list is paginated/searchable. Do not assume legacy `name/english/price/stock` shape. |
| Catalog writes | `POST /api/v1/catalog/products`, `PATCH /api/v1/catalog/products/:id`, `POST /api/v1/catalog/products/:id/prices`, `POST /api/v1/branches/:branchId/catalog/products/:productId/prices` plus unit/barcode/category routes | All writes are permission-checked and idempotent where required. Price is not stock. |
| Inventory | `GET /api/v1/inventory/balances`, `GET /api/v1/inventory/batches`, `GET/POST /api/v1/inventory/locations`, `POST /api/v1/inventory/receipts`, `POST /api/v1/inventory/receipts/:id/lines`, `POST /api/v1/inventory/receipts/:id/post`, `POST /api/v1/inventory/reservations`, `POST /api/v1/inventory/reservations/:id/release`, `POST /api/v1/inventory/transfers`, `POST /api/v1/inventory/adjustments`, `POST /api/v1/inventory/quarantine/release`, `POST /api/v1/inventory/reconcile` | Stock changes only through explicit inventory commands; quantities are exact base units. |
| Customer/order | `POST /api/v1/customers`, `GET/POST /api/v1/customers/:id/addresses`, `GET/POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/(review|accept|reject|cancel|revalidate)` | Customer ownership/resource policy must be verified in service and tests; order submission is not a sale. |
| Fulfillment/courier | `POST /api/v1/fulfillments/:id/(prepare|ready|assign-courier|dispatch|collect|deliver|fail)`, `GET /api/v1/courier/assignments` | Courier delivery/failure commands check the active assignment for the authenticated courier. |
| Sales | `POST /api/v1/sales`, `GET /api/v1/sales/:id`, `POST /api/v1/sales/:id/(post|cancel)`, `POST /api/v1/orders/:id/convert-to-sale` | Sale posting is distinct from order acceptance and fulfillment. |
| Finance | `POST /api/v1/sales/:id/invoice`, `GET /api/v1/invoices/:id`, `POST /api/v1/invoices/:id/payments`, `GET /api/v1/payments/:id`, `POST /api/v1/payment-methods`, cashbox/shift routes, customer-account routes, FX rate routes | M8 invoice/payment operations require explicit permissions and idempotency keys. |
| Identity | Branch member and role assignment routes in `http-identity.js` | Must inspect exact route shapes and permissions before wiring admin account management. |

The dispatcher routes only known prefixes to their handlers. Unknown or unimplemented paths return 404; clients must not silently fall back to the legacy API.

## 3. Screen/action mapping

| Existing screen/action | Platform path | Status |
|---|---|---|
| Customer catalog/search | Catalog products/categories | Available; response adapter and public/customer read policy need validation |
| Customer cart and price display | Catalog product + branch price data | Partial; quote/availability endpoint and exact price response need contract decision |
| Customer checkout/order submit | `POST /api/v1/orders` | Available for non-posting order creation; client payload mapping required |
| Customer order history | `GET /api/v1/orders` | Endpoint exists; verify customer-only filtering is enforced in service |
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
| Support UI | Legacy `support-ui.js` | Must inspect separately; do not route to legacy private data |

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
3. Customer-facing order list must be proven to filter to the authenticated customer; branch-level read permission alone is insufficient.
4. The platform has no prescription upload/read API; the legacy image endpoint cannot be reused.
5. Admin dashboard/customer list/courier account provisioning have no verified complete read/provisioning endpoint.
6. Customer pricing/cart quoting must use server-resolved prices and availability; the current client calculates totals locally.
7. Product edit form currently mutates stock and price together; split catalog pricing from inventory commands.
8. The old `PATCH /api/orders/:id` allows a generic state payload; platform commands must be action-specific.

## 6. Exit criteria for M9.1

- [x] Enumerate current web API calls and their legacy assumptions.
- [x] Identify existing platform endpoint families and route shapes.
- [x] Inspect Android origin validation, WebView settings and file picker.
- [ ] Verify customer resource-level filtering and customer catalog access with tests.
- [ ] Inspect exact identity route shapes and support UI dependencies.
- [ ] Agree/implement missing quote, customer-read, courier-provisioning and prescription decisions before UI cutover.

**Decision:** M9 implementation must begin with API contract gaps and adapters. Do not refactor the existing UI against assumptions that the new API is a drop-in replacement.