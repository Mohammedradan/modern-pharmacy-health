# M6 — Sales and POS Transaction Design

## 1. Sale lifecycle

A sale draft is an editable quote snapshot. Posting is the irreversible operational boundary: `draft → posted`; `draft → cancelled`. Posted sales are immutable.

A posted sale has one source mode:
- `pos`: direct checkout; server resolves price and allocates eligible batches by FEFO during posting.
- `order`: accepted M5 order converted using its existing reservation. Branch, currency, customer, product, unit-version and exact base quantities must match.

Only one posted sale may exist per source order. A sale issue is unique by sale ID and posting kind.

## 2. Atomic posting boundary

The sales service owns one short SQLite write transaction:
1. validate actor, branch, permission and idempotency;
2. re-read sale/order/reservation/price/product/unit/batch state;
3. validate draft and source state;
4. allocate FEFO for direct POS, or use exact active reservation allocations for order conversion;
5. insert sale and immutable line snapshots;
6. create a draft stock movement and batch-level issue movement lines;
7. consume reserved quantity for order conversion and post the physical issue;
8. update inventory projections, sale/issue states, order conversion link and audit;
9. persist idempotent outcome and commit.

Any failure rolls back every effect. No nested SQLite transaction, network request or user interaction is allowed while the write lock is held. Inventory exposes transaction-level primitives for this workflow.

## 3. Direct POS allocation

Draft lines snapshot product, product-unit version, entered rational quantity, normalized integer base quantity, currency and server-calculated unit price. Client price/total fields are ignored.

Posting recalculates totals from trusted snapshots and allocates eligible saleable batches:
- expiry-tracked products: earliest valid expiry first;
- non-expiry-tracked products: FIFO by receipt timestamp then stable batch ID;
- expired, blocked, quarantined, inactive-location and already-reserved stock is excluded.

Availability is rechecked inside the write transaction. Every allocation appears in both a sale issue line and the matching stock movement line. The issue line snapshots the batch's original acquisition cost for traceability; it is not the final moving-weighted-average COGS valuation or a posted accounting journal.

## 4. Reservation conversion

Conversion reuses M5's reservation; it does not allocate FEFO a second time. Require an active unexpired reservation whose source is the same branch/order; order state ready; exact match between reserved product quantities and immutable order base quantities; and currently eligible batch/location ownership.

The transaction changes reservation to `consumed`, decrements reserved projection, posts one outbound `sale_issue` movement and decrements on-hand. The sale stores `source_order_id` and `reservation_id`; unique constraints prevent repeat conversion.

After conversion, M5 fulfillment treats the posted sale/issue as stock commitment rather than requiring an active reservation. Courier/pickup status updates remain separate and never issue stock. Conversion is explicit before dispatch/collection; delivery events never silently post sales.

## 5. Financial boundary

M6 creates an immutable operational sale document and stock issue with currency code and minor-scale, unit, price and total snapshots. It does not record settlement or claim recognized accounting revenue. Payment methods, cash shifts, receivables, moving-weighted-average COGS valuation, taxes and balanced journals are deferred to M7/M8. A sale must not be presented as paid.

## 6. Errors and idempotency

- `409`: already-posted sale, already-converted order, inactive/expired reservation, or idempotency body conflict.
- `422`: invalid product/unit, fractional base quantity, invalid price snapshot, insufficient eligible stock or overflow.
- `403/404`: missing permission or inaccessible branch/resource.
- Idempotency scope includes actor, branch and operation. Unique source constraints remain mandatory even if a caller changes keys.

## 7. Initial endpoints

- `POST /api/v1/sales` — create POS draft.
- `GET /api/v1/sales/:id` — read sale with branch/resource checks.
- `POST /api/v1/sales/:id/post` — direct POS post and FEFO issue.
- `POST /api/v1/sales/:id/cancel` — cancel draft only.
- `POST /api/v1/orders/:id/convert-to-sale` — atomically consume M5 reservation and post sale/issue.

Every mutation requires session, Origin, CSRF, branch membership, permission and `Idempotency-Key`.
