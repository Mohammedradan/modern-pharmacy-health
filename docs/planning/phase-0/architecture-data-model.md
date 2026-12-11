# Architecture and Data Model — Phase 0

**Version:** 1.1  
**Status:** Approved planning baseline  
**Target branch:** `planning/phase-0`

## 1. Deployment architecture

The first release operates one default pharmacy branch, while the database and service layer are branch-aware from the beginning. Branch administration and branch switching remain hidden from the release-one interface.

```text
                   Optional Internet
          encrypted backup / external integrations
                         |
+--------------------------------------------------+
|                    Pharmacy LAN                  |
|                                                  |
|  Browser clients             Android clients     |
|       |                            |             |
|       +------------ HTTP API -------+             |
|                         |                        |
|                 Node.js application              |
|                         |                        |
|            branch-aware business services        |
|                         |                        |
|                      SQLite DB                   |
|                         |                        |
|              local backup destination            |
+--------------------------------------------------+
       |                         |
 separate physical backup   encrypted cloud copy
       device (local)        when Internet permits
```

The local server is the sole authority for posted business transactions. Clients submit commands and display server-confirmed results. A client-side success message must never be shown before the server confirms the commit. The live SQLite database remains on the server's local storage, not a network share.

Core LAN workflows continue during external Internet outages while the local server and LAN remain available. External services are asynchronous integrations and must not become dependencies for local sales, purchasing, inventory, or cash operations.

## 2. Application layers

1. **Presentation:** existing web UI and Android client.
2. **API:** authentication, request validation, authorization, idempotency, and branch context.
3. **Application services:** sale, purchase, receipt, return, stock count, payment, order reservation/completion, and backup operations.
4. **Domain rules:** FEFO, unit conversion, costing, pricing, credit policy, currency conversion, branch scope, and posting rules.
5. **Persistence:** SQLite repositories, transactions, migrations, constraints, and append-only audit logging.
6. **External adapters:** optional online services, encrypted cloud backup, notifications, and hosted AI/payment integrations.

Business rules belong on the server. The browser must not calculate authoritative stock balances, receivables, cost of goods sold, or posted totals.

## 3. SQLite operating rules

- Use one central database file on the server's local storage.
- Do not place the live SQLite database on a network share.
- Enable foreign keys for every connection.
- Use transactions for multi-record business operations.
- Configure a suitable busy timeout and evaluate WAL mode for the actual deployment.
- Keep transactions short; do not make network calls while holding a database write transaction.
- Use parameterized statements.
- Apply numbered schema migrations and test upgrades from a clean database.
- Do not assume multiple independent application processes can safely write without a deliberate concurrency strategy.
- Enforce branch ownership and authorization in service/repository boundaries, not only in UI filters.

## 4. Monetary and cost representation

### 4.1 Posted monetary amounts

Use integer minor units for invoice, payment, tax/fee, and other posted monetary totals in each currency. Each currency definition specifies its minor-unit precision. Avoid binary floating-point arithmetic for authoritative monetary calculations.

Every posted monetary document/payment preserves:
- Original amount in minor units and original currency ID.
- Immutable exchange-rate snapshot or immutable reference, including direction and effective timestamp.
- Base-currency amount in base-currency minor units.
- Rounding policy/version where relevant.
- The transaction date and posting date where they differ.

Historical documents are never recalculated using today's rate. A receivable retains its original currency and amount; each settlement records its own actual currency, applied rate, base equivalent, and realized FX gain/loss.

### 4.2 Inventory unit cost precision

A product's smallest stock unit can have a cost smaller than one currency minor unit. Therefore, inventory unit costs and weighted-average calculations must not be stored only as currency minor-unit integers.

Store authoritative unit costs as scaled integers with a fixed scale of **6 decimal places** (10^6 units per currency major unit), together with the currency ID and documented scale. Do not use floating-point columns or JavaScript floating-point arithmetic for these calculations. Conversions between purchase units and base stock units must use exact integer/rational arithmetic where possible.

Rounding policy:
- Intermediate unit-cost calculations are rounded to 6 decimal places using round-half-to-even.
- Posted monetary totals and final financial allocations are rounded to the currency's minor unit using round-half-to-even.
- Any residual minor-unit difference when allocating a rounded document total across lines is assigned deterministically (largest fractional remainder, then stable line ID tie-break) so allocated lines reconcile exactly to the document total.
- Preserve source quantities, source unit price, conversion factor, unrounded calculation inputs where needed, and the applied rounding policy for auditability.

The existing application's use of integer prices and division by 100 must be audited before migration. Determine actual semantics by tracing every reader/writer; do not assume the existing convention is wrong without evidence.

## 5. Inventory model

The inventory movement ledger is the auditable source of physical stock changes. A reservation is a commitment against available stock, not a physical issue and not a sale.

