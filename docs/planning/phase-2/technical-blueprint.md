# Phase 2 — Technical Blueprint and Implementation Contract

**Project:** Modern Pharmacy Health  
**Planning branch:** `planning/phase-2`  
**Baseline:** `audit/phase-1` (Phase 1 approved)  
**Date:** 2026-12-11  
**Status:** Planning specification — no application implementation included

## 1. Purpose and scope

This document converts the approved Phase 0 requirements and Phase 1 audit into an implementation contract for Phase 2.

Phase 2 builds a new pharmacy operations core and clean database while reusing selected customer-facing experiences from the legacy application. It does not migrate legacy demo data and does not extend the legacy direct-stock/order implementation.

### In scope

- New SQLite schema and controlled migrations.
- Central LAN server as the source of truth.
- Multi-branch-aware data and authorization, with one default branch enabled in v1.
- Shared product catalog, units, barcodes, branch pricing.
- Suppliers, purchasing, receiving, batches, stock ledger, FEFO, expiry and quarantine.
- POS sales, invoices, reservations, online orders, fulfillment and delivery.
- Returns, payment methods, cashboxes/shifts, customer credit.
- Multi-currency transaction snapshots, FX settlement and double-entry posting foundation.
- Append-only application audit events.
- Three-layer backup design and verified restore drills.
- Versioned API and coordinated web/Android clients.
- Automated domain, integration, security, concurrency and recovery tests.

### Explicitly deferred

- AI health assistant, local model runtime and AI-generated support drafts.
- Advanced accounting screens and advanced financial reporting.
- Forecasting and advanced analytics.
- Public multi-branch switching UI.
- External payment gateway integrations unless separately approved.
- Migration of legacy demo users, orders, products, or stock balances.

Basic support tickets/manual staff replies and the existing storefront/delivery user experience remain candidates for reuse.

## 2. Architectural principles

1. **Server-authoritative:** the central local Node.js server owns business state. Browser and Android clients do not maintain independent authoritative databases.
2. **LAN-first:** core operations work when external internet is unavailable, provided the local server and LAN are available.
3. **One transaction boundary:** each business command validates and commits all related ledger/document effects atomically.
4. **Ledger before balance:** stock, customer credit, cash, and accounting balances are derived from immutable posted movements or maintained projections reconciled against those movements. Ordinary APIs never set balances directly.
5. **Explicit lifecycle separation:** order, reservation, sale, issue, delivery, payment, and accounting posting are different records/states with explicit links.
6. **Branch-aware from day one:** operational records are branch-scoped; shared catalog and global identities remain shared where specified.
7. **Exact arithmetic:** no binary floating-point for authoritative quantities, prices, costs, FX, or accounting.
8. **Idempotent commands:** client retries cannot duplicate a sale, payment, reservation conversion, receipt, or stock movement.
9. **Auditable privileged actions:** sensitive state changes require actor, reason, source reference, timestamp and audit event.
10. **Fail closed:** missing branch scope, permission, stock allocation, currency rate, or required reference causes rejection rather than a silent fallback.

## 3. Runtime topology

### 3.1 Deployment model

- One local server hosts the API, static web client, and SQLite database.
- Desktop/mobile browsers and Android WebView connect over the trusted LAN.
- SQLite is the authoritative store; clients receive success only after the server transaction commits.
- Internet-dependent features (external order intake, cloud backup transfer, remote notifications, optional future AI) are queued or marked unavailable when the external connection is down.
- Local POS, receiving, inventory, payment recording and local customer workflows continue while the server/LAN are healthy.

### 3.2 Logical modules

The initial modular-monolith boundary is preferred over premature microservices:

| Module | Owns |
|---|---|
| Platform | configuration, migrations, health, logging, error handling, API versioning |
| Identity & access | users, credentials, sessions, roles, permissions, branch memberships |
| Branches | branch setup, default branch, branch status |
| Catalog | products, categories, barcodes, product classes, units and conversion definitions |
| Pricing | base prices, branch overrides, price history |
| Purchasing | suppliers, purchase documents, receipts, supplier returns, landed costs |
| Inventory | stock locations, batches, movements, allocations, counts, quarantine, expiry |
| Reservations & orders | online orders, reservation holds, TTL, review and cancellation |
| POS & sales | sales, invoices, sale lines, issue allocations, voids |
| Fulfillment | picking, dispatch, courier assignment, delivery confirmation |
| Payments & cash | payment methods, payments, cashboxes, shifts, cash movements |
| Customers & credit | customer ledger, credit limits, settlements |
| Currency & accounting | currencies, FX snapshots, accounts, journal entries and lines |
| Returns | sale returns, purchase returns, inspection and disposition |
| Audit | append-only audit events and sensitive-action reasons |
| Backup & recovery | consistent backup, retention, external copy queue, restore verification |
| Support | basic tickets and manual replies; isolated from core posting logic |

