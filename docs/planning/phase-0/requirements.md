# Product Requirements — Modern Pharmacy Health

**Version:** 1.1  
**Status:** Approved planning baseline  
**Release target:** Single active pharmacy branch, LAN-first

## 1. Product vision

Provide a reliable Arabic-first pharmacy management system covering products, batch-aware inventory, purchasing, point of sale, customers, cash operations, reporting, and the existing online-order, prescription, support, and assistant capabilities.

Accuracy, traceability, privacy, and recoverability take priority over shortcuts that could create incorrect stock or financial balances.

## 2. Approved deployment decisions

### 2.1 Multi-branch-ready foundation; one active branch in release one

- The database, domain model, and server services shall be branch-aware from the beginning.
- Release one operates one default active branch.
- Branch administration, branch switching, and inter-branch transfers are hidden/out of scope in the release-one interface.
- Branch-owned operational records carry a validated branch reference; shared catalog and identity data are not duplicated unnecessarily.
- The architecture must not require a full schema redesign to activate additional branches in a later release.

### 2.2 LAN-first operation

- One local server hosts application logic and the central database.
- Browser and Android clients communicate with that server over the local network.
- Core sales, purchasing, inventory, customer, and cash workflows work without external Internet while the local server and LAN remain available.
- External services (cloud synchronization, external notifications, hosted AI, and online payment providers) are optional and may require Internet.
- Client devices are not independent transaction authorities and must not create separate stock ledgers for later uncontrolled merging.
- If the local server or LAN is unavailable, clients clearly report that transactions cannot be committed.

### 2.3 Flexible currencies

- An administrator configures the base currency during setup; additional currencies can be enabled.
- Exchange rates are effective-dated, directional, and retained historically.
- Transactions preserve original amount/currency, applied rate, and base-currency equivalent.
- Historical documents are not silently recalculated using today's exchange rate.
- Receivables preserve their original currency and amount. Each later settlement records its actual settlement currency, rate, base equivalent, and realized FX gain/loss.
- A return/credit note references the original document's currency and valuation. Any actual refund settlement is recorded separately using the rate and currency actually used for the refund, with the resulting FX difference recognized under the accounting policy.
- Cross-currency settlement is permitted only under explicit policy and records the rate and rounding used.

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

Authorization is enforced on the server, not only by hiding interface controls. Roles are collections of granular permissions. Users may hold multiple roles and have explicit branch assignments.

Sensitive actions require a reason where appropriate and are written to the audit log. Users cannot grant themselves permissions. Branch-scoped access must be validated for every operational request.

## 4. Functional requirements

### FR-01 — Products and catalog

Maintain products with internal SKU, Arabic display name, optional scientific/alternate names, category, manufacturer, status, reorder threshold, and product-specific settings.

Support multiple barcodes, explicit purchase/sale/base units and conversion factors, search by name/SKU/barcode, deactivation instead of deletion when historically referenced, and immutable historical prices on posted documents. Catalog records are shared; branch availability and optional branch price overrides are separately managed.

### FR-02 — Batches and expiry

Track batch number, expiry date, optional production date, supplier/source, received quantity, remaining quantity, branch/location, and cost.

Default picking is FEFO:
- Exclude expired, recalled, blocked, or otherwise ineligible batches.
- Allocate earliest valid expiry first.
- Split sale lines across batches where necessary.
- Persist actual batch allocations on sale lines.
- Never issue stock from an expired batch.

Batch/expiry tracking is mandatory for medicines. Other categories may have explicit configurable exceptions. Near-expiry thresholds and handling of products without an expiry date must be documented.

### FR-03 — Inventory ledger and balance integrity

Every physical stock change is recorded as an immutable, traceable movement linked to a source document or approved adjustment reason.

