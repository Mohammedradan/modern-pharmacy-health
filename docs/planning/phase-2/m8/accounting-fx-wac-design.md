# M8 — Accounting, FX and WAC Design

## 1. Decisions and boundaries

M8 is the first true accounting milestone. M7 remains the operational source of invoices, payments, cash shifts and customer credit. M8 consumes those immutable events and creates accounting journals. It must not rewrite M7 documents or use mutable balances as source truth.

- Functional/base currency is the seeded YER currency.
- Every journal balances in YER minor units. Transaction currency amounts remain visible on each line.
- FX rates are explicit and directional. No reverse-rate inference, scraped rates or silent defaults.
- Invoice valuation is fixed at invoice issue. Payment valuation is fixed at receipt. The difference is realized FX.
- Inventory valuation is branch/product WAC; physical allocation remains batch/expiry FEFO.
- Tax remains zero/configurable until legal requirements are verified; do not invent local tax rules.

## 2. Proposed schema

### accounts
- id, branch_id nullable for shared system templates, code, name, account_type, normal_balance, parent_id, is_control, control_key, is_active, version_no, created_at, updated_at.
- Unique account code within branch. System accounts are protected from deletion and incompatible type changes.

### accounting_periods
- id, branch_id, starts_on, ends_on, status (open, closing, closed), closed_by, closed_at, reopened_by, reopened_at, reason.
- Non-overlapping date intervals per branch. Posting date must fall in an open period. Reopen requires owner/manager permission, reason and audit.

### exchange_rates
- id, from_currency, to_currency, rate_scaled, rate_scale, effective_at, source, approval_status, approved_by, approved_at, created_by, created_at.
- Rate definition: target major units = source major units × rate_scaled / 10^rate_scale.
- Immutable once approved. A correction is a new effective-dated row; historical documents keep their snapshot.

### journal_entries
- id, branch_id, journal_number, posting_date, source_type, source_id, posting_kind, status (draft, posted, reversed), description, currency_context, created_by, posted_by, created_at, posted_at, reversal_of_id.
- Unique source tuple (branch, source_type, source_id, posting_kind). Only posted entries are accounting truth.

### journal_lines
- id, branch_id, journal_entry_id, line_no, account_id, direction (debit, credit), transaction_currency, transaction_amount_minor, fx_rate_id, fx_rate_scaled, fx_rate_scale, base_amount_minor, memo, created_at.
- Base amount is a positive integer minor-unit value. Sum debit base amounts must equal sum credit base amounts exactly.
- Line currency and FX snapshot are immutable after posting.

### journal_sources
- id, branch_id, journal_entry_id, source_type, source_id, source_version, created_at.
- Unique source posting identity prevents double posting. Supports source completeness reconciliation.

### inventory_cost_balances
- branch_id, product_id, quantity_base, inventory_value_base_scaled, wac_unit_cost_scaled, last_unit_cost_scaled, updated_at, last_cost_event_id.
- Projection only; rebuildable from cost events.

### inventory_cost_events
- id, event_no, branch_id, product_id, source_type, source_id, event_type (receipt_in, issue_out, adjustment_in, adjustment_out, return_in, reversal), quantity_delta_base, unit_cost_scaled, value_delta_scaled, balance_quantity_after, balance_value_after, wac_after_scaled, occurred_at, created_by.
- Immutable, source unique by posting kind. Transfers within a branch are not valuation events.

### inventory_issue_costs
- id, branch_id, sale_issue_line_id, product_id, quantity_base, wac_unit_cost_scaled, cogs_value_scaled, base_currency, created_at.
- One immutable WAC cost snapshot per sale issue line. Does not modify M6 sale_issue_lines.

### invoice FX snapshot extension
- Add invoice base_currency, fx_rate_id, fx_rate_scaled, fx_rate_scale, fx_effective_at, total_base_minor.
- Snapshot at issue; never recalculate on later rate changes.

### payment FX snapshot extension
- Payments retain tender currency and amount. Add tender-to-base FX snapshot fields at posting.
- Payment allocation retains invoice amount and adds tender_equivalent_minor, base_cash_minor, base_receivable_minor, invoice FX snapshot, payment FX snapshot and realized_fx_base_minor.
- Invoice paid_minor is sum of invoice-currency allocations; payment tender amount is sum of tender-currency equivalents.

## 3. Chart of accounts baseline

Create branch-scoped account templates with configurable codes:
- Assets: cash-on-hand, bank, accounts-receivable, inventory, FX-clearing.
- Liabilities: goods-received-not-invoiced, tax-payable, customer-credit-liability where needed.
- Equity: owner-capital, retained-earnings, opening-balance-clearing.
- Income: sales-revenue, sales-discounts (contra-income), other-operating-income.
- Expenses: cost-of-goods-sold, inventory-variance, cash-over-short, realized-FX-loss, operating-expense.
- Other income: realized-FX-gain.

Posting rules reference account control keys, not hard-coded account IDs. A missing or inactive control account blocks posting.

## 4. Posting rules

