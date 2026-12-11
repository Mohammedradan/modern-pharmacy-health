# M0 — API Contract

**Status:** Proposed contract for review; no endpoints are implemented by this document.

## 1. API conventions

- Base path: `/api/v1`.
- JSON request/response; UTF-8; Arabic strings supported.
- IDs are opaque strings. Timestamps are UTC ISO-8601.
- Money: `amountMinor` is a decimal string plus `currencyCode` and `minorUnitScale`. Never send a floating-point amount for posting.
- Quantities: exact integer/rational strings; posted `baseQuantity` is an integer string in smallest stock units.
- FX: explicit `fromCurrency`, `toCurrency`, `rateScaled`, `rateScale`, `effectiveAt`.
- Mutating commands require `Idempotency-Key` header. Reusing the same key with a different canonical request body returns conflict.
- Session authentication uses secure, HttpOnly, SameSite cookies; CSRF token required for cookie-authenticated mutations. Exact cookie and CSRF implementation is finalized in security review.
- Every endpoint derives effective branch from authenticated session/context and checks branch membership. Client branch hints are not authority.
- Use pagination for collections: `limit`, `cursor`; cap maximum page size.
- No endpoint accepts stock/cash/credit/account balances as writable values.

## 2. Common response envelope

Success:
```json
{
  "data": {},
  "meta": {
    "requestId": "opaque-request-id"
  }
}
```

Collection:
```json
{
  "data": [],
  "meta": {
    "requestId": "opaque-request-id",
    "nextCursor": null
  }
}
```

Error:
```json
{
  "error": {
    "code": "STOCK_INSUFFICIENT",
    "message": "Insufficient available stock.",
    "details": {
      "productId": "opaque-id"
    }
  },
  "meta": {
    "requestId": "opaque-request-id"
  }
}
```

Do not expose SQL, stack traces, password/session details or sensitive prescription metadata in errors.

## 3. HTTP status conventions

- `200`: successful read or command returning existing resource.
- `201`: resource created/posted.
- `202`: accepted for asynchronous processing, not yet completed.
- `400`: malformed request.
- `401`: unauthenticated/expired session.
- `403`: authenticated but unauthorized.
- `404`: resource not found or deliberately concealed by authorization policy.
- `409`: state conflict, duplicate key with changed body, stock conflict, invalid transition.
- `422`: valid JSON but domain validation failure.
- `429`: rate limit.
- `500/503`: server or local service unavailable. Never return success before commit.

## 4. Initial route catalogue

### Platform and identity
| Method | Route | Purpose |
|---|---|---|
| GET | `/health/live` | Process liveness; no sensitive details |
| GET | `/health/ready` | DB/migration readiness |
| GET | `/api/v1/session` | Current session and effective permissions |
| POST | `/api/v1/auth/login` | Authenticate |
| POST | `/api/v1/auth/logout` | Revoke current session |
| POST | `/api/v1/auth/password` | Change password |
| GET | `/api/v1/users` | Authorized user search |
| POST | `/api/v1/users` | Create user |
| PATCH | `/api/v1/users/:id/status` | Activate/deactivate |
| GET | `/api/v1/branches/current` | Current server-resolved branch |

### Catalog and pricing
| Method | Route | Purpose |
|---|---|---|
| GET | `/api/v1/products` | Search active catalog |
| POST | `/api/v1/products` | Create catalog product |
| GET | `/api/v1/products/:id` | Product detail and units |
| PATCH | `/api/v1/products/:id` | Edit non-posted catalog attributes |
| GET | `/api/v1/products/:id/prices` | Effective prices |
| PUT | `/api/v1/products/:id/prices` | Authorized price change with reason/audit |
| GET | `/api/v1/barcodes/:code` | Resolve barcode |

### Purchasing and inventory
| Method | Route | Purpose |
|---|---|---|
| GET/POST | `/api/v1/suppliers` | Supplier search/create |
| GET/POST | `/api/v1/purchases` | Draft purchase |
| GET/PATCH | `/api/v1/purchases/:id` | Read/edit draft only |
| POST | `/api/v1/purchases/:id/approve` | Approve purchase |
| POST | `/api/v1/purchases/:id/receipts` | Create receipt draft |
| POST | `/api/v1/receipts/:id/post` | Post receipt and batches |
| GET | `/api/v1/inventory/availability` | On-hand, reserved and ATP read model |
| GET | `/api/v1/inventory/movements` | Ledger search |
| POST | `/api/v1/inventory/counts` | Create count session |
| POST | `/api/v1/inventory/counts/:id/submit` | Submit count |
| POST | `/api/v1/inventory/counts/:id/approve` | Post variance movements |
| POST | `/api/v1/inventory/adjustments` | Controlled adjustment command with reason |

### Orders, reservations and fulfillment
| Method | Route | Purpose |
|---|---|---|
| GET/POST | `/api/v1/orders` | Search/create order; no sale implied |
| GET | `/api/v1/orders/:id` | Order detail |
| POST | `/api/v1/orders/:id/review` | Review/confirm order details |
| POST | `/api/v1/orders/:id/reservations` | Create reservation after ATP validation |
| POST | `/api/v1/reservations/:id/release` | Release active hold once |
| POST | `/api/v1/reservations/:id/convert-to-sale` | Atomic conversion and issue |
| POST | `/api/v1/orders/:id/cancel` | Cancel and release active hold |
| POST | `/api/v1/fulfillments/:id/dispatch` | Dispatch |
| POST | `/api/v1/fulfillments/:id/deliver` | Record delivery event |

