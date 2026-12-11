# Product Requirements — Modern Pharmacy Health

**Version:** 1.0  
**Status:** Draft for review  
**Release target:** Single-pharmacy LAN deployment

## 1. Product vision

Provide a reliable Arabic-first pharmacy management system covering products, batch-aware inventory, purchasing, point of sale, customers, cash operations, reporting, and the existing online-order and support capabilities.

Accuracy, traceability, and recoverability take priority over shortcuts that could create incorrect stock or financial balances.

## 2. Approved deployment decisions

### 2.1 Single pharmacy initially

- The first release operates one pharmacy at one operational site.
- Multi-branch workflows are out of scope for the first release.
- Data structures should avoid assumptions that make future branch support require a complete redesign.
- Branch selection and inter-branch transfers are not required in the initial user interface.

### 2.2 LAN-first operation

- One local server hosts the application logic and the central database.
- Browser and Android clients communicate with that server over the local network.
- Core sales, purchasing, inventory, customer, and cash workflows must work without external internet access.
- External services (cloud synchronization, external notifications, hosted AI services, and online payment providers) are optional and may require internet.
- Client devices are not independent transaction authorities and must not create separate stock ledgers for later uncontrolled merging.
- If the local server or LAN is unavailable, clients must clearly report that transactions cannot be committed.

### 2.3 Flexible currencies

- An administrator configures the base currency during setup.
- Additional currencies can be enabled.
- Exchange rates are effective-dated and retained historically.
- Transactions preserve the original amount and currency, plus the base-currency equivalent used at posting.
- Historical documents are not silently recalculated using today's exchange rate.
- Cross-currency settlement is permitted only under an explicit policy and records the rate and rounding used.

## 3. Users and authorization

Initial role templates:

- System administrator
- Pharmacy manager
- Pharmacist
- Inventory clerk
- Cashier
- Purchasing officer
- Accountant
- Online-order operator / delivery operator

Authorization must be enforced on the server, not only by hiding interface controls. Roles are collections of granular permissions. Users may hold more than one role.

Examples of permission keys:

- `products.read`, `products.create`, `products.update`
- `inventory.read`, `inventory.count.create`, `inventory.adjust.approve`
- `purchases.create`, `purchases.approve`, `receipts.approve`
- `sales.create`, `sales.discount.override`, `sales.void`
- `payments.receive`, `cash_sessions.close`
- `reports.financial.read`, `users.manage`, `settings.manage`

Sensitive actions require a reason where appropriate and are written to the audit log. Users cannot grant themselves permissions.

## 4. Functional requirements

### FR-01 — Products and catalog

The system shall maintain products with an internal SKU, Arabic display name, optional scientific and alternate names, category, manufacturer, status, reorder threshold, and product-specific settings.

The system shall support:
- Multiple barcodes per product where needed.
- Base, purchase, and sale units with explicit conversion factors.
- Product search by name, SKU, and barcode.
- Product deactivation instead of physical deletion when referenced by historical documents.
- Immutable historical sale and purchase prices on posted documents.

### FR-02 — Batches and expiry

The system shall track batch number, expiry date, optional production date, supplier/source, received quantity, remaining quantity, and cost.

The default picking policy shall be FEFO (first expiry, first out):
- Exclude expired and blocked batches.
- Allocate from the earliest valid expiry first.
- Split a sale line across batches when necessary.
- Persist the batch allocations on the sale line.
- Never issue stock from an expired batch.

Near-expiry thresholds and handling of products without an expiry date must be configurable and documented.

### FR-03 — Inventory ledger

The system shall record every stock-affecting event as a traceable movement linked to a source document or a documented adjustment reason.

Movement types include purchase receipt, sale, sale return, purchase return, adjustment in/out, damage, expiry write-off, reservation, and reservation release.

Posted movements must not be silently edited or deleted. Corrections use reversal or adjustment movements.

### FR-04 — Purchasing and suppliers

The system shall support supplier records, purchase orders, partial and complete goods receipts, batch capture, supplier invoices, supplier balances, partial payments, and supplier returns.

A goods receipt changes stock only when it is approved. Purchase orders, receipts, supplier invoices, and payments remain distinct records because they may occur at different times.

### FR-05 — Point of sale

The POS shall support barcode/name search, unit and quantity selection, price display, authorized discounts, customer selection, cash and approved credit sales, payment allocation, invoice printing/viewing, and controlled returns.