Recommended entities:
- `stock_locations`: logical storage locations belonging to a branch.
- `batches`: product batch and expiry identity, scoped to a branch/location as appropriate.
- `stock_movements`: immutable physical movement header and source reference.
- `stock_movement_items`: product/batch/location quantities and unit costs.
- `stock_reservations` and `stock_reservation_items`: active holds against eligible stock, with expiry and lifecycle.
- `stock_balances`: optional transactional projection/cache, reconciled against the movement ledger.

All stock quantities are stored as integers in the product's smallest configured stock unit. Original entered unit, quantity, and exact conversion factor are retained on document lines. A product that does not permit splitting cannot be sold in a fractional unit.

FEFO is applied by the server at allocation time. Expired, recalled, blocked, or otherwise ineligible batches are excluded. The sale records the actual batch allocations. Expiry and batch requirements are configured by product/category policy; medicines require batch/expiry tracking, while other product categories may have an approved exception.

If a balance projection is used, update it in the same database transaction as the corresponding physical ledger movement. Provide reconciliation that recalculates balances from the ledger and detects drift. Never directly edit an on-hand balance as an ordinary business operation; all changes require a source movement or approved, reasoned adjustment.

Available-to-promise is calculated from eligible on-hand stock less active reservations. Reservation creation/release changes reserved availability only; it must not create a sale issue or revenue. Converting a reservation to a sale atomically consumes the reservation and posts the physical issue exactly once.

## 6. Costing policy — D-01 approved

Use **moving weighted-average cost per product and branch**, while retaining actual acquisition cost by batch and traceable batch allocations.

- Purchase receipt increases on-hand quantity and recalculates the moving average.
- Purchase returns remove quantity at the original receipt/batch acquisition cost, not at today's average. Recalculate the weighted average for the remaining stock after the return.
- Negative stock is prohibited. A transaction that would create negative stock is rejected.
- Freight, transport, and other directly attributable landed costs are distributed proportionally across eligible purchase lines when they can be reliably allocated.
- Costs that cannot reasonably be allocated to inventory are recorded as operating expenses, not silently added to product cost.
- Supplier discounts, credit notes, post-receipt cost corrections, and purchase return variances must have explicit linked adjustment records and deterministic recalculation rules.
- Maintain branch-specific costing pools; stock transfers, if enabled in a later release, must transfer quantity and carrying cost without creating profit merely by moving stock between branches.

## 7. Branch-aware data model

The data model is multi-branch from day one, although release one creates one default active branch and hides multi-branch administration in the UI.

### 7.1 Branch scope rules

| Data group | Scope and rule |
|---|---|
| Product catalog, categories, manufacturers, units, global barcodes | Global/shared |
| Users, roles, permissions | Global identity; branch access through explicit assignments |
| Stock locations, batches, stock movements, reservations, balances/counts | Branch-scoped |
| Sales, returns, purchases, receipts, supplier invoices | Branch-scoped |
| Cash accounts, cashier sessions, cash transactions | Branch-scoped |
| Expenses and accounting postings | Branch-scoped or explicitly defined financial scope |
| Customers and suppliers | Shared records; balances and transactions remain branch-scoped |
| Default settings | Global; branch overrides only where explicitly supported |
| Sale prices | Global defaults with optional branch-specific overrides |

Do not add `branch_id` mechanically to every table. Add it to branch-owned operational records and enforce composite foreign-key/unique constraints where needed to prevent cross-branch references.

### 7.2 Core branch entities

- `branches`: branch identity, code, name, status, address, and default-branch flag.
- `branch_users`: user-to-branch assignment and branch-specific role/scope where applicable.
- `branch_products`: branch availability, local reorder settings, and branch-specific product activation.
- `branch_prices`: optional branch-specific price overrides with effective dates.
- `stock_locations`: storage locations belonging to a branch.

Every branch-scoped transaction stores its branch ID at creation and retains it permanently. API requests must derive/validate branch context against the authenticated user's assignments. In release one, the default branch is selected automatically and no branch-management controls are exposed.

## 8. Proposed relational model

This is a logical starting point, not final migration SQL.

### Identity, access, and branches
- `users`, `roles`, `permissions`, `user_roles`, `role_permissions`, `user_sessions`
- `branches`, `branch_users`, `branch_products`, `branch_prices`
- `audit_logs`

### Catalog
- `categories`, `manufacturers`, `products`, `units`, `product_units`, `product_barcodes`

### Inventory
- `stock_locations`, `batches`, `stock_movements`, `stock_movement_items`
- `stock_reservations`, `stock_reservation_items`
- `stock_counts`, `stock_count_items`, optional `stock_balances`

### Purchasing
- `suppliers`, `purchase_orders`, `purchase_order_items`, `goods_receipts`, `goods_receipt_items`
- `supplier_invoices`, `supplier_invoice_items`, `purchase_returns`, `purchase_return_items`
- linked landed-cost allocation records and supplier credit notes as required by implementation

### Sales and customers
- `customers`, `sales`, `sale_items`, `sale_item_batches`
- `sales_returns`, `sales_return_items`, `payments`, `payment_allocations`