### POS, payments and returns
| Method | Route | Purpose |
|---|---|---|
| POST | `/api/v1/sales` | Create draft sale |
| GET | `/api/v1/sales/:id` | Read sale |
| POST | `/api/v1/sales/:id/post` | Atomic sale/invoice/issue/payment-or-receivable posting |
| POST | `/api/v1/sales/:id/void` | Controlled reversal before/under allowed conditions |
| POST | `/api/v1/sales/:id/returns` | Create linked return |
| POST | `/api/v1/returns/:id/inspect` | Record inspection/disposition |
| POST | `/api/v1/returns/:id/approve` | Post credit and approved stock disposition |
| POST | `/api/v1/payments` | Record payment |
| POST | `/api/v1/payments/:id/reverse` | Linked payment reversal |
| GET/POST | `/api/v1/cash-shifts` | Open/list cashier shifts |
| POST | `/api/v1/cash-shifts/:id/close` | Close with counted totals |

### Accounting, support and operations
| Method | Route | Purpose |
|---|---|---|
| GET | `/api/v1/journals` | Authorized journal search |
| GET | `/api/v1/journals/:id` | Journal detail |
| GET | `/api/v1/reconciliation/stock` | Stock projection/ledger reconciliation |
| GET | `/api/v1/reconciliation/accounts` | Financial reconciliation |
| GET/POST | `/api/v1/support/tickets` | Manual support tickets |
| POST | `/api/v1/support/tickets/:id/replies` | Staff reply |
| GET | `/api/v1/audit-logs` | Restricted audit search |
| GET | `/api/v1/operations/backups` | Backup status |
| POST | `/api/v1/operations/restore-drills` | Restricted test-environment restore drill; never production restore by ordinary API |

The route catalogue is a planning baseline. Route grouping may change, but command semantics and transaction guarantees may not.

## 5. Representative request contracts

### Create a draft sale
```json
{
  "customerId": null,
  "currencyCode": "YER",
  "lines": [
    {
      "productId": "product-id",
      "productUnitId": "strip-unit-id",
      "enteredQuantity": { "numerator": "2", "denominator": "1" }
    },
    {
      "productId": "product-id-2",
      "productUnitId": "tablet-unit-id",
      "enteredQuantity": { "numerator": "1", "denominator": "1" }
    }
  ]
}
```
This creates a draft only. It does not reserve, issue stock, create revenue or record payment.

### Post a sale
```http
POST /api/v1/sales/{saleId}/post
Idempotency-Key: opaque-client-generated-key
X-CSRF-Token: ...
```
```json
{
  "priceConfirmation": "server-calculated-version",
  "payments": [
    {
      "paymentMethodId": "cash-method-id",
      "currencyCode": "YER",
      "amountMinor": "250000"
    }
  ],
  "creditRemainder": false
}
```
The server recalculates and validates all totals. Client totals are never trusted as authority. If the amount is insufficient or overpaid, response behavior is determined by explicit tender/change rules; no implicit rounding.

### Create a reservation
```json
{
  "orderId": "order-id",
  "requestedTtlSeconds": 900
}
```
Server applies configured maximum/minimum TTL and returns confirmed expiry only after commit. A client cannot choose an unbounded TTL.

### Record an inventory adjustment
```json
{
  "branchContext": "server-resolved",
  "productId": "product-id",
  "batchId": "batch-id",
  "locationId": "location-id",
  "direction": "increase",
  "quantityBase": "4",
  "reasonCode": "COUNT_VARIANCE",
  "reasonText": "Approved physical count variance",
  "approvalReference": "count-id"
}
```
The API creates a posted movement through the controlled adjustment service; it never sets a balance.

## 6. Idempotency contract

- Header `Idempotency-Key` is mandatory for all posting/transition commands.
- Scope: authenticated actor + client identity + operation family. A globally unique random key is recommended.
- Server stores canonical request hash, operation, outcome and resulting resource IDs.
- Same key + same request returns the original outcome/resource; no second side effect.
- Same key + different request returns `409 IDEMPOTENCY_KEY_REUSED`.
- Concurrent requests with same key serialize through a unique constraint and return one result.
- Failed validation before any side effect may be retried with the same key; after a committed result, the key remains bound to that result for the retention policy.
- Client timeout is an unknown outcome, not proof of failure; query resource or retry same key.

## 7. Stable domain error codes

Initial set:
- `AUTH_REQUIRED`, `PERMISSION_DENIED`, `BRANCH_ACCESS_DENIED`
- `VALIDATION_FAILED`, `INVALID_STATE_TRANSITION`, `RESOURCE_NOT_FOUND`
- `STOCK_INSUFFICIENT`, `BATCH_EXPIRED`, `BATCH_BLOCKED`, `BATCH_QUARANTINED`
- `UNIT_CONVERSION_NOT_EXACT`, `UNIT_NOT_ALLOWED`
- `CREDIT_LIMIT_EXCEEDED`, `MANAGER_OVERRIDE_REQUIRED`
- `IDEMPOTENCY_KEY_REUSED`, `SOURCE_ALREADY_POSTED`
- `CURRENCY_RATE_REQUIRED`, `CURRENCY_MISMATCH`, `PERIOD_CLOSED`
- `CONCURRENCY_CONFLICT`, `DATABASE_BUSY`, `SERVICE_UNAVAILABLE`.

Error codes are stable integration identifiers; Arabic localized messages may vary.

## 8. Security and compatibility requirements

- Authorization is performed for every request and resource, not only menu visibility.
- Do not return prescription image URLs that bypass authorization. Use authenticated streaming/download endpoints with access audit.
- Limit upload size and validate content server-side.
- Do not log credentials, session cookies, CSRF tokens, or prescription content.
- Legacy API routes are not part of the new public contract. Any temporary adapter must be read-only or call safe v1 services.
- Android and web clients must pass the same contract test suite for shared workflows.
