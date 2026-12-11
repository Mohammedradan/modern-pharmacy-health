# M0 — Transaction Matrix, Idempotency and Test Plan

**Status:** Proposed implementation contract for review.

## 1. Universal command transaction pattern

Every posting command follows this logical order:

1. Authenticate actor and resolve request/correlation ID.
2. Validate permission and branch membership.
3. Validate idempotency key and canonical request hash.
4. Begin a short write transaction (`BEGIN IMMEDIATE` for critical stock/financial commands).
5. Re-read authoritative state inside the transaction.
6. Validate lifecycle state, period, price, currency, unit conversion and limits.
7. Allocate eligible stock/batches and calculate exact amounts.
8. Insert immutable business documents and ledger movements.
9. Update rebuildable projections.
10. Insert payment/receivable and accounting source postings as applicable.
11. Append audit event and persist idempotency outcome.
12. Commit.
13. Return success only after commit.

If any step fails, rollback all effects. Do not perform external HTTP, cloud backup, image processing or user interaction while holding the write lock.

## 2. Transaction matrix

| Command | Atomic records/effects | Idempotency/source uniqueness | Critical rejection cases |
|---|---|---|---|
| Post goods receipt | receipt status, batches, stock movements, inventory projection, weighted-average cost event, payable/accounting source, audit | receipt-post key + unique receipt posting | duplicate post, invalid batch/expiry, over-receipt, branch mismatch |
| Post stock count | count approval, adjustment movements, projection, accounting effect if configured, audit | count ID + posting kind unique | unapproved variance, negative result, duplicate approval |
| Inventory transfer | transfer document, paired movement lines, projection, audit | transfer ID + posting kind | insufficient source location, ineligible batch |
| Create reservation | reservation header/lines, batch allocation holds, ATP projection, order event, audit | order version + reservation command | insufficient ATP, expired/blocked batch, duplicate active hold |
| Release reservation | reservation terminal state, release allocation, ATP projection, order event, audit | reservation ID + release event unique | already converted/released; terminal state |
| POS post | sale/invoice, FEFO allocations, issue movement, payment/receivable, cash movement, journal source, audit | sale ID + post kind; idempotency key | insufficient stock, invalid shift, price/credit violation, period closed |
| Reservation conversion | reservation consume, sale/invoice, issue, payment/receivable, journals, audit | reservation ID + conversion unique | reservation expired/released, stock no longer eligible, already converted |
| Record payment | payment, allocation, cash/bank movement, journal source, audit | payment request key + external reference uniqueness where appropriate | invalid allocation, currency mismatch, duplicate external settlement |
| Reverse payment | reversal/refund, cash movement, journal reversal, audit | original payment + reversal type unique | amount exceeds refundable, already reversed |
| Approve sale return | return, credit note, quarantine movement, receivable adjustment, optional refund settlement, journals, audit | return ID + post kind | return quantity exceeded, original line invalid, missing inspection |
| Approve supplier return | supplier return, stock reduction at original batch cost, payable credit, costing recalculation, journal, audit | return ID + post kind | quantity exceeded, batch/source mismatch |
| Close cash shift | counted snapshot, cash variance movement, close status, journal where configured, audit | shift ID + close event unique | wrong owner, unapproved variance, already closed |
| Change price | new effective price version, price history, audit | price change request key | invalid currency/unit/effective interval, missing reason |
| Credit override | override record, limit decision snapshot, audit | sale/override attempt key | no manager permission, missing reason, inactive customer |

## 3. Stock arithmetic invariants

For each branch/location/product/batch:
- `on_hand = sum(posted inbound base quantities) - sum(posted outbound base quantities)`.
- `reserved = sum(active reservation allocations)` limited to currently eligible stock.
- `available_to_promise = eligible on_hand - active reserved`.
- All quantities are integer base units and must remain non-negative.
- A transfer decreases source and increases destination in one transaction.
- A reversal is a compensating movement; historical movement rows are never overwritten.
- A reservation does not alter on-hand.
- A sale issue alters on-hand exactly once.
- Quarantine stock is excluded from ATP until disposition explicitly releases it.

## 4. Financial invariants

- Posted sale totals equal sum of posted sale lines after deterministic discounts/taxes/rounding.
- Payment allocations cannot exceed payment amount or outstanding document amount unless an explicit customer credit/unapplied-payment policy is approved.
- Customer ledger balance is derived from posted invoices, credit notes and settlements.
- Cashbox expected balance is derived from opening float plus posted cash movements.
- Every posted journal balances exactly in base accounting minor units.
- Foreign-currency documents retain original amount, currency and FX snapshot.
- FX gain/loss is a separate settlement posting; original invoice valuation is immutable.
- Refund amount cannot exceed the remaining refundable amount.
- No duplicated source event may post a second stock, cash, customer-ledger or journal effect.

