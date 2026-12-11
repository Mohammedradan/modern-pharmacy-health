# M7 — Financial Settlement Transaction Design

## 1. Document and status model

M6 sale status remains the operational stock boundary (`draft → posted`). M7 adds one invoice per posted sale. Invoice issue is a separate immutable document event; invoice settlement is derived from posted payment allocations and approved credit.

Invoice fields snapshot branch, sale, customer, currency code, currency minor-scale, totals, invoice number, issue timestamp and issuer. Invoice lines copy sale product/unit/quantity/price/discount/tax/total snapshots exactly. No historical sale line is recalculated.

## 2. Invoice issue and settlement

Invoice issue runs in one SQLite write transaction:
1. authenticate actor, branch and invoice permission;
2. verify the sale is posted and has its unique M6 stock issue;
3. reject if an invoice already exists;
4. copy immutable sale and line snapshots;
5. validate payment instructions and active payment methods;
6. create posted payment records and allocations for any tender supplied;
7. create cash movements for cash methods, requiring the cashier's open shift and matching cashbox;
8. if outstanding remains, require a customer account in the same branch/currency and enforce its credit limit or consume a one-use manager override;
9. post customer ledger debit for invoice total and credits for payments; update rebuildable account balance;
10. derive invoice settlement status and append audit/idempotency records;
11. commit.

A fully paid invoice has zero outstanding. A credit invoice has a positive outstanding amount recorded in the customer ledger and within an approved credit limit. Partial tender plus credit is permitted only when the residual is covered by approved credit. Anonymous/walk-in invoices must be fully paid in M7.

## 3. Payments and allocations

Payment methods are configurable and independent of currency (cash, bank transfer, mobile wallet, card, etc.). Each method declares whether it requires a cash shift and whether external reference uniqueness is required.

M7 initially supports same-currency payment only. For each payment:
- amount is a positive integer in invoice currency minor units;
- payment method is active and allowed for the branch;
- allocations sum exactly to the payment amount for invoice settlement (unapplied credit is not supported in M7);
- total allocated to an invoice never exceeds its remaining amount;
- external references are unique per configured method/provider where required;
- posted payments and allocations are immutable.

Payment records do not change stock. Payment status is not an order/fulfillment status. Refund/reversal requires a future linked workflow and is not simulated by editing a payment.

## 4. Cashbox and shift ledger

A cashbox belongs to one branch and one currency. A shift belongs to one cashier and one cashbox:
`open → closed`. Only one open shift per cashier/cashbox is allowed.

Cash movements are append-only:
- opening float;
- payment receipt;
- approved payout/adjustment only when its later policy is implemented.

Expected cash is calculated as opening float plus posted inflows minus posted outflows. Closing records expected amount, counted amount, variance, cashier, close timestamp and manager approval when variance is non-zero. No cashbox balance is directly mutated.

## 5. Customer credit ledger

A customer account is branch/customer/currency scoped. It contains a credit limit and a cached balance. Immutable ledger entries represent:
- invoice debit for the invoice total;
- payment credit for amounts allocated to that invoice.

The account projection must reconcile to the sum of ledger entries. Credit decision is evaluated under the same transaction as invoice issue. An override includes requested exposure, approver, reason, expiry/one-use scope and audit record; it cannot be reused for another invoice.

## 6. Fulfillment handover gate

After M6 order conversion, the order's sale and issue are posted, but fulfillment must not dispatch/collect until:
- a unique invoice exists for that sale;
- invoice is settled by posted payment allocations, or its remaining balance is approved customer credit;
- invoice and sale belong to the same order/branch.

Delivery events remain status-only. They never create payment or stock issue.

## 7. Accounting and currency boundaries

M7 provides operational invoices, payments, cash and customer receivables only. It does not post double-entry journals or financial statements. M7 payment currency must equal invoice currency. Cross-currency settlement, FX snapshots and gain/loss are M8. Tax remains zero until a verified configurable tax policy is approved; no fiscal-compliance claim is made.

## 8. Initial endpoints

- `POST /api/v1/sales/:id/invoice` — issue invoice and optionally settle with tender/approved credit.
- `GET /api/v1/invoices/:id` — read invoice, allocations and settlement state.
- `POST /api/v1/payment-methods` — manager configures a method.
- `POST /api/v1/cashboxes` — create branch/currency cashbox.
- `POST /api/v1/cash-shifts/open` and `POST /api/v1/cash-shifts/:id/close`.
- `GET /api/v1/cash-shifts/:id` — expected movement summary.
- `GET /api/v1/customer-accounts/:id` — read ledger and balance.
- `POST /api/v1/customer-accounts` — create or configure branch customer credit account.
- `POST /api/v1/credit-overrides` — manager creates one-use credit approval.

Every mutation requires session, Origin, CSRF, branch membership, granular permission and Idempotency-Key.