| Source event | Debit | Credit |
|---|---|---|
| Posted goods receipt | Inventory | GRNI |
| Posted sale invoice | Accounts receivable or settlement-clearing | Sales revenue; tax payable only if configured |
| Cash payment | Cash-on-hand | Accounts receivable |
| Bank/card/wallet payment | Bank/clearing | Accounts receivable |
| Customer credit override | No journal by itself; invoice receivable is recognized through invoice issue | No journal by itself |
| Sale stock issue | Cost of goods sold | Inventory |
| Inventory gain adjustment | Inventory | Inventory variance gain |
| Inventory loss adjustment | Inventory variance loss | Inventory |
| Realized FX gain | FX settlement clearing | Realized FX gain |
| Realized FX loss | Realized FX loss | FX settlement clearing |
| Cash shift variance | Cash or cash-over-short | Cash-on-hand |
| Payment reversal | Reverse original payment allocation with linked journal | Original cash/bank and receivable accounts |

All journal lines are converted to base currency at the source event's stored rate snapshot. Journal entry is posted only after line totals balance.

## 5. FX settlement arithmetic

For invoice currency I and payment currency P:
1. At invoice issue, snapshot I→base rate R_i and compute invoice base value using BigInt half-even rounding.
2. At payment receipt, snapshot P→base rate R_p.
3. The command receives explicit invoice-currency allocation amount A_i.
4. Compute tender equivalent A_p using A_i × (I→base rate) / (P→base rate), adjusted for currency minor scales and deterministic rounding.
5. Require sum of A_p equals the payment tender amount exactly; reject unallocated residual/overpayment.
6. Compute base receivable settled from invoice snapshot and base cash received from payment snapshot.
7. Realized FX difference = base cash received − base receivable settled. Positive/negative direction selects FX gain/loss account.
8. Store both original rates, scales, timestamps and calculated values on the allocation. Later rate changes do not reprice it.

If no approved effective rate exists for either direction, reject the cross-currency settlement. No triangulation through an implicit third currency.

## 6. WAC arithmetic

Represent:
- quantity in integer base units;
- unit cost as scaled integer (six decimal places);
- total inventory value as integer base-currency scaled value.

For a receipt:
- accepted quantity = received base quantity − rejected base quantity;
- receipt value = accepted quantity × unit cost scaled;
- new WAC = roundHalfEven((old value + receipt value) / (old quantity + accepted quantity)).

For an issue:
- cost = issue quantity × current WAC;
- new quantity = old quantity − issue quantity;
- new value = old value − cost;
- WAC remains unchanged unless quantity becomes zero; last cost is retained for future approved gain adjustments.

Use checked BigInt multiplication/division and reject values that cannot fit SQLite INTEGER after conversion. Deterministic half-even rounding is applied once at defined valuation boundaries.

## 7. Transaction boundaries

### Post accounting source
- Begin immediate transaction.
- Re-read source state and posting period.
- Check unique source posting key.
- Resolve active control accounts and posting rule version.
- Build journal lines from immutable source snapshots.
- Validate each line and exact base debit/credit equality.
- Insert journal header, lines and journal-source link.
- Mark journal posted and append audit event.
- Commit; any failure rolls back all journal writes.

### WAC receipt/issue
- Begin immediate transaction before final stock/cost read.
- Re-read inventory cost balance and immutable source movement.
- Compute cost event with BigInt.
- Insert cost event and update projection atomically.
- For sale issue, insert inventory_issue_costs and corresponding COGS/inventory journal in the same transaction.
- Reject duplicate source or negative quantity/value.
- Commit.

### Reconciliation
- Read-only compare cost-event replay with inventory_cost_balances.
- Compare inventory valuation with GL inventory control account.
- Compare sale issue costs with COGS journals.
- Compare invoice/payment allocations with AR and cash/bank journals.
- Report source IDs and exact differences; no silent mutation.

## 8. Permissions

- accounting.account.read/manage
- accounting.period.read/manage/close/reopen
- accounting.journal.read/post/reverse
- accounting.reconcile
- finance.fx.read/manage/approve
- inventory.cost.read/reconcile
- inventory.valuation.rebuild (owner-only emergency with dry-run, reason and audit)

Cashiers cannot edit accounts, periods, journals or FX rates. Accountants may review and reconcile; manager/owner approval is required for period reopen and valuation rebuild.

## 9. Test matrix

- Journal balances exactly; one-minor-unit imbalance rejected.
- Duplicate source event cannot post twice.
- Closed-period posting rejected; reopen requires permission, reason and audit.
- Posted journal and line update/delete rejected; reversal is linked and balanced.
- Account control mappings missing/inactive block source posting.
- FX effective selection, direction, scale, approval and rounding tie cases.
- Cross-currency payment: invoice 100 USD at issue rate; partial tender in YER at later rate; correct realized FX; exact tender allocation.
- FX change after invoice/payment does not change snapshots or journals.
- WAC receipt 10@100 + 10@200 = 150; issue 5 => COGS 750, remaining 15 units/value 2250.
- FEFO batch allocation remains independent of WAC.
- Quarantine/rejected receipt excluded until inspection release; release restores value at the original batch cost.
- Customer return/credit-note workflow is deferred to M9; until then, invoiced sales cannot be reversed through a stock-only endpoint. Pre-invoice stock-movement reversals use the original immutable issue/receipt cost events.
- Inventory transfer within branch leaves WAC unchanged.
- Adjustment gain/loss and movement reversal preserve valuation.
- WAC event replay equals projection; GL inventory and COGS control accounts reconcile.
- Cash payment movements and cash-shift variances have matching journals; opening float remains an internal shift movement. Full cashbox/bank subledger reconciliation is deferred.
- Backup/restore reproduces journal balances and WAC projection exactly.