Modules should expose application services/use cases. HTTP handlers validate/authorize/translate requests and call services; they must not embed domain posting logic or issue ad-hoc balance updates.

## 4. Data ownership and branch boundaries

### 4.1 Shared/global entities

- `users` (identity only)
- `products`, `categories`, `units`, `unit_conversions`, `barcodes`
- `currencies`, global configuration and permission definitions
- `suppliers` and customers may be global identities/contact records, while their branch relationships and financial accounts are scoped as designed.

### 4.2 Branch-scoped entities

- `branch_users`, `branch_products`, `branch_prices`
- `stock_locations`, `batches`, `stock_movements`, inventory counts and allocations
- purchase documents/receipts and supplier returns
- reservations, local orders, sales, invoices and fulfillment
- cashboxes, shifts, cash movements and payment allocations
- customer credit ledger/accounting postings where the operation belongs to a branch
- branch-scoped audit context and operational settings

Every branch-owned record must carry a branch reference, and service authorization must verify that the actor is permitted for that branch. Foreign keys/unique constraints should include branch identity where needed to prevent accidental cross-branch references.

### 4.3 v1 behavior

- Create one default branch during initial setup.
- The UI does not expose branch switching/branch administration in v1.
- Every operational command resolves an explicit server-side active/default branch; it must not trust an arbitrary branch ID supplied by an unprivileged client.
- Branch creation and switching can be enabled later without redesigning the operational tables.

## 5. Core data model — conceptual inventory

This is a logical model, not final SQL. Detailed column types, constraints and indexes must be reviewed in the schema design task before implementation.

| Domain | Main entities |
|---|---|
| Platform | `schema_migrations`, `app_settings`, `idempotency_keys` |
| Identity | `users`, `credentials`, `sessions`, `roles`, `permissions`, `role_permissions`, `user_roles`, `branch_users` |
| Branches | `branches`, `branch_settings` |
| Catalog | `products`, `categories`, `units`, `product_units`, `unit_conversions`, `barcodes`, `product_tracking_policies` |
| Pricing | `product_prices`, `branch_prices`, `price_changes` |
| Suppliers/purchasing | `suppliers`, `purchase_documents`, `purchase_lines`, `goods_receipts`, `goods_receipt_lines`, `supplier_returns` |
| Inventory | `stock_locations`, `batches`, `stock_movements`, `stock_movement_lines`, `stock_reservations`, `batch_allocations`, `stock_counts`, `stock_count_lines`, `quarantine_records` |
| Orders/reservations | `orders`, `order_lines`, `reservations`, `reservation_lines`, `order_events` |
| POS/sales | `sales`, `sale_lines`, `sale_issues`, `sale_issue_lines`, `invoices`, `invoice_lines`, `sale_voids` |
| Fulfillment | `fulfillments`, `fulfillment_lines`, `courier_assignments`, `delivery_events` |
| Payments/cash | `payment_methods`, `payments`, `payment_allocations`, `cashboxes`, `cash_shifts`, `cash_movements` |
| Customer credit | `customer_accounts`, `customer_ledger_entries`, `credit_limit_overrides`, `customer_settlements` |
| Currency/accounting | `currencies`, `exchange_rates`, `accounts`, `journal_entries`, `journal_lines`, `accounting_periods` |
| Returns | `sale_returns`, `sale_return_lines`, `purchase_returns`, `purchase_return_lines`, `return_inspections` |
| Audit | `audit_logs` |
| Backup | `backup_runs`, `backup_artifacts`, `restore_drills` |
| Support | `support_tickets`, `support_replies` |

Avoid creating every listed table in one unreviewed migration. Build and test schema slices in dependency order.

## 6. Quantity, unit and batch rules

