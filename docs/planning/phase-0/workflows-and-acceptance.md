# Workflows, Controls, and Acceptance Tests

**Version:** 1.1  
**Status:** Approved planning baseline

## 1. Purchase-to-stock workflow

1. Create a draft purchase order.
2. Add products, purchase units, quantities, prices, and expected delivery.
3. Submit for approval where required.
4. Record goods receipt, actual quantities, batch/expiry data, and source costs.
5. Validate discrepancies and over-receipt permissions.
6. Approve receipt.
7. In one transaction, post branch-scoped physical stock movements and update any stock projection.
8. Record supplier invoice separately when received.
9. Allocate directly attributable freight/transport costs proportionally across eligible lines at purchase approval; record non-allocable costs as operating expenses.
10. Record full/partial supplier payment and allocate it to invoice.
11. For purchase returns, reference original receipt/invoice and specific batches; value returned quantity at original acquisition cost and recalculate moving average for remaining stock.

**Acceptance checks**
- Draft receipt does not affect stock; approval posts exactly once.
- Partial receipts and batch/expiry capture work.
- Purchase return uses original batch/receipt acquisition cost, not current average.
- Moving average is recalculated correctly after return.
- Allocable landed costs distribute proportionally and reconcile to the purchase total; non-allocable costs are expenses.
- Negative stock is rejected.
- Supplier balance reconciles to invoices, credit notes, and payments.
- Retrying approval does not duplicate stock or cost allocations.

## 2. Sale workflow

1. Open/resume cashier shift.
2. Start draft sale.
3. Search by barcode, SKU, or product name.
4. Select sale unit and quantity.
5. Convert exactly to the product's smallest stock unit using stored integer conversion factors.
6. Validate price, discount authority, branch scope, and availability.
7. Allocate eligible batches by FEFO.
8. Select customer and payment method/currency.
9. Record payment and remaining receivable as applicable.
10. Post sale atomically.
11. Display/print committed invoice.

**Acceptance checks**
- Expired, blocked, recalled, or otherwise ineligible batches are never allocated.
- A line can allocate across multiple batches.
- Two concurrent sales cannot oversell the last available unit.
- Repeated commit request cannot create a second sale.
- Stock issue, payment, receivable, and accounting effects are consistent.
- Failed transaction leaves no partial posted effects.
- Unit conversion test: receive 10 cartons, each containing 10 strips, each strip containing 10 tablets (1,000 tablets total); sell 2 strips and 1 tablet. The stock ledger decreases by exactly 21 tablets, and the invoice retains the entered sale quantity as 2 strips plus 1 tablet with the historical conversion factors.
- A non-splittable product rejects a fractional sale unit.
- Scaled unit cost calculations retain 6 decimal places and follow the documented half-to-even rounding policy; posted monetary totals reconcile to currency minor units.

## 3. Sale return workflow

1. Locate original posted sale.
2. Calculate quantity still eligible for return.
3. Select returned items and original batch where traceable.
4. Record reason and inspection outcome.
5. Approve return.
6. Keep returned goods quarantined/non-saleable by default.
7. Restock only items explicitly inspected and approved as saleable.
8. Record credit note/receivable adjustment and any actual refund as separate linked financial events.
9. Link all resulting movements and payments to the return.

**Acceptance checks**
- Returned quantity cannot exceed sold quantity less prior returns.
- Damaged, expired, recalled, or uncertain items do not increase saleable stock.
- Original invoice valuation/currency is preserved on the credit note.
- Refund uses actual settlement currency/rate and records any FX difference.
- Refund cannot exceed refundable amount.
- Original sale remains unchanged and auditable.

## 4. Stock count and balance integrity workflow

1. Create branch/location-scoped count session.
2. Capture counted quantities in product base stock units, preserving entered units where used.
3. Compare physical count with expected ledger balance.
4. Review variances and reasons.
5. Obtain approval for material adjustments.
6. Post adjustment movements.
7. Produce variance and reconciliation reports.

**Acceptance checks**
- Draft counts do not change stock.
- Approval creates traceable adjustment movements with actor, timestamp, reason, and source.
- No ordinary API permits direct overwrite of on-hand balance.
- Repeated approval does not duplicate adjustments.
- Recalculated ledger balances match the balance projection.
- Tampering with a projection is detected by reconciliation and corrected only through controlled rebuild, not by silently changing the ledger.

## 5. Online order, reservation, and connectivity workflow

1. Receive an order from storefront or authorized operator.
2. Validate order items and applicable prescription requirements.
3. Local server validates branch availability and creates an expiring reservation.
4. Prepare and dispatch order.
5. On successful completion, create/link exactly one sale.
6. Atomically consume reservation and post physical stock issue once.
7. On cancellation or TTL expiry, release active reservation once and record status/audit event.