## 5. SQLite concurrency policy

- One central server process is the normal writer; clients never open the DB file directly.
- Enable foreign keys per connection and verify at startup.
- Use WAL where supported and tested; configure bounded busy timeout and clear retry policy.
- Critical stock commands use a write transaction before final availability check and allocation.
- Keep transactions short; pre-validate request shape before transaction, but revalidate all mutable state inside it.
- Use unique indexes for idempotency and source posting, not process-local locks alone.
- Handle SQLITE_BUSY/locked with bounded retry of the same idempotent command; never mint a new key on automatic retry.
- Do not run multiple independent server processes against the same DB unless explicitly designed and tested.
- Load test realistic LAN concurrency on target hardware before release.

## 6. Reconciliation jobs

Read-only reconciliation detects:
- inventory projection versus stock movement ledger;
- reserved projection versus active reservation allocations;
- batch totals versus location/product totals;
- customer account projection versus customer ledger;
- cash shift/cashbox projection versus cash movements;
- journal balance and source-event completeness;
- payment allocations versus payment/document totals.

A reconciliation report must identify source records and discrepancy magnitude. It must not silently rewrite posted ledgers. Projection rebuild is a controlled maintenance operation with backup, audit and post-rebuild verification.

## 7. Acceptance test mapping

| Phase 0 requirement | Automated test group | Minimum evidence |
|---|---|---|
| Exact unit conversion | Domain + DB | 10 cartons × 10 strips × 10 tablets = 1000; sell 2 strips + 1 tablet; 979 remain; invoice preserves entered units |
| No negative stock | Service + concurrency | Two terminals compete for last units; only valid allocation commits |
| FEFO and expiry | Domain + service | Earliest eligible expiry allocated; expired/blocked/recalled/quarantined excluded |
| No direct balance writes | API + DB | No write route accepts balance; movement required; projection tamper detected |
| Reservation != sale | Service + accounting | Reservation changes ATP only; no issue, payment, revenue or journal sale posting |
| Atomic conversion | Service + concurrency | Duplicate conversion requests produce one sale/issue |
| Idempotency | API + DB | Same key/body returns same result; same key/different body conflicts |
| Multi-branch isolation | API + DB | Cross-branch reads/writes denied; composite references reject mismatches |
| LAN offline from Internet | E2E | Disable external Internet; local POS still posts against local server |
| Stale external order | Integration | Revalidate after reconnection; local sale remains; no negative stock |
| Multi-currency/FX | Domain + accounting | Historical rate unchanged; settlement difference posted explicitly |
| Balanced journals | DB + service | Every posted journal has equal debit/credit; invalid journal rejected |
| Return quarantine | Service + inventory | Return does not increase ATP until approved inspection |
| Credit policy | Service + authorization | Registered customer/limit required; override permission/reason/audit |
| Audit append-only | API + DB | Normal API cannot mutate/delete; privileged business action records audit |
| Backup/restore | Operational | Restore clean instance; integrity, FK, ledger and journal checks pass |
| Recovery targets | Operational | Measured RPO ≤15 min and RTO ≤2h in documented test scenario |

## 8. Test environment and data

- Tests use isolated temporary SQLite databases created from migrations.
- Every test suite starts from known schema and deterministic fixtures.
- No test depends on the developer's local ignored database.
- Never run destructive reset scripts against a production-configured database.
- Seed data is development/test-only and clearly separated from schema migrations.
- Tests include Arabic product/customer text and RTL-facing API data.
- Use deterministic clock injection for expiry, reservation TTL, FX effective dates and accounting periods.
- Include boundary tests for integer overflow, rounding ties, unit conversion non-integrality and duplicate concurrent requests.

## 9. Recovery test protocol

1. Generate realistic synthetic business activity.
2. Trigger consistent backup while server is active.
3. Verify backup artifact metadata/checksum.
4. Restore into a fresh isolated directory/database.
5. Run SQLite integrity and foreign-key checks.
6. Verify schema migration checksum/version.
7. Reconcile stock, reservations, customer balances, cash and journals.
8. Start application against restored copy and run smoke tests.
9. Record measured time and latest recoverable transaction timestamp.
10. Store evidence and corrective actions; failed drill blocks release.

## 10. M0 open implementation decisions

Before schema freeze, explicitly choose:
- transaction and idempotency key retention period;
- behavior for overpayment/change and unapplied customer credit;
- payment allocation ordering when one payment settles multiple invoices;
- whether sale issue is always at sale posting or may be staged for pickup/delivery;
- cash shift rules for non-cash tenders;
- exact weighted-average cost rounding and negative-adjustment edge cases;
- retry/backoff policy for SQLITE_BUSY;
- reconciliation scheduling and projection rebuild authorization.