- Store stock quantities as integers in the product's smallest stock unit.
- Product packaging and sale units use explicit conversion ratios represented as integer numerator/denominator; reject conversions that cannot be represented exactly under the product's unit policy.
- Never use JavaScript floating-point as the authoritative quantity representation.
- Preserve both the entered transaction unit/quantity and normalized smallest-unit quantity on document lines.
- Medicine products require batch and expiry tracking. Other product classes may opt out only through explicit tracking policy.
- FEFO chooses the earliest eligible expiry date; expired, blocked, recalled, quarantined or otherwise ineligible batches cannot be allocated.
- A batch retains source receipt, original purchase cost, expiry, supplier lot reference and relevant provenance.
- No negative on-hand stock and no negative available-to-promise.
- A reservation is an allocation/hold, not a physical stock movement.
- Physical issue is a stock movement and occurs once, linked to the sale/fulfillment source.
- Returns enter quarantine by default and become sellable only after an authorized inspection/disposition.

### Mandatory unit acceptance example

Receive 10 cartons × 10 strips × 10 tablets = 1000 tablets. Sell 2 strips + 1 tablet = 21 tablets. Expected remaining stock = 979 tablets. The sale document must preserve the cashier-entered quantities (2 strips and 1 tablet), with normalized quantity retained for stock accounting.

## 7. Costing and monetary arithmetic

### 7.1 Inventory valuation

Adopt the approved Phase 0 D-01 policy: moving weighted average per product and branch, while retaining original batch purchase cost.

- Purchase receipt adds quantity and eligible landed cost to the branch moving average.
- Supplier return removes quantity at the original batch/purchase cost and recalculates the average over remaining stock.
- Later discounts, credit notes and cost corrections are explicit adjustment records linked to their source document.
- Direct freight/landed costs are allocated proportionally across receipt lines when reliably attributable; otherwise they are operating expenses.
- Inventory valuation must be reproducible from posted movements and costing events.

### 7.2 Currency and precision

- Store currency amounts as integer minor units where currency rules permit, with currency code and explicit scale.
- Store inventory unit cost using the Phase 0 fixed scale of six decimal places in the base currency representation.
- Keep the original transaction currency, amount, FX rate, rate timestamp/source and base-currency equivalent as immutable transaction snapshots.
- Never recalculate historical documents using today's exchange rate.
- Round intermediate calculations to six decimal places using round-half-to-even.
- Round document totals to the currency's minor unit using half-even.
- Allocate rounding remainders deterministically so line totals equal document totals.
- FX settlement differences are posted explicitly as gain/loss; do not overwrite the original transaction valuation.
- Payment method and currency remain independent dimensions.

The legacy database's integer-hundredths YER convention is legacy-only. It is not the new schema's universal monetary model.

## 8. Stock, reservation, sale and order lifecycles

### 8.1 Purchase receipt

Draft purchase → approve → receive against supplier document → create batches → post stock receipt movements → update moving average cost → post accounting effects. Receiving and posting must be atomic or use a controlled draft/posted workflow with no partially posted state.

### 8.2 Online order and reservation

Submitted order → review/price confirmation where required → server checks availability → create reservation with expiry/TTL → accept/confirm → prepare fulfillment → convert reservation to sale/issue once → delivery lifecycle.

- Order submission alone creates no sale, revenue, payment or physical stock issue.
- Reservation reduces available-to-promise, not on-hand quantity.
- Reservation expiry/release restores availability once.
- If a local sale consumes the stock before a delayed external order is reconciled, the local committed sale is not displaced; the external order is revalidated and offered partial/alternative/cancellation.
- A stale external order must never force negative stock.
- Reservation-to-sale conversion is a single idempotent command and transaction.

### 8.3 POS sale

Open cart → validate branch/customer/pricing → allocate eligible batches FEFO → calculate totals/tax/discount → commit sale and invoice → post issue movement and payment/receivable entries atomically according to tender/credit policy.

- A failed command leaves no partial sale, issue, payment or journal.
- Retrying the same idempotency key returns the original result.
- A distinct deliberate sale requires a distinct key.
- Credit sale is allowed only for registered customers and within limit, unless a permitted manager override records reason and audit event.
- Walk-in customer credit is disabled by default.

### 8.4 Returns

- Sale return must reference original sale lines and cannot exceed remaining returnable quantity.
- Returned goods enter quarantine, not sellable stock.
- Credit note preserves original sale valuation.
- Cash refund is a separate settlement at the actual refund currency/rate.
- Supplier returns reference original purchase/batch and use original batch cost for inventory reduction.