### Cash and currencies
- `currencies`, `exchange_rates`, `cash_accounts`, `cash_sessions`, `cash_transactions`
- `expenses`, `expense_categories`, configurable `payment_methods`

### Accounting
- `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines`

### Online commerce and prescriptions
- `online_orders`, `online_order_items`, `order_status_history`
- `order_reservations` or a shared reservation reference, `delivery_tasks`, `delivery_status_history`
- `prescriptions`, `prescription_items`

## 9. Audit trail and record immutability

`audit_logs` is append-only at the application/service layer. Normal application roles and business APIs must not update or delete audit records. Each entry includes actor, timestamp, action, entity type/ID, branch context where applicable, previous/new values or a safe structured diff, reason, and source document/request correlation ID.

Audit at minimum:
- Product and sale price changes.
- Exceptional discounts and overrides.
- User, role, permission, and branch-access changes.
- Batch status, expiry, stock count, adjustment, damage, and write-off actions.
- Posted document cancellation/reversal and payment/refund actions.
- Controlled-product dispensing and prescription linkage where applicable under verified local policy.

Consider a hash chain and periodic audit exports to a separately protected destination as tamper-evidence controls. A hash chain alone does not prevent a database administrator from rewriting both data and hashes; external protected copies strengthen detection. Controlled-product categories and prescription rules must remain configurable until local regulatory requirements are verified.

## 10. Relationship and constraint rules

- Product SKU is unique; barcode uniqueness follows a documented policy.
- A batch belongs to one product and one branch/location context.
- A sale line may allocate across multiple eligible batches.
- A posted sale has a unique idempotency key.
- A posted online order links to at most one resulting sale.
- A stock movement references a source document or a documented approved adjustment reason.
- Reservation quantity cannot exceed eligible unreserved stock at commit time.
- A payment allocation cannot exceed the unallocated payment or document balance.
- Returns cannot exceed returnable quantity on the source document.
- Posted journal entries balance in base currency.
- Posted records are corrected through linked reversal/correction workflows, never silent edits.
- Historical unit conversion factors, unit labels, prices, costs, and applied exchange rates are retained on transaction lines.
- Branch-scoped documents cannot reference stock, cash, or operational records belonging to another branch.

## 11. Document states and idempotency

Common states: `draft`, `pending_approval`, `posted`, `cancelled` (only before posting where permitted), and `reversed` (through a linked reversal).

Payment, delivery, reservation, and inventory states are separate dimensions; do not overload one status field.

Every state-changing API endpoint must authenticate, authorize, validate, accept an idempotency key for retryable operations, commit related writes atomically, return a stable committed document identifier, and log critical actions. Repeating the same key and logical payload returns the original result; reusing it with a different payload is rejected.

## 12. Online order and connectivity conflict policy

When Internet is available, external orders are received by the local server and availability is confirmed/reserved there. The local server is the authority for reservation acceptance.

When external Internet is unavailable:
- Local POS and LAN workflows continue.
- External storefronts cannot be promised real-time stock or guaranteed reservation acceptance.
- Incoming delayed orders are marked pending external reconciliation, not automatically treated as confirmed reservations.
- On reconnection, the server revalidates each delayed order against current stock and active reservations.
- If a local completed sale has consumed the stock, do not create negative stock or silently displace the sale. Flag the conflict for staff review, offer a substitute/partial fulfillment, or cancel and notify the customer.
- Reservation TTL is configurable. Expiration releases an active reservation exactly once and is auditable.

An order/reservation is not a sale, does not recognize revenue, and does not create a physical stock issue. Completing an order creates or links exactly one sale and converts the reservation to issue atomically, avoiding double deduction.

## 13. Security and LAN boundary

LAN access is not authentication. Use user authentication and per-action authorization. Restrict server binding/firewall exposure to intended interfaces; protect sessions; validate origins/CSRF as appropriate; rate-limit login; and never expose database or backup files through static routes. Evaluate HTTPS on the LAN, especially where credentials or sensitive customer data cross the network.

## 14. Backup and recovery targets — D-08 approved

Three backup layers are required:
1. **Local automated backup:** consistent SQLite backup to a separate backup destination, scheduled at least every 15 minutes.
2. **Separate physical copy:** protected copy on a physically separate storage device, with retention generations and monitored success.
3. **Encrypted off-site/cloud copy:** encrypted before transfer, uploaded when Internet is available, with retry/queue behavior and retention generations.

Targets:
- **RPO:** 15 minutes for the local/separate-device backup path under healthy backup-device conditions.
- **RTO:** restore core service within 2 hours in a tested recovery scenario.

These are engineering targets, not guarantees until demonstrated on representative hardware. Cloud copies may lag during Internet outages and do not replace the local backup path.

Use SQLite's consistent backup mechanism rather than copying a live database blindly. Protect encryption keys separately from backup files. Monitor backup age/failures and storage capacity. Test restore periodically into a clean environment, run integrity checks, verify schema/migrations, relationships, document counts, and sample stock/cash/customer balances, and record measured RPO/RTO. A backup is not accepted as successful merely because a file exists.
