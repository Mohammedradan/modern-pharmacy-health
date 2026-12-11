# M4 — Inventory Ledger, Batches, Receipts and FEFO

**Branch:** `implementation/phase-2-m4-inventory`  
**Baseline:** M0 approved inventory model and merged M1–M3 platform/catalog foundations.  
**Status:** implementation and automated acceptance suite complete; final review includes FEFO policy correction and fail-closed reservation source authorization.  
**Scope:** new v1 platform only; no legacy storefront or legacy database changes.

## Objective

Introduce a traceable, branch-scoped inventory engine. Every on-hand quantity must be explainable by immutable posted stock movements. Balances are rebuildable projections, not editable source data.

## Included

1. Branch-scoped stock locations, including saleable and quarantine locations.
2. Goods receipt drafts and atomic posting.
3. Product batches/lots with batch number, manufacturing date, expiry date, tracking-policy enforcement and retained acquisition cost.
4. Immutable stock movement headers and lines for receipts, transfers, controlled adjustments and issues.
5. Rebuildable on-hand and reserved balance projections.
6. Audited batch block/unblock controls with active-reservation and expiry safeguards.
7. Exact base-unit quantities and six-decimal scaled-integer acquisition costs.
8. FEFO allocation that excludes expired, blocked, quarantined and otherwise ineligible stock.
9. Reservation and release workflows kept separate from sale/revenue and physical issue.
10. Idempotent commands, append-only audit events and branch/resource authorization. Reservation source ownership is enforced through an injected trusted policy.
11. Reconciliation and restore/rebuild tests.

## Non-negotiable invariants

- No public endpoint or standalone command accepts direct balance edits; ledger commands update the rebuildable projection transactionally alongside posted movements and reservation transitions.
- Every posted movement is immutable; corrections use linked compensating movements.
- Posted source documents cannot be posted twice.
- Branch, location, product, batch and receipt-line ownership are validated inside the same transaction.
- No outgoing movement or reservation may make available stock negative.
- A reservation reduces available-to-promise only; it does not reduce on-hand or create revenue.
- Only a posted issue movement reduces on-hand.
- Movements are built in draft inside one transaction and become posted only after all lines validate; posted movements reject late lines, edits and deletion.
- Batch-expiry-required products require a valid expiry date; batch-required-only products require a batch identifier; not-tracked products may omit supplier lot metadata but still receive an internal traceable batch record.
- FEFO sorts by earliest valid expiry, then receipt timestamp and stable batch ID; null expiry is last and never precedes dated stock.
- Expired, blocked, quarantine and inactive-location stock is never eligible for saleable allocation.
- Stock quantities are integer base units. Unit conversions use the immutable catalog product-unit version and exact BigInt arithmetic.
- Acquisition cost is a signed-64-bit scaled integer at six decimal places; no REAL or floating-point posting arithmetic.
- Every mutation is permission-gated, audited and idempotent.

## Acceptance gates

- Fresh migration and idempotent rerun pass.
- Foreign keys and composite branch ownership constraints pass.
- Receipt posting atomically creates batches, movement records and balance projections.
- Failed posting leaves no partial receipt, batch, movement, balance or audit state.
- Duplicate post and idempotency replay cannot duplicate stock.
- Transfer preserves total branch on-hand and changes only location balances.
- Outgoing issue/adjustment cannot exceed batch on-hand minus active reservations.
- FEFO deterministic ordering and expiry/quarantine/block exclusions are tested.
- Batch block requires zero active reservations; expired batches cannot be reactivated or restored to saleable stock.
- Reservation and release affect reserved quantity only; on-hand is unchanged.
- Reconciliation can rebuild both on-hand and reserved projections from the immutable ledger and active reservations.
- Quarantine stock cannot reach saleable locations without explicit inspection release, including via reversal.
- Branch isolation and permission denial are tested.
- Reservation HTTP creation/release must fail closed without a trusted source policy and reject missing, foreign-branch or inaccessible orders.
- No direct balance mutation endpoint exists.
- No legacy storefront or legacy database changes.

## Current API surface

- Locations: create/list.
- Receipts: create draft, add lines, post atomically.
- Balances and batches: branch-scoped reads.
- Movements: read and one-time compensating reversal.
- Transfers and controlled adjustments.
- Reservations: FEFO allocate and release/expire; no sale or revenue is created. HTTP routes are enabled only when a trusted `reservationSourcePolicy` callback verifies the actual order and branch. The isolated platform listener does not wire this callback before M5's order schema, so these routes intentionally return 503 rather than accept arbitrary source IDs.
- Batches: block/unblock with reservation and expiry safeguards.
- Quarantine: explicit inspection release.
- Reconciliation: rebuild on-hand and reserved projections.

## Latest validation

- Original M4 implementation was merged in [PR #6](https://github.com/Mohammedradan/modern-pharmacy-health/pull/6).
- Follow-up hardening head: `fa3e6b078520317a5201418090e775b2275ad8db`.
- GitHub Actions run 48860519730: successful.
- 102 tests passed; 0 failed.
- Migration 0006 passed fresh-database application and idempotent rerun.
- Follow-up comparison: 80 commits ahead and 1 behind `main` (the M4 merge commit); changed files are limited to M4 inventory code, tests and documentation.
- Added FIFO ordering for non-expiry-tracked products and fail-closed reservation source authorization; the platform listener returns 503 until M5 wires a trusted order ownership policy.
- Legacy storefront and legacy database remain unchanged.

## Explicitly excluded

- Order schema and order-ownership resolution (M5); reservation HTTP routes remain fail-closed until that integration is available.
- Purchase orders and supplier account balances.
- POS sales, invoices, payments, costing/weighted-average accounting and journal entries.
- Sale returns and supplier returns (later workflows).
- Multi-warehouse routing beyond branch-local locations.
- Automatic regulatory claims or hard-coded Yemen-specific expiry rules beyond configured policy.

## Implementation sequence

1. Migration 0006 and stock-ledger primitives — implemented.
2. Locations, receipt draft/lines and atomic receipt posting — implemented.
3. Batch status, exact quantity/cost validation, quarantine release and movement reversal — implemented.
4. Balance projection, reconciliation and FEFO allocator — implemented.
5. Reservation/release without stock issue — implemented.
6. Authenticated inventory HTTP routes, audit, idempotency and service/HTTP/migration tests — implemented and green in CI; reservation source ownership remains a fail-closed integration gate for M5.
7. Final CI, PR review and merge before starting M5.