- No ordinary application workflow may directly overwrite an on-hand balance.
- Any increase/decrease must result from a posted stock movement or approved adjustment with actor, timestamp, reason, and source.
- A balance table, if used, is a projection updated atomically with the movement ledger and reconciled against it.
- Reservations are separate commitments against availability; they are not physical stock issues and are not sales.
- Stock quantities use integers in the smallest configured stock unit. Unit conversions use exact integer/rational factors; binary floating point is prohibited for authoritative quantities.
- Products that do not allow splitting cannot be sold in partial units.
- Negative stock is prohibited.

Movement types include purchase receipt, sale issue, sale return disposition, purchase return, adjustment, damage, expiry write-off, and transfer when enabled. Reservation create/release/expiry is recorded in its own lifecycle/audit records and does not masquerade as a physical issue.

### FR-04 — Purchasing and suppliers

Support supplier records, purchase orders, partial/complete goods receipts, batch capture, supplier invoices, supplier balances, partial payments, supplier returns, and landed-cost allocation.

A receipt changes stock only when approved. Purchase orders, receipts, supplier invoices, returns, and payments remain distinct linked records. Purchase returns remove stock at the original batch/receipt acquisition cost and recalculate the moving average for remaining stock. Negative stock is not allowed.

Directly attributable freight/transport costs are allocated proportionally to eligible purchase lines at purchase approval; costs that cannot reasonably be allocated are recorded as operating expenses.

### FR-05 — Point of sale

POS supports barcode/name search, unit/quantity selection, price display, authorized discounts, customer selection, cash and approved credit sales, configurable payment methods, payment allocation, invoice display/printing, and controlled returns.

Posting a sale atomically validates stock and permissions, allocates eligible batches by FEFO, creates sale/lines, posts physical stock movements, records payments/receivables, and creates accounting entries when enabled. Requests are idempotent. Two concurrent sales cannot oversell the last available quantity.

### FR-06 — Customers and receivables

Support customer profiles, statements, registered-customer credit sales, configurable credit limits, partial payments, payment allocation, and linked returns/credit adjustments. Credit-limit overrides require designated permission, a reason, and audit entry. Walk-in credit is not permitted by default.

### FR-07 — Returns

Sales returns reference the original sale and cannot exceed returnable quantities. Returned goods are quarantined/non-saleable by default until inspection and explicit approval. Damaged, expired, recalled, or uncertain items remain excluded from saleable stock.

A return/credit note preserves the original sale's valuation and currency. A cash refund or cross-currency settlement is a separate linked financial event at the actual settlement rate/currency. Purchase returns reference original receipt/invoice and batch acquisition cost.

### FR-08 — Cash and shifts

Support branch-scoped cash accounts, cashier sessions, opening balances, receipts, authorized payouts, transfers, closing counts, variances, and manager review. Every cash movement has a source reference. Payment methods are configurable (e.g. cash, bank transfer, mobile wallet, card) and distinct from currency.

### FR-09 — Expenses

Record expense category, amount, currency, date, payee, payment method, cash account, supporting note/attachment, creator, and approval. Owner withdrawals, operating expenses, and inventory landed costs must not be conflated.

### FR-10 — Currency handling and FX differences

Every monetary amount has explicit currency and precision. Monetary calculations use deterministic decimal/integer arithmetic, not binary floating point.

- Store original document amount/currency and immutable applied exchange rate.
- Preserve base-currency equivalent at posting.
- For receivables/payables, retain original denomination; settlements record actual settlement date, currency, rate, and base amount.
- Recognize realized FX gain/loss when settlement value differs from the carrying/base value, using a documented accounting rule.
- Returns/credit notes reverse or reduce the original document valuation; actual refunds are separately valued at settlement.
- Historical documents are never repriced by current rates.
- Reports identify original-currency totals versus base-currency totals.

### FR-11 — Accounting foundation

Support chart of accounts, journal entries, and debit/credit lines. Posted entries balance in base currency and link to source documents. Release one uses the approved foundation-and-automatic-postings scope; advanced accounting screens/reports may be deferred, but source operations must remain reconcilable.