## 9. Accounting and payment boundaries

- Establish chart of accounts, journal headers and journal lines in the core, even if advanced accounting UI is deferred.
- Every posted journal must balance: total debits = total credits in the journal's accounting currency.
- Sales, cost of goods sold, inventory, payments, receivables, payables, returns, FX differences and cash movements post through explicit domain events/services.
- Payment methods are configurable (cash, bank transfer, e-wallet, card when available) and are independent from currency.
- Each branch owns its cashboxes and shifts.
- A payment is a separate record from an order and is allocated to a sale/invoice/settlement.
- Do not recognize revenue merely because an order is accepted, reserved or delivered; revenue recognition follows the configured sale/posting policy.
- Cash shift opening/closing and variances require audited cash movements.

Tax, controlled-medicine and prescription requirements remain configurable until authoritative local requirements are verified. Do not claim legal compliance without that review.

## 10. API and client compatibility

- Publish a versioned API under `/api/v1`.
- Keep endpoint handlers thin and route all state changes through domain application services.
- Use consistent error shape, validation, pagination and authorization behavior.
- Mutating commands accept an idempotency key and return stable resource identifiers/status.
- Never accept a client-provided stock balance, cost balance, cash balance, or account balance as a write command.
- The web client and Android WebView consume the same API contract.
- Generate/maintain an API contract document and integration tests; a change to request/response semantics requires coordinated frontend and Android verification.
- Legacy endpoints may be temporarily read-only adapters during development, but must not preserve unsafe direct-stock behavior.
- Customer prescription images require authenticated, authorized access and a documented retention policy.

## 11. SQLite transaction and concurrency policy

- Enable and verify foreign-key enforcement on every connection.
- Use WAL mode where appropriate for the single-server LAN workload, and configure a bounded busy timeout.
- Keep write transactions short; use `BEGIN IMMEDIATE` for critical multi-step write commands where it prevents competing writers from invalidating stock checks.
- Within one transaction: validate current state, verify permissions/branch, allocate stock, insert documents, append movements, update projections, post payments/journals, append audit event, record idempotency result, commit.
- On any failure, rollback the entire command.
- Do not hold a SQLite write transaction while waiting for user input, external HTTP calls, AI, cloud backup, or device interaction.
- Add unique constraints for idempotency keys and source-event posting to prevent duplicate ledger effects.
- Use foreign keys, CHECK constraints and unique indexes as a second line of defense, not as a replacement for service authorization.
- Reconciliation jobs compare stock projections, customer/cash balances and journal balances to their ledgers and report discrepancies; they do not silently rewrite history.

## 12. Audit, backup and recovery

### 12.1 Audit

Application audit log is append-only through normal APIs. Events include actor, timestamp, branch, action, entity, entity ID, before/after diff, reason, request/correlation ID and source document. Sensitive events include price changes, discount overrides, stock adjustments, batch changes, permissions, voids, returns, credit overrides, payment changes and controlled-product actions.

A hash chain can aid tamper detection but is not described as protection against a privileged database administrator rewriting both records and hashes.

### 12.2 Backup

Three layers:
1. Consistent local SQLite backup at least every 15 minutes to a separate path.
2. Versioned copy to a physically separate storage device with retention generations.
3. Encrypted off-device/cloud copy queued for upload when internet is available.

Targets: RPO 15 minutes and RTO two hours. These are engineering targets, not guarantees until tested on representative hardware.

Use SQLite's supported consistent backup mechanism; never copy a live database file blindly. Monitor last successful backup, upload queue, failures, free space and encryption-key availability.

### 12.3 Restore proof

A restore drill must restore to a clean environment and verify:
- SQLite integrity;
- foreign-key integrity;
- schema/migration version;
- representative record counts and document references;
- stock ledger/projection reconciliation;
- balanced journal entries;
- successful application startup and core read/write smoke tests.

## 13. Security and operational controls

