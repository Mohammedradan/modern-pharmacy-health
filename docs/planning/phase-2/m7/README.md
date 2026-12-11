# M7 — Invoices, Payments, Cash Shifts and Customer Credit

**Branch:** `implementation/phase-2-m7-finance`  
**Baseline:** M0 financial model and merged M1–M6 identity, catalog, inventory, orders and operational sales.  
**Status:** implementation complete; 135 automated tests pass, fresh migration and idempotent rerun pass; final PR review/merge pending.  
**Scope:** invoice snapshots, payment capture/allocation, cashier shifts, cash movements and branch-scoped customer receivables. No general-ledger journals or tax/fiscal claims.

## Objective

Complete the settlement layer around M6 operational sales. A sale is not considered handed over merely because stock was issued: an invoice must be issued and its balance must be covered by posted payments or an authorized customer-credit balance. Cash and receivables are derived from immutable ledgers, never editable balances.

## Included

1. One immutable invoice per posted M6 sale, with branch-scoped numbering and copied line/currency snapshots.
2. Configurable payment methods independent of currency; same-currency settlement for M7, with FX settlement deferred.
3. Immutable posted payments and allocations to invoices, with duplicate external reference protection where configured.
4. Branch/currency cashboxes, cashier-owned open shifts, opening floats, payment receipts, expected cash, counted cash and controlled closing variances.
5. Branch/customer/currency accounts, immutable customer ledger entries and rebuildable balance projection.
6. Credit-limit checks and manager-approved, reasoned, one-use overrides.
7. Invoice settlement status derived from posted payment allocations and approved credit.
8. Fulfillment handover gate: order-linked sale requires an issued invoice and fully paid or approved-credit balance before dispatch/collection.
9. Authenticated APIs, idempotency, audit, resource ownership and concurrency/rollback tests.

## Non-negotiable invariants

- An invoice can only be issued from a posted sale; one invoice per sale.
- Invoice lines and currency minor-scale are copied from immutable sale snapshots; no recalculation of historical prices.
- M7 does not claim fiscal/e-invoice or Yemen tax compliance; tax remains zero/configuration-deferred until requirements are verified.
- Payment method is independent of currency. Payment currency must match invoice currency in M7.
- Posted payments and allocations are immutable. A payment cannot be allocated above its amount or an invoice above its outstanding balance.
- A sale cannot be marked paid because an order/fulfillment status changed. Only posted payment allocations settle money.
- Customer receivable is a ledger: invoice debit minus payment credit. The balance column is a projection only.
- Credit is allowed only for an active branch/customer/currency account with available limit, or a one-use manager override with reason and audit.
- Cash receipt requires an open shift owned by the cashier and a cashbox in the same branch/currency.
- Cashbox expected balance is derived from opening float and posted cash movements. No direct cashbox balance update exists.
- A shift can close once. Counted cash, expected cash and variance are immutable snapshots; non-zero variance requires manager approval and reason.
- Dispatch/collection of an order-linked sale requires an issued invoice and settlement status of paid or approved credit.
- Payment/cash/receivable records are not general-ledger journals. M8 owns balanced double-entry posting.
- No refunds, returns, credit notes or payment reversals are implemented in M7; they require a linked later reversal workflow.

## Explicitly deferred

- Double-entry chart of accounts, journals, accounting periods and financial statements (M8).
- Moving weighted average COGS valuation and inventory value ledger (M8).
- Cross-currency payments, exchange-rate settlement and FX gain/loss (M8).
- Taxes, fiscal invoices, e-invoicing and regulatory claims until local requirements are verified.
- Returns, refunds, payment reversals and credit notes (later returns milestone).
- Supplier invoices/payables and supplier payments (later purchasing-finance milestone).
- UI redesign; M7 first stabilizes APIs and ledgers.

## Acceptance gates

- Migration 0009 is fresh-installable and idempotent; backup/restore migration metadata expectations are updated.
- Invoice issue rejects non-posted sales and duplicate invoice creation; immutable invoice lines match sale lines exactly.
- Full payment, split payment and approved-credit invoice settlement are tested.
- Payment allocations cannot exceed payment or invoice balances; retries are idempotent.
- Duplicate external payment references cannot create duplicate settlements where uniqueness is configured.
- Cash payment requires the cashier's own open shift and matching cashbox currency.
- Cash shift expected amount reconciles to opening float and posted cash movements; close variance is explicit and auditable.
- Customer account balance equals invoice debits less payment credits; no direct balance editing.
- Credit limit, manager override reason, override reuse and branch/customer isolation are tested.
- Order fulfillment is blocked before invoice settlement and allowed after paid/approved-credit invoice.
- Failed invoice/payment/cash operations roll back all related ledger and projection writes.
- No payment or cash operation changes stock movements; no delivery operation changes payment or receivable ledgers.
- Legacy storefront routes and database remain unchanged.

## Delivery sequence

1. Add migration 0009 for invoices, methods, payments, allocations, cashboxes, shifts, movements, customer accounts and ledger entries.
2. Add payment-method seed/configuration and granular branch permissions.
3. Implement invoice issuance and same-currency payment allocation in one short transaction.
4. Implement cashier shift open/close and cash movement posting with reconciliation.
5. Implement customer account ledger, credit checks and one-use manager override.
6. Enforce invoice/settlement gate in M5 fulfillment after M6 sale conversion.
7. Add authenticated APIs, audit, idempotency, branch isolation and full regression tests.
8. Open PR, review CI and merge M7 before M8 accounting/costing.