**Acceptance checks**
- Order creation alone creates no sale or revenue.
- Reservation reduces available-to-promise but does not create a physical stock issue or revenue.
- Reservation acceptance is confirmed only after local server commit.
- Reservation TTL expiration releases the hold once; repeated expiry workers do not duplicate release.
- Cancellation releases active reservation once.
- Completion cannot create duplicate sales.
- Reservation-to-sale conversion does not double-deduct stock.
- Offline scenario: disconnect external Internet while LAN/server remain available; local POS sale succeeds and commits locally. An order arriving late from an external service is not auto-confirmed. After reconnection it is revalidated against current on-hand and reservations. If the local sale consumed the units, no negative stock is allowed; the order is flagged for staff review and can be substituted/partially fulfilled/cancelled with customer notification.
- An Internet outage never causes the system to claim that an external reservation was confirmed when the local server did not record it.

## 6. Cash shift and payment workflow

1. Cashier opens branch-scoped shift with opening float by currency/payment method as supported.
2. Receipts and permitted payouts are linked to business documents.
3. Cashier requests shift closure.
4. System calculates expected cash by currency and payment method.
5. Cashier enters counted amounts.
6. Variances require reason and, where configured, manager approval.
7. Shift closes and summary becomes immutable.

**Acceptance checks**
- Cashier cannot close another user's shift without permission.
- Every cash movement has a source and branch.
- Payment method is distinct from currency.
- Repeated close request does not duplicate closing record.
- Expected and counted balances are preserved.
- Cross-currency settlement records actual rate and base equivalent.

## 7. Currency, receivable, and FX workflow

1. Configure currencies and minor-unit precision.
2. Record exchange rate with effective timestamp, direction, and source/note.
3. Post document in original currency and persist original/base values and applied rate.
4. For later payment, record actual settlement date, currency, rate, and amount.
5. Calculate realized FX difference under the defined accounting rule.
6. For return, create credit note against original document valuation; record cash refund separately at actual settlement rate/currency.

**Acceptance checks**
- Updating rates does not change historical transactions.
- Receivable retains original denomination until settlement.
- Payment records actual settlement rate and recognizes FX gain/loss where applicable.
- Return credit note preserves original sale currency/valuation.
- A refund in a different currency or at a different rate is a separate settlement and records FX difference.
- Currency precision and deterministic rounding are respected.
- Reports distinguish original-currency and base-currency totals.

## 8. Audit and authorization tests

For every sensitive endpoint:
- Anonymous request is rejected.
- Authenticated user without permission is rejected.
- Authorized user can perform the operation.
- Direct API calls cannot bypass UI restrictions.
- Sensitive override records actor, timestamp, branch, reason, entity, and old/new values or structured diff.
- Application APIs cannot update/delete existing audit entries.
- Price changes, exceptional discounts, batch/expiry changes, stock adjustments, reversal, user/permission changes, controlled-product dispensing, and prescription links are audited as applicable.
- Deactivated users cannot start new sessions.
- User cannot access another branch's operational data without explicit assignment.

## 9. Network, concurrency, and resilience tests

- Core workflows function with external Internet disconnected.
- Multiple clients use the same local server and central database.
- A client disconnect does not imply a transaction failed; client can safely query/retry using same idempotency key.
- Server restart does not lose committed transactions.
- Server/LAN outage is clearly reported and does not produce fake success.
- Reservation and sale race conditions never oversell stock.
- Branch-scoped records cannot be cross-linked between branches.
- Backup/restore passes on a clean test instance.

## 10. Backup and restore drill

1. Create a consistent SQLite backup while the application is actively serving requests.
2. Verify backup integrity.
3. Restore it into a clean isolated test environment.
4. Apply/verify schema version and migrations.
5. Verify key record counts, foreign-key integrity, and representative sales, payments, batches, stock balances, customer/supplier balances, and audit records.
6. Measure actual recovery time and data-loss window against RTO 2 hours and RPO 15 minutes.
7. Record evidence, failures, and corrective actions.

**Acceptance checks**
- Local backup runs at least every 15 minutes and failures/age are monitored.
- Separate physical copy is created and readable.
- Cloud backup is encrypted before upload and retries after Internet returns.
- Cloud delay does not stop local backups.
- Restore test succeeds; a file's mere existence is not proof of recoverability.
- Encryption keys are recoverable independently of the backup storage.

## 11. Minimum automated test layers

1. Unit tests for money, 6-decimal scaled cost, half-even rounding, FX, exact unit conversion, FEFO, and permission evaluation.
2. Service tests for sale, receipt, purchase return costing, landed costs, sales returns, payments, reservations, and order completion.
3. Database integration tests for constraints, rollback, concurrency, branch isolation, and idempotency.
4. API tests for authentication, authorization, audit append-only behavior, and prevention of direct balance edits.
5. End-to-end tests for cashier, inventory, online-order conflict, and return workflows.
6. Repeatable backup/restore drill scripts with measured RPO/RTO evidence.

## 12. Definition of done for each module

A module is complete only when requirements and states are documented; server-side validation and authorization exist; constraints and migrations are included; audit trail is present; failure/retry behavior is tested; automated tests pass; Arabic RTL interface is usable; branch scope is enforced; backup/recovery obligations are met; and no unresolved critical data-integrity defect remains.
