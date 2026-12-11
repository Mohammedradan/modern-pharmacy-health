# M5 — Orders, Customers and Fulfillment Lifecycle

**Branch:** `implementation/phase-2-m5-orders-v2`  
**Baseline:** M0 approved order/fulfillment state machines and merged M1–M4 platform, catalog and inventory foundations.  
**Status:** implementation and automated acceptance checks completed on 2026-12-11; PR review and merge are the remaining release steps.  
**Scope:** branch-scoped order workflow and fulfillment tracking. No POS sale, invoice, payment or revenue is created in M5.

## Objective

Add a first-class order workflow that connects storefront/manual order requests to M4 stock reservations without confusing an order with a sale. Order creation never issues stock. Acceptance may create a time-bounded FEFO reservation; cancellation/expiry releases it. Delivery status never issues stock or posts a sale.

## Included

1. Global customer contact records and customer addresses with immutable `customer_branch_access` links and restricted reads/writes.
2. Branch-scoped orders and immutable order-line quantity/unit snapshots.
3. Order state machine: submitted, under review, accepted, preparing, ready, dispatched, delivered, rejected, cancelled, delivery failed and needs revalidation.
4. Server-calculated order price quote snapshots (non-posting; not an invoice).
5. Reservation lifecycle linked to order ID using M4 FEFO allocation and release services.
6. Reservation expiry/revalidation workflow with idempotent retries.
7. Branch-scoped fulfillment, courier assignments and append-only delivery events, including pickup collection without courier assignment.
8. Permission and resource-scope enforcement; courier sees only assigned deliveries.
9. Audit events, idempotency, state-transition guards and tests.

## Non-negotiable invariants

- An order is not a sale, invoice, receivable, payment or revenue.
- Order creation/submission does not change on-hand or reserved stock.
- Acceptance confirms an order only after an active M4 reservation is committed.
- Reservation changes reserved/available quantity only; it never changes on-hand.
- Cancellation releases the active reservation once; repeated cancel/release cannot duplicate effects.
- Expired reservation places the order into `needs_revalidation`; it is not silently accepted or converted.
- Dispatch, courier delivery confirmation and pickup collection require an active, unexpired reservation. Expiry after dispatch cancels the stale fulfillment and revokes its courier assignment.
- Dispatch, courier delivery confirmation and pickup collection require an active, unexpired reservation. Expiry after dispatch cancels the stale fulfillment and revokes its courier assignment.
- Order edits are prohibited after acceptance; changes require a new order revision or explicit amendment workflow.
- Delivery events update fulfillment state only. They do not issue stock or create a second sale.
- Courier reads/updates are limited to assigned fulfillment resources.
- Customer and delivery contact snapshots are protected; branch access to global customer records is explicit, and no customer can read another customer's order.
- Every command validates branch, resource ownership, permission, state and idempotency inside the authoritative server.
- No M5 command creates a physical stock issue. Sale/issue conversion is M6; M6 must consume the active reservation before its fixed expiry, so M5 alone is not the final production sales/stock-issue workflow.

## Acceptance gates

- Fresh migration and idempotent rerun pass.
- Customer phone normalization and duplicate-contact policy are tested without assuming every customer has a login.
- Order and order-line creation is atomic and uses exact M3 product-unit conversion snapshots.
- Invalid/inactive products or non-sellable units are rejected.
- Order submission does not create reservation or stock movement.
- Acceptance creates one active FEFO reservation and changes reserved/available only.
- Insufficient stock leaves order unaccepted and creates no reservation.
- Same idempotency key/body replays; changed body conflicts.
- Cancellation releases reservation once; terminal states cannot be reopened.
- Expiry releases the hold and transitions the order to needs_revalidation.
- Dispatch requires an eligible fulfillment and courier assignment.
- Courier cannot read or update unassigned fulfillment.
- Delivery confirmation does not create sale, issue, payment or revenue.
- Branch isolation and customer ownership are tested.
- Legacy storefront routes and database remain untouched.

## Explicitly excluded

- POS sales, invoices, sale issue movements and reservation-to-sale consumption (M6).
- Payments, cash shifts, customer receivables and accounting journals (later financial milestones).
- Prescription review and controlled-medicine dispensing; separate clinical/privacy workflow.
- Sale returns, refunds and credit notes.
- Automated external storefront synchronization; M5 exposes a versioned API seam only.
- Courier GPS tracking/live maps; status events only.

## Implementation sequence

1. Migration 0007: customers, branch access, addresses, orders, order lines, events, fulfillment, assignments and delivery events — implemented.
2. Permission additions and immutable state-transition/audit guards — implemented.
3. Customer/contact normalization and branch-scoped address read model — implemented.
4. Order create/submit/review/accept/reject/cancel/revalidate services — implemented.
5. FEFO reservation integration and explicit expiry/revalidation service — implemented. `npm run orders:expire-reservations` runs the worker for a configured branch user; schedule it externally (for example, every minute).
6. Fulfillment prepare/ready/assign/dispatch/deliver/failure commands with courier assignment checks — implemented.
7. Authenticated v1 APIs, idempotency and service/HTTP/migration regression coverage — implemented; CI passes 117 tests and verifies a fresh migration plus idempotent rerun.
8. PR, CI, review and merge before M6 sale/POS conversion.
