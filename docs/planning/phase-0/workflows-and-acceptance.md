# Workflows, Controls, and Acceptance Tests

**Version:** 1.0  
**Status:** Draft for review

## 1. Purchase-to-stock workflow

1. Create a draft purchase order.
2. Add products, units, quantities, prices, and expected delivery.
3. Submit for approval where required.
4. Record a goods receipt, including actual quantities and batch/expiry data.
5. Validate discrepancies and over-receipt permissions.
6. Approve the receipt.
7. In one transaction, post receipt stock movements and update any stock projection.
8. Record supplier invoice separately when received.
9. Record full or partial payment and allocate it to the supplier invoice.
10. For returns, reference the original receipt/invoice and the relevant batch.

**Acceptance checks**
- Partial receipts are supported.
- A draft receipt does not affect stock.
- Approval posts stock once only.
- Retrying approval does not duplicate stock.
- Batch and expiry data are retained.
- Supplier balance reconciles to invoices, credits, and payments.

## 2. Sale workflow

1. Open or resume a cashier shift.
2. Start a draft sale.
3. Search by barcode, SKU, or product name.
4. Select unit and quantity.
5. Validate price, discount authority, and availability.
6. Allocate eligible batches by FEFO.
7. Select customer and payment method.
8. Record payment and remaining receivable as applicable.
9. Post the sale atomically.
10. Print or display the committed invoice.

**Acceptance checks**
- Expired and blocked batches are never allocated.
- A line may be allocated across multiple batches.
- Two concurrent sales cannot oversell the last available unit.
- A repeated commit request cannot create a second sale.
- Stock issue, payment, receivable, and accounting effects are consistent.
- A failed transaction leaves no partial posted effects.

## 3. Sale return workflow

1. Locate the original posted sale.
2. Calculate the quantity still eligible for return.
3. Select returned items and batch information.
4. Record reason and inspection outcome.
5. Approve return.
6. Restock only items explicitly classified as saleable.
7. Record refund or customer balance adjustment.
8. Link all resulting movements and payments to the return.

**Acceptance checks**
- Returned quantity cannot exceed sold quantity less prior returns.
- Damaged items do not increase saleable stock.
- Refund cannot exceed the refundable amount.
- The original sale remains unchanged and auditable.

## 4. Stock count workflow

1. Create a count session and define scope.
2. Capture counted quantities.
3. Compare physical count with expected stock.
4. Review variances and reasons.
5. Obtain approval for material adjustments.
6. Post adjustment movements.
7. Produce a variance report.

**Acceptance checks**
- Draft counts do not change stock.
- Approval creates traceable adjustment movements.
- Repeated approval does not duplicate adjustments.
- Reconciliation shows ledger and balance projection agree.

## 5. Online order workflow

1. Receive an order.
2. Validate order items and applicable prescription requirements.
3. Confirm availability.
4. Reserve stock when the order is accepted.
5. Prepare and dispatch the order.
6. On successful completion, create/link exactly one sale.
7. Consume reservation and post stock issue exactly once.
8. On cancellation or expiry, release reservation.

**Acceptance checks**
- Order creation alone creates no sale revenue.
- Reservation reduces available-to-promise but does not create a sale issue.
- Cancellation releases the active reservation once.
- Completion cannot create duplicate sales.
- Reservation-to-sale conversion does not double-deduct stock.

## 6. Cash shift workflow

1. Cashier opens shift with an opening float.
2. Receipts and permitted payouts are linked to business documents.
3. Cashier requests shift closure.
4. System calculates expected cash by currency/payment method.
5. Cashier enters counted amounts.
6. Variances require a reason and, where configured, manager approval.
7. Shift is closed and its summary becomes immutable.

**Acceptance checks**
- A cashier cannot close another user's shift without permission.
- Every cash movement has a source.
- Repeated close requests do not duplicate closing records.
- Expected and counted balances are preserved.

## 7. Currency workflow

1. Configure currencies and precision.
2. Record exchange rate with effective timestamp, direction, and source/note.
3. Select transaction currency.
4. Calculate and persist original and base amounts using the defined rounding policy.
5. Preserve the applied rate on the posted document/payment.
6. Record realized exchange differences where policy requires.

**Acceptance checks**
- Historical transactions remain unchanged when rates are updated.
- Currency precision is respected.
- Cross-currency settlement records the applied rate.
- Rounding is deterministic and tested.
- Reports identify whether values are original-currency or base-currency totals.

## 8. Authorization tests

For every sensitive endpoint:
- Anonymous request is rejected.
- Authenticated user without permission is rejected.
- Authorized user can perform the operation.
- Direct API calls cannot bypass UI restrictions.
- Sensitive override records actor, timestamp, and reason.
- Deactivated users cannot start new sessions.

## 9. Network and resilience tests

- Core workflows function with external internet disconnected.
- Multiple clients can use the same local server.
- A client disconnect does not imply a transaction failed; the client can safely query/retry using the same idempotency key.
- Server restart does not lose committed transactions.
- Server/LAN outage is clearly reported and does not produce fake success.
- Backup and restore pass on a clean test instance.

## 10. Minimum automated test layers

1. Unit tests for money, exchange rates, unit conversion, FEFO, and permission evaluation.
2. Service tests for sale, receipt, returns, payments, and order completion.
3. Database integration tests for constraints, rollback, concurrency, and idempotency.
4. API tests for authentication and authorization.
5. End-to-end tests for critical cashier and inventory workflows.
6. Backup/restore verification tests or documented repeatable test scripts.

## 11. Definition of done for each module

A module is complete only when:
- Requirements and states are documented.
- Server-side validation and authorization exist.
- Database constraints and migrations are included.
- Audit trail is present for sensitive actions.
- Failure and retry behavior is tested.
- Automated tests pass.
- Arabic RTL interface is usable.
- No unresolved critical data-integrity defect remains.
