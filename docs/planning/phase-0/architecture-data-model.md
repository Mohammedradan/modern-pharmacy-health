# Architecture and Data Model — Phase 0

**Version:** 1.0  
**Status:** Draft for review

## 1. Deployment architecture

The initial deployment is a single local server serving one pharmacy.

```text
                   Optional Internet
                         |
              External integrations only
                         |
+------------------------------------------------+
|                Pharmacy LAN                    |
|                                                |
|  Browser clients          Android clients      |
|       |                         |              |
|       +----------- HTTP API -----+              |
|                         |                      |
|                 Node.js application            |
|                         |                      |
|                  Business services             |
|                         |                      |
|                    SQLite DB                   |
|                                                |
|             Local backup destination           |
+------------------------------------------------+
```

The local server is the sole authority for posted business transactions. Clients submit commands and display server-confirmed results. A client-side success message must never be shown before the server confirms the commit.

## 2. Application layers

1. **Presentation:** existing web UI and Android client.
2. **API:** authentication, request validation, authorization, idempotency.
3. **Application services:** sale, purchase, receipt, return, stock count, payment, order completion.
4. **Domain rules:** FEFO, unit conversion, pricing, credit policy, currency conversion, posting rules.
5. **Persistence:** SQLite repositories, transactions, migrations, audit logging.
6. **External adapters:** optional online services; core workflows must not depend on them.

Business rules belong on the server. The browser must not calculate authoritative stock balances, receivables, or posted totals.

## 3. SQLite operating rules

- Use one central database file on the server's local storage.
- Do not place the live SQLite database on a network share.
- Enable foreign keys for every connection.
- Use transactions for multi-record business operations.
- Configure a suitable busy timeout and evaluate WAL mode for the actual deployment.
- Keep transactions short; do not make network calls while holding a database write transaction.
- Use parameterized statements.
- Apply numbered schema migrations.
- Define and test backup/restore procedures.
- Do not assume multiple independent application processes can safely write without a deliberate concurrency strategy.

## 4. Monetary representation

Use integer minor units for amounts in each currency, with a currency definition specifying decimal precision. Avoid JavaScript/SQLite binary floating-point arithmetic for authoritative monetary calculations.

Each posted monetary document should preserve:
- Original amount in minor units.
- Original currency ID.
- Exchange-rate snapshot or immutable reference.
- Base-currency amount in minor units.
- Rounding policy/version where relevant.

The exchange-rate representation must be precise enough for the supported currencies and conversion direction. Define whether the stored rate means base units per foreign unit or foreign units per base unit; never leave direction implicit.

Historical records must retain the rate actually applied. Updating today's exchange rate must not rewrite past transactions.

The existing application's use of integer prices and division by 100 must be audited before migration. Determine the actual semantic meaning and update all readers/writers consistently; do not assume the existing convention is wrong without tracing it.

## 5. Inventory model

The inventory ledger is the auditable source of stock changes.

Recommended entities:
- `stock_locations`: logical storage locations within the pharmacy.
- `batches`: product batch and expiry identity.
- `stock_movements`: movement header and source reference.
- `stock_movement_items`: product/batch/location quantities and costs.
- `stock_reservations`: quantities held for orders.
- `stock_balances`: optional transactional projection/cache, reconciled against the ledger.

All stock quantities are stored in the product's base unit. Original entered unit and conversion factor are retained on document lines for traceability.

If a balance projection is used, update it in the same database transaction as the ledger movement. Provide a reconciliation job/test that recalculates balances from the ledger and detects drift.

Reservations are not physical issues. Available-to-promise quantity is derived from on-hand less active reservations, subject to the chosen policy. Converting a reservation to a sale must consume the reservation and post the issue exactly once.

## 6. Costing

Proposed default: moving weighted-average cost at product level, while retaining actual acquisition cost per batch and allocation traceability.

This choice requires explicit approval before accounting and profit reports are finalized. If selected, define treatment for purchase returns, supplier discounts, landed costs, negative stock (which should be prohibited), and cost corrections.

## 7. Proposed relational model

The following is a logical starting point, not final migration SQL.

### Identity and access
- `users`
- `roles`
- `permissions`
- `user_roles`
- `role_permissions`
- `user_sessions`
- `audit_logs`

### Catalog
- `categories`
- `manufacturers`
- `products`
- `units`
- `product_units`
- `product_barcodes`

### Inventory
- `stock_locations`
- `batches`
- `stock_movements`
- `stock_movement_items`
- `stock_reservations`
- `stock_counts`
- `stock_count_items`

### Purchasing
- `suppliers`
- `purchase_orders`
- `purchase_order_items`
- `goods_receipts`
- `goods_receipt_items`
- `supplier_invoices`
- `supplier_invoice_items`
- `purchase_returns`
- `purchase_return_items`

### Sales and customers
- `customers`
- `sales`
- `sale_items`
- `sale_item_batches`
- `sales_returns`
- `sales_return_items`
- `payments`
- `payment_allocations`

### Cash and currencies
- `currencies`
- `exchange_rates`
- `cash_accounts`
- `cash_sessions`
- `cash_transactions`
- `expenses`
- `expense_categories`

### Accounting
- `chart_of_accounts`
- `accounting_periods`
- `journal_entries`
- `journal_entry_lines`

### Online commerce
- `online_orders`
- `online_order_items`
- `order_status_history`
- `order_reservations`
- `delivery_tasks`
- `delivery_status_history`
- `prescriptions`
- `prescription_items`

## 8. Key relationship and constraint rules

- Product SKU is unique.
- Barcode uniqueness must be enforced according to an explicit global/per-product policy.
- A batch belongs to one product.
- A sale line may allocate across multiple batches.
- A posted sale has one unique idempotency key.
- A posted online order can link to at most one resulting sale.
- A stock movement references a source document or a documented manual reason.
- A payment allocation cannot exceed the unallocated payment amount or the document's remaining balance.
- Returns cannot exceed the returnable quantity on the source document.
- Posted journal entries must balance in base currency.
- Posted records are immutable except through explicit reversal/correction workflows.
- Historical unit conversion factors and prices are stored on transaction lines.

## 9. Suggested document state model

Common states:
- `draft`
- `pending_approval`
- `posted`
- `cancelled` (only where cancellation is permitted before posting)
- `reversed` (where a posted document has been corrected through a linked reversal)

Do not overload one status field to represent payment, delivery, and inventory state. These are separate dimensions.

## 10. API and idempotency

Every state-changing API endpoint must:
- Authenticate the caller.
- Authorize the exact action.
- Validate payload and business rules on the server.
- Accept an idempotency key for operations that may be retried.
- Commit related writes in one database transaction.
- Return a stable document identifier and committed status.
- Log security-relevant and business-critical actions.

A repeated request with the same idempotency key and same logical payload returns the original result. Reusing the key with a different payload must be rejected.

## 11. Security and LAN boundary

LAN access is not authentication. The system must still use user authentication and per-action authorization.

Restrict server binding and firewall exposure to intended interfaces. Protect sessions, validate origins/CSRF as appropriate to the chosen authentication mechanism, rate-limit login attempts, and avoid exposing database or backup files through static web routes.

HTTPS on the LAN should be evaluated for deployment, especially where credentials or sensitive customer data cross the network.

## 12. Backup and restore

Use a SQLite-supported consistent backup mechanism rather than copying a live database file blindly. Retain multiple generations, protect backups, and verify them.

A release candidate must demonstrate:
1. Successful backup during normal operation.
2. Integrity check of the backup.
3. Restore into a clean test environment.
4. Verification of key counts and sample balances.
5. Documented recovery time and recovery point expectations.