### FR-12 — Online orders, reservations, and existing capabilities

Retain and integrate functional storefront, order, prescription, support, and assistant features.

- Order creation is not a sale and recognizes no sales revenue.
- A reservation reduces available-to-promise but does not physically issue stock.
- Reservation TTL is configurable; expiration/cancellation releases the active reservation exactly once.
- A reservation is accepted/confirmed only after the local server validates and records it.
- On external Internet outage, local sales continue. External storefronts cannot promise real-time stock or guaranteed reservation acceptance.
- Delayed external orders are revalidated on reconnection. If a completed local sale has consumed the stock, do not create negative stock or displace the completed sale; flag for review, offer substitute/partial fulfillment, or cancel and notify the customer.
- Completing an accepted order creates/links exactly one sale and converts reservation to stock issue atomically, without double deduction.
- Idempotency prevents duplicate order completion and duplicate sales.

### FR-13 — Delivery

Delivery records include recipient, contact, address, delivery fee, assigned courier, status history, delivery timestamp, and collection amount where applicable. Delivery fees are distinguishable from product revenue.

### FR-14 — Reports

Initial reports include sales, purchases, branch-aware stock/batch movement, low-stock/expiry alerts, stock-count variances, receivables/payables, cash, expenses, shift closing, costing/COGS, FX differences, and audit history. Every financial report states date range, branch scope, and currency basis.

### FR-15 — Backup and recovery

Provide scheduled/manual consistent SQLite backups, integrity checks, multiple retention generations, and documented restore procedures. Required layers:
1. Automated local backup at least every 15 minutes to a separate backup destination.
2. Separate physical backup device/copy.
3. Encrypted off-site/cloud copy uploaded when Internet is available, with retry and queue behavior.

Design targets are RPO 15 minutes and RTO 2 hours, subject to validation through restore drills. Cloud delay during Internet outages must not interrupt the local backup path. Backups must be restored periodically into a clean test environment and verified, not merely checked for file existence.

## 5. Non-functional requirements

### NFR-01 — Data integrity
Use database constraints, foreign keys, transactions, unique constraints, exact arithmetic, and server-side validation. Enable SQLite foreign-key enforcement on every connection. Enforce branch isolation and prevent direct balance edits.

### NFR-02 — Security and audit
Use password hashing, protected sessions, authentication rate limits, server-side authorization, parameterized SQL, safe secret handling, and restricted LAN exposure. Audit actor, timestamp, action, entity, branch context, old/new values or structured diff, reason, and source correlation for sensitive actions. Audit records are append-only through normal application interfaces.

### NFR-03 — Availability
Core LAN workflows remain available during external Internet outages while local server and LAN are operational. Server/LAN failure must be explicit; clients must not report uncommitted success.

### NFR-04 — Usability
Arabic RTL, responsive layouts, barcode-first POS, keyboard support, clear errors, explicit connection state, and visible currency labels.

### NFR-05 — Recoverability
Meet tested design targets RPO 15 minutes and RTO 2 hours; perform integrity and restore tests with recorded evidence.

### NFR-06 — Performance
Initial targets to validate on representative hardware: common product lookup under one second; typical sale posting around two seconds under normal LAN conditions; concurrent clients cannot oversell stock. These are acceptance targets, not measured claims.

## 6. Explicit exclusions for release one

- Active multi-branch administration, branch switching, and inter-branch transfers (schema is branch-aware).
- Independent offline databases on clients with later merge.
- External payment-gateway dependency for core sales.
- Unverified government/tax integrations or unverified legal rules.
- Advanced forecasting and AI-dependent core workflows.
- Full advanced accounting screens beyond the approved accounting foundation and automatic postings.

## 7. Release acceptance principle

A module is accepted only when workflows, permissions, transaction integrity, audit records, branch isolation, failure/retry behavior, backup recovery, and automated tests pass. Existing application features must be assessed and integrated rather than removed without a documented decision.
