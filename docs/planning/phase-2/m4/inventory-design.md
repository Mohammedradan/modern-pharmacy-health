# M4 Inventory Design

## Ledger model

The immutable ledger is authoritative. A movement header identifies branch, type, source, posting actor/time and optional reversal. Each line has a positive base-unit quantity and a batch; direction is represented by from/to locations rather than arbitrary signed input.

- Receipt: `from_location_id=NULL`, `to_location_id=receiving location`.
- Issue: `from_location_id=saleable location`, `to_location_id=NULL`.
- Transfer: both locations set and distinct.
- Adjustment gain/loss: one side set; requires reason and elevated permission.
- Reversal: a new movement links `reversal_of_id`; original posted movement remains unchanged.

## Documents and atomicity

A receipt is created as a draft with validated product-unit and quantity snapshots. Posting runs in one SQLite write transaction: validate status and branch ownership, validate accepted/rejected quantities and tracking policy, create receipt batches, create one posted stock movement with lines, update the balance projection, append audit, and mark the receipt posted. Any failure rolls back all steps.

## Batches and tracking

A batch belongs to exactly one branch, product and current location. Batch identity is not reused across products. Expiry is stored as a calendar date. Batch-expiry-required products must have a future expiry at receipt posting. Batch-required-only products require a non-empty supplier/internal batch number. Not-tracked products still receive an internal batch row for ledger referential integrity, but may omit supplier batch/expiry metadata.

## Balance projection

`inventory_balances` is a rebuildable projection keyed by branch/location/product/batch. It stores on-hand and reserved base quantities. It is updated only inside the same transaction that posts a ledger movement or reservation transition. Reconciliation recomputes on-hand from posted movement lines and reserved from active reservation lines, then compares or rebuilds the projection. No public write API targets this table.

## FEFO and reservations

Eligible allocation requires active product, active saleable location, active batch, positive available quantity, and no expiry on/before the operation date. For expiry-tracked products, allocation order is expiry ascending, received_at ascending, batch ID ascending. For non-expiry-tracked products, receipt time then batch ID provides deterministic FIFO fallback.

A reservation records exact batch allocations and increments reserved projection only. Releasing/expiring a reservation decrements reserved projection only. Converting a reservation to a physical issue is not part of M4's sales workflow; M5+ will consume it atomically with the source sale/fulfillment document. Reservation commands are idempotent and may not over-allocate.

## Quantities and cost

Input quantities are exact rationals. Convert through the selected immutable product-unit version to an integer base quantity; reject fractions and overflow. Store batch acquisition cost as a six-decimal scaled integer. Cost extensions use BigInt and explicit overflow checks before writing SQLite INTEGER.

## Permissions

- `inventory.read`: stock balances, batches, movements, locations and receipts.
- `inventory.receipt.post`: post a goods receipt.
- `inventory.adjust`: controlled adjustments and reversal commands.
- `inventory.count.create` / `inventory.count.approve`: reserved for future count workflow.
- Reservation/release is guarded by the dedicated reservation permission added in the migration; no sales permission is implied.

Every request also passes M2 session, Origin, CSRF, branch membership and audit policy. Branch and resource ownership are checked from database records, never trusted from request body IDs.

## API intent

- `POST /api/v1/inventory/locations`
- `GET /api/v1/inventory/locations`
- `POST /api/v1/inventory/receipts` (draft)
- `POST /api/v1/inventory/receipts/:id/lines`
- `POST /api/v1/inventory/receipts/:id/post`
- `GET /api/v1/inventory/balances`
- `GET /api/v1/inventory/batches`
- `GET /api/v1/inventory/movements/:id`
- `POST /api/v1/inventory/reservations`
- `POST /api/v1/inventory/reservations/:id/release`
- `POST /api/v1/inventory/reconcile` (restricted maintenance/owner operation; dry-run by default)

All mutating endpoints require `Idempotency-Key`. The implementation may adjust route naming while preserving these contracts and permission boundaries.