Posting a sale must atomically:
1. Validate product and batch availability.
2. Allocate eligible batches under FEFO.
3. Create the posted sale and its lines.
4. Record stock movements.
5. Record payment and/or customer receivable.
6. Create accounting entries when the accounting module is enabled.

Requests must be idempotent so retrying after a timeout cannot post the same sale twice.

### FR-06 — Customers and receivables

The system shall support customer profiles, account statements, credit sales where authorized, partial payments, payment allocation, and returns/credit adjustments.

Credit limits and whether walk-in customers may receive credit remain configurable policy decisions.

### FR-07 — Returns

Sales returns must reference the original sale and cannot exceed the returnable quantity. Returned goods are inspected and classified as restockable, damaged, or otherwise non-saleable. Financial refund or receivable adjustment is recorded separately but linked to the return.

Purchase returns must reference the source receipt/invoice and specific batches where possible.

### FR-08 — Cash and shifts

The system shall support cash accounts, cashier sessions, opening balances, receipts, authorized payouts, cash transfers, closing counts, variances, and manager review.

Cash movements must have a source reference. A shift cannot be silently closed with an unexplained variance.

### FR-09 — Expenses

The system shall record expense category, amount, currency, date, payee, payment method, cash account, supporting note/attachment, creator, and approval where required.

Owner withdrawals, operating expenses, and inventory costs must not be conflated.

### FR-10 — Currency handling

Every monetary amount must have an explicit currency and defined precision. Exchange rates must retain their effective date and the rate used by each posted transaction. Monetary calculations must not rely on binary floating-point arithmetic.

### FR-11 — Accounting foundation

The data model should support a chart of accounts, journal entries, and debit/credit lines. Posted entries must balance in base currency. Source documents and generated entries must be linked.

Whether the first release enables full general-ledger workflows or only the accounting foundation is an open decision recorded separately.

### FR-12 — Online orders and existing capabilities

Existing storefront, order, prescription, support, and assistant features should be retained where functional and integrated with the new operational core.

An online order is distinct from a sale:
- Order creation does not recognize sales revenue.
- Reservation is tracked separately from sale issue.
- Cancellation releases any active reservation.
- Completing an order creates or links to exactly one sale.
- Stock must not be deducted once for reservation and again for sale without a corresponding reservation-to-issue transition.

### FR-13 — Delivery

Delivery records shall include recipient, contact, address, delivery fee, assigned courier, status history, delivery timestamp, and collection amount where applicable. Delivery fees are distinguishable from product revenue.

### FR-14 — Reports

Initial reports include daily/monthly sales, sales by product/user, purchases by supplier, stock balances, batch movement, low-stock and expiry alerts, stock-count variances, customer receivables, supplier payables, cash movements, expenses, shift closing, and audit history.

Every financial report must state its date range and currency basis.

### FR-15 — Backup and recovery

The system shall provide manual and scheduled backups, backup integrity checks, documented restore procedures, and periodic restore tests. SQLite backups must use a safe consistent mechanism while the database is active.

## 5. Non-functional requirements

### NFR-01 — Data integrity
Use database constraints, foreign keys, transactions, unique constraints, and server-side validation. Enable SQLite foreign-key enforcement on every connection.

### NFR-02 — Security
Use password hashing, protected sessions, rate limiting for authentication, server-side authorization, parameterized SQL, input validation, safe secret handling, and restricted LAN exposure.

### NFR-03 — Availability
Core workflows remain available during external internet outages while the local server and LAN are operational.

### NFR-04 — Usability
Arabic RTL interface, responsive layouts, barcode-first POS, keyboard support, clear errors, explicit connection state, and visible currency labels.

### NFR-05 — Auditability
Record actor, action, entity, timestamp, and reason for sensitive actions. Preserve history for posted business records.

### NFR-06 — Recoverability
A documented restore process must be tested before pilot use.

### NFR-07 — Performance
Initial targets to validate on representative hardware:
- Common product lookup under one second.
- Typical sale posting around two seconds or less under normal LAN conditions.
- Concurrent clients must not oversell the last available stock.
These are acceptance targets, not measured claims.

## 6. Explicit exclusions for release one

- Active multi-branch operation and inter-branch transfers.
- Independent offline databases on each client with later merge.
- External payment-gateway dependency for core sales.
- Unverified government/tax integrations.
- Advanced forecasting and AI-dependent workflows.
- Legal/accounting compliance claims before local requirements are verified.

## 7. Release acceptance principle

A module is not accepted merely because its screens exist. Its workflows, permissions, transaction integrity, audit records, failure/retry behavior, and automated tests must pass.
