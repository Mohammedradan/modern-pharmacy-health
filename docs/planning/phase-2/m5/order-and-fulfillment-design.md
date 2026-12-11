# M5 Order and Fulfillment Design

## Ownership

- Customers and saved addresses are global contact records. They do not imply a login or credit account.
- A `customer_branch_access` link records which branches have legitimately encountered a customer; orders and saved-address reads/writes require that link. A matching phone number may link a global contact to the current branch, but does not expose other branches' orders.
- Orders, order lines, fulfillment records, courier assignments and delivery events are branch-scoped.
- Each order stores immutable contact/delivery snapshots so later address edits do not rewrite an existing delivery.
- Customer identity is optional for guest orders. A phone number is a contact method, not an authentication credential.
- Customer read access is ownership-scoped. Staff access requires the appropriate branch permission. Courier access requires an active assignment.

## Order quantity and price snapshots

Each order line stores:
- product ID and SKU/name snapshot;
- selected product-unit ID and version number;
- exact entered quantity numerator/denominator;
- exact conversion numerator/denominator;
- normalized base quantity as integer;
- optional server-calculated quote currency, amount minor units and price-source/version snapshot.

The server resolves the current effective price for the branch at submission/review time. Client-submitted prices are never authoritative. A quote is informational and is not a sale or invoice. M6 revalidates price and stock when posting a sale.

## State machine

`submitted → under_review → accepted → preparing → ready → dispatched → delivered`

Alternate paths:
- `submitted/under_review → rejected`
- `submitted/under_review/accepted/preparing/ready → cancelled`
- `dispatched → delivery_failed`
- `accepted/preparing/ready → needs_revalidation` when the reservation expires or becomes invalid.

No terminal state reopens. A new order or explicitly audited revision is required.

## Reservation integration

- The order ID is the M4 reservation source ID and source type is `order`.
- Acceptance calls the M4 FEFO reservation service with a bounded server-selected TTL.
- The order becomes accepted only after the reservation service commits. If the process stops between reservation commit and order status update, retry with the same key returns the original reservation; the service finalizes the order without allocating twice.
- Cancellation releases the active reservation using the M4 idempotent release service, then commits the terminal order event. Retry is safe.
- Expiry processing releases the reservation and marks the order `needs_revalidation`. It never silently creates a replacement hold.
- A reservation that is released, expired or consumed cannot be reactivated. A new reservation requires explicit review/acceptance and a new idempotency command.

## Fulfillment

A fulfillment record is created for an accepted delivery order. Pickup orders may use a fulfillment record without courier assignment. Delivery orders require an active courier assignment before dispatch.

- `pending → preparing → ready → dispatched → delivered`
- `dispatched → delivery_failed`
- Failed delivery may be retried with a new event/assignment; previous events remain immutable.
- Dispatch/delivery status does not modify stock or create a sale.
- Courier can see only assigned fulfillment, the minimum delivery contact snapshot and status controls. Courier cannot see customer order history, pricing, prescriptions or other branch orders.

## Commands and authorization

- `orders.create`: create/submit an order.
- `orders.read`: branch order reads; customer ownership is additionally enforced.
- `orders.review`: review, accept/reject and cancel orders.
- `orders.reservation.manage`: create/release/expire FEFO reservations.
- `fulfillment.dispatch`: prepare/ready/assign/dispatch.
- `fulfillment.deliver.assigned`: courier status updates for assigned fulfillment only.

All mutations require `Idempotency-Key`, session/CSRF/Origin validation, branch membership, resource ownership and append-only audit. Reason is required for rejection, cancellation after acceptance and delivery failure.

## API intent

- `POST /api/v1/orders`
- `GET /api/v1/orders`
- `GET /api/v1/orders/:id`
- `POST /api/v1/orders/:id/review`
- `POST /api/v1/orders/:id/accept`
- `POST /api/v1/orders/:id/reject`
- `POST /api/v1/orders/:id/cancel`
- `POST /api/v1/orders/:id/revalidate`
- `POST /api/v1/fulfillments/:id/prepare`
- `POST /api/v1/fulfillments/:id/ready`
- `POST /api/v1/fulfillments/:id/assign-courier`
- `POST /api/v1/fulfillments/:id/dispatch` (delivery orders only)
- `POST /api/v1/fulfillments/:id/collect` (pickup completion without courier assignment)
- `POST /api/v1/fulfillments/:id/deliver`
- `POST /api/v1/fulfillments/:id/fail`
- `GET /api/v1/courier/assignments`

## M6 integration seam

M6 will add sales, sale lines, invoices and physical issue documents. Its reservation-to-sale command must, in one `BEGIN IMMEDIATE` transaction, revalidate the order and reservation, lock exact batch allocations, create one sale/invoice, create one issue movement, mark the reservation consumed, update inventory projection, append audit and persist idempotency. M5 does not approximate this by calling separate sale and stock commands.