- Separate development/demo and production configuration.
- Demo login and seeded demo credentials are disabled in production.
- Passwords use a modern password hash; sessions are revocable and securely cookie-bound.
- Production transport uses HTTPS; LAN trust/enrollment and certificate strategy are defined before release.
- Apply rate limits and abuse controls to login and sensitive endpoints.
- Enforce authorization on the server for every resource and branch; UI hiding is not security.
- Validate uploads by size, MIME/content, extension and storage location; keep prescription files outside public static paths.
- Apply CSRF protection to cookie-authenticated mutation endpoints, plus origin checks and secure cookie attributes appropriate to deployment.
- Do not log passwords, session tokens, prescription contents or unnecessary personal health data.
- Privileged overrides require explicit permission, reason and audit event.
- Keep AI endpoints and model startup outside v1 production surface.

## 14. Test strategy and release gates

### Test layers

1. Domain unit tests: quantity conversion, FEFO, weighted average, money rounding, FX and lifecycle transitions.
2. Database tests: constraints, migrations, foreign keys, rollback and append-only behavior.
3. API integration: auth, permissions, branch isolation, validation and idempotency.
4. Concurrency tests: two terminals competing for the same stock, reservation expiry versus sale, duplicate payment/issue requests.
5. Client contract tests: web and Android API compatibility, login/session, prescription upload, reconnect behavior.
6. Operational tests: internet loss with LAN functioning, server restart, backup scheduling, restore drills.
7. Security tests: cross-branch access, role escalation, CSRF, upload access, demo endpoint exposure, brute-force controls.

### Mandatory acceptance gates

- Unit conversion: 10 × 10 × 10 = 1000; sell 2 strips + 1 tablet = 21; balance 979; original entered units preserved.
- Reservation is not physical issue and not revenue.
- Reservation conversion is atomic/idempotent; retry cannot double-sell or double-deduct.
- Expired/blocked/quarantined batches cannot be sold; FEFO applies.
- No negative stock and no direct balance-write endpoint.
- Cross-branch access is denied unless explicitly permitted.
- External internet loss does not stop local LAN POS while local server/network are healthy.
- Stale external orders reconcile without displacing committed local sales or creating negative stock.
- Every posted journal balances; payment and currency dimensions remain independent.
- Restore drill passes all integrity and reconciliation checks.

No milestone is considered complete solely because screens exist; its exit gate requires automated tests and documented evidence.

## 15. Implementation milestones

| Milestone | Scope | Exit criteria |
|---:|---|---|
| M0 | Detailed schema/API design | Reviewed ERD, data dictionary, API contracts, migration plan, transaction invariants |
| M1 | Platform foundation | Clean startup, migrations, config separation, logging, health endpoints, test runner |
| M2 | Identity/branch/audit | Permission matrix, default branch, branch-scoped authorization, audit tests |
| M3 | Catalog/units/pricing | Shared catalog, unit conversions, price precision and tests |
| M4 | Purchasing/receiving/costing | Supplier documents, batch receipts, landed costs, weighted-average tests |
| M5 | Inventory ledger | FEFO, movements, quarantine, counts, reconciliation and no-negative-stock tests |
| M6 | POS/sales/payments | Atomic sale/issue, invoices, idempotency, payment and cash-shift foundation |
| M7 | Orders/reservations/fulfillment | TTL, release, atomic conversion, delivery workflow and stale-order reconciliation |
| M8 | Returns/credit/FX/accounting | Linked returns, credit controls, FX snapshots, balanced journals |
| M9 | Web/Android integration | Reused UX on new API; client contract and LAN tests |
| M10 | Backup/security/release | Three-layer backup, restore drills, security and full acceptance suite |

Recommended dependency order: M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8 → M9 → M10. Some UI design can proceed in parallel, but it must not invent domain rules ahead of the services/contracts.

## 16. Immediate next task

Before application coding, complete **M0** as a reviewable package:

1. Entity relationship diagram and table-by-table data dictionary.
2. Exact monetary/quantity SQL representation and constraints.
3. Permission matrix by role and branch.
4. API route/request/response/error contract.
5. State-transition diagrams for purchase receipt, reservation, sale, issue, delivery, payment and returns.
6. Transaction/idempotency matrix for every posting command.
7. Migration/bootstrap and development-reset policy.
8. Test matrix mapped to Phase 0 acceptance criteria.

Only after M0 is reviewed and approved should implementation begin on a dedicated implementation branch (for example, `implementation/phase-2`). This planning branch remains documentation-only.

## 17. Git and verification boundary

- This file is planning documentation on `planning/phase-2`.
- It is based on the approved Phase 0 decisions and Phase 1 source audit.
- No application source, schema, APK, or local database was changed.
- No runtime, build, security, or restore test is claimed.
