# M6 — Sales, POS and Reservation-to-Sale Conversion

**Branch:** `implementation/phase-2-m6-sales-pos`  
**Baseline:** M0 sales transaction contract and merged M1–M5 platform, catalog, inventory and order foundations.  
**Status:** implementation in progress; migration 0008, sale/POS service, inventory issue primitive, authenticated APIs and 131 automated tests are present; final review and acceptance remain.  
**Scope:** operational sale documents and exactly-once physical stock issue. M6 does not claim payment settlement or general-ledger posting.

## Objective

Introduce a reliable POS/sales engine that converts a checkout into one immutable sale and one physical stock issue, or atomically converts an accepted order reservation into the same sale/issue. A reservation is never treated as a sale, and a sale issue is never duplicated by retry or delivery updates.

## Included

1. Branch-scoped sale drafts with immutable product/unit conversion snapshots and server-resolved price snapshots.
2. POS checkout posting for direct counter sales using deterministic FEFO allocation at commit time.
3. Atomic order-to-sale conversion from a ready order using its active, unexpired M5 reservation; no second FEFO allocation.
4. Immutable sale documents, sale lines, sale events, issue headers and exact batch-level issue lines.
5. Inventory ledger integration: consume reserved quantity and post one sale issue movement in the same SQLite transaction as the sale.
6. Source uniqueness and idempotency for sale posting and reservation conversion.
7. Authorized sale reads and draft cancellation. Posted-sale reversal/returns are deferred to a dedicated controlled workflow.
8. Immutable currency minor-scale snapshots, a stable API under `/api/v1/sales` and an explicit order conversion endpoint.
9. Tests for duplicate requests, concurrency, branch isolation, exact unit conversion, FEFO, expiry and rollback.

## Non-negotiable invariants

- A draft sale changes neither on-hand nor reserved stock.
- A posted sale is immutable. Corrections are linked compensating actions; posted lines are never edited.
- A direct POS post creates exactly one sale and one issue movement atomically.
- Order conversion must match the accepted order's branch, customer, currency, product, unit-version and exact base quantities.
- Order conversion requires an active, unexpired reservation owned by that order; expired/released/consumed reservations cannot be converted.
- Conversion consumes reserved quantity and reduces on-hand through one posted issue movement in one transaction. It must not allocate the same units twice.
- Every issue line identifies the exact branch, location, batch, product and integer base quantity.
- FEFO excludes expired, blocked, quarantined, inactive-location and otherwise ineligible stock.
- No stock, price, total, discount or tax value supplied by a client is authoritative.
- Money remains integer minor units with a snapshotted currency minor scale; quantities remain exact rational/integer base quantities; no floating-point posting arithmetic.
- Sale, issue and source-order links are unique and idempotent. Retrying cannot duplicate a sale, issue, balance delta or audit event.
- Batch acquisition cost is snapshotted on issue lines for traceability only; it is not represented as the final moving-weighted-average COGS valuation. Costing and financial postings must be completed in the later financial milestone.
- Delivery events never post a sale or issue. Sale conversion is an explicit command.
- M6 does not silently imply payment, receivable, cash movement, tax compliance or general-ledger revenue recognition.

## Explicitly deferred

- Payment methods, cash shifts, cashbox movements, customer receivables and credit limits (M7 financial operations).
- Double-entry journals, accounting periods, tax configuration and financial statements (M8 accounting).
- Returns, refunds, credit notes and post-handover sale reversal (later returns milestone).
- Prescription validation and controlled-medicine dispensing; separate clinical workflow.
- Fiscal/e-invoice compliance or Yemen tax claims until local requirements are verified.
- UI redesign; M6 first stabilizes the authenticated API and transaction model.

## Acceptance gates

- Migration 0008 applies on a fresh database and is idempotent through the migration runner.
- Draft create/read/cancel APIs enforce session, CSRF, permissions, branch and resource ownership.
- Draft lines snapshot the current product-unit version and server-resolved effective price; client price fields are ignored.
- Direct POS posting allocates FEFO and creates one immutable sale plus one posted issue movement atomically.
- Insufficient stock, expired/blocked batches, inactive products/units, invalid conversion and overflow leave no sale, issue, movement, balance or audit partial writes.
- Reservation conversion requires exact source-order match and active unexpired reservation; consumes reserved stock and issues on-hand exactly once.
- Two concurrent posts competing for the last units cannot make available or on-hand negative.
- Same idempotency key/body replays; changed body conflicts; different keys cannot bypass sale/source uniqueness.
- Stale effective-price drafts are rejected at posting; competing POS drafts cannot oversell the final available units.
- Multi-line same-product FEFO allocation cannot double-allocate a batch; exact unit snapshots preserve 2 strips + 1 tablet = 21 base units and a 979 remainder.
- A second conversion of the same order/reservation cannot create another sale or issue.
- Branch isolation, cashier permissions and resource ownership are tested.
- Sale issue lines reconcile exactly to posted movement lines and inventory balance projections.
- Legacy storefront routes and legacy database remain unchanged.

## Delivery sequence

1. Review M0/M4/M5 schemas, transaction helpers and permission vocabulary.
2. Add migration 0008 for sales, sale lines/events, sale issues and issue lines with composite branch ownership and uniqueness constraints.
3. Add transaction-level inventory issue/consume primitives that can be called inside the sale posting transaction; do not nest SQLite transactions.
4. Implement draft quote, direct POS posting and order-reservation conversion services.
5. Add authenticated HTTP handlers and dispatcher integration.
6. Add migration/service/HTTP/dispatcher/concurrency tests and run full CI.
7. Open/maintain the M6 PR, complete final review and checks, then merge M6 before starting M7.
