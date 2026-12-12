# M8 — General Ledger, FX Settlement and Inventory Valuation

**Integration:** PR #34 and PR #35 merged into `main`; legacy implementation branch is superseded.  
**Baseline:** merged M1–M7 platform, catalog, inventory, orders, sales, invoices, payments, cash shifts and customer credit.  
**Status:** complete and integrated into `main`; 187 automated tests pass, and fresh migration plus idempotent rerun pass.  
**Migrations:** M8 base schema in `0010_accounting_fx_wac.sql`; compatibility and hardening in `0017_m8_accounting_hardening_compat.sql`, `0018_cash_variance_account.sql` and `0019_wac_event_sequence.sql` (M9 migrations `0011`–`0016` remain intact).  
**Scope:** balanced double-entry accounting, accounting periods, exchange-rate snapshots and realized FX, moving weighted-average inventory costing, linked reversals and source-event reconciliation.

## Objective

Make every posted financial and inventory value traceable to immutable business source events. M8 adds the accounting and valuation layer without turning operational balances into writable truth. It must preserve original transaction currency and historical FX, value stock at moving weighted average, and create balanced base-currency journals exactly once.

## Included

1. Configurable chart of accounts with account type, normal balance, control-account mapping and posting eligibility.
2. Open/closed accounting periods with controlled close/reopen permissions and posting-date validation.
3. Journal headers and lines with immutable posted entries, exact debit/credit equality in base accounting currency, and unique source-event posting.
4. Effective-dated directional FX rates with source, approval, timestamp, scale and immutable transaction snapshots.
5. Invoice base-currency valuation at issue and payment-time FX snapshots.
6. Cross-currency payment allocation against invoice currency, using exact integer arithmetic and explicit conversion snapshots.
7. Realized FX gain/loss at settlement; original invoice valuation remains immutable.
8. Moving weighted-average cost per branch/product in base currency, with immutable cost events for receipt, issue, adjustment and return disposition.
9. Cost-of-goods-sold snapshots for M6 sale issues, using the WAC in force at issue time.
10. Journal posting rules for sales/invoices, payments, cash movements, inventory receipts/issues/adjustments, FX and credit movements.
11. Read-only reconciliation for journals, source events, customer ledgers, cash movements and inventory valuation.
12. Backup/restore regression for journal and cost-ledger integrity.
13. Immutable account-version snapshots, owner-only WAC rebuild permission and bounded opening periods.
14. Valuation-safe movement reversals with linked journal reversals and immutable sale issue cost reversals.
15. Cash over/short journal postings and deterministic per-product WAC event sequencing.

## Non-negotiable invariants

- YER remains the initial base accounting currency unless a controlled migration changes it before production.
- Every posted journal balances exactly in base-currency minor units; never use floating point.
- Journal lines preserve transaction currency, original amount, rate snapshot and base debit/credit values.
- Posted journal headers/lines are immutable. Corrections use linked reversal journals, never edits/deletes.
- A source event can produce at most one journal for each posting kind.
- A source event cannot post to a closed accounting period.
- FX rates are directional and effective-dated; reverse rates are not inferred.
- Invoice base value is fixed at issue using the invoice FX snapshot. Settlement uses payment-time FX; the difference is explicit realized FX gain/loss.
- Cross-currency allocation must reconcile exactly: payment tender amount equals sum of tender-equivalent allocations; invoice allocation cannot exceed outstanding amount.
- Historical invoice, payment and journal snapshots never reprice when a rate changes.
- WAC uses exact integer/scaled arithmetic. Quantity is integer base units; unit cost is scaled integer; value calculations use BigInt and deterministic rounding.
- Receipt cost increases WAC only for accepted saleable quantity. Quarantine/rejected stock does not enter saleable valuation until explicitly released.
- Sale issue consumes the current WAC value, not the original batch receipt unit cost. Batch/expiry FEFO allocation remains unchanged.
- Internal location transfers within a branch do not create a new branch-level inventory value or artificial profit/loss.
- Stock returns remain quarantined until inspection. Their cost is restored using the original issue cost snapshot when approved.
- Inventory value, COGS, receivables, cash and FX balances are projections derived from immutable source events and journals.
- No journal is created from a draft, failed, cancelled or idempotently replayed source event.

## Accounting model

- Base currency: YER, with currency minor-unit scale from M1.
- Journal balance is evaluated in base minor units, while each line retains transaction currency and amount.
- Account classes: asset, liability, equity, income, expense, contra-asset and clearing.
- Control accounts: cash by cashbox/currency, bank clearing, accounts receivable, inventory, GRNI, sales revenue, sales discounts, tax payable, COGS, inventory variance, realized FX gain/loss and retained earnings.
- Posting rules are versioned/configurable and never silently change historical journals.
- Accounting periods are branch-scoped; no backdated posting into a closed period.

## FX model

- Store explicit from-currency/to-currency rates, scaled integer numerator, decimal scale, effective timestamp, source and approver.
- Invoice issue snapshots invoice currency to base rate.
- Each payment snapshots tender currency to base rate at receipt time.
- For each payment allocation, store invoice-currency allocated amount, tender-currency equivalent, base-currency tender value, base-currency receivable value, both rate snapshots and realized FX difference.
- Multi-currency payments are allowed only when the exact allocation totals reconcile and an effective approved rate exists for each conversion.
- No external rate scraping or implicit market-rate assumptions.

## WAC model

- One valuation balance per branch/product in base currency, independent of FEFO batch selection.
- Receipt event: add accepted quantity and accepted extended cost; recompute weighted average.
- Issue event: subtract issued quantity at current WAC; record COGS and remaining value.
- Loss adjustment: remove quantity at current WAC. Gain adjustment: add quantity at approved current WAC unless an explicit cost is supplied and approved.
- Internal transfer: no branch-level WAC change.
- Return approval: restore quantity at original sale issue cost snapshot; until approval, quarantine is excluded.
- Reversals use original cost snapshots, not current WAC.
- WAC projection can be rebuilt from immutable cost events; discrepancies are reported before any rebuild.

## Explicitly deferred

- Full tax/fiscal invoice compliance until authoritative Yemen requirements are confirmed.
- Supplier invoice matching, accounts payable ageing and supplier settlement.
- Bank statement import, automated payment gateway settlement and external FX feeds.
- Consolidated multi-branch financial statements; M8 journals remain branch-scoped.
- Budgeting, payroll, fixed assets and advanced financial reporting.

## Acceptance gates

- Fresh migration and idempotent rerun pass.
- Chart-of-accounts seed is balanced, branch-safe and editable only through authorized versioned configuration.
- Journal creation rejects unequal debit/credit totals, invalid account types, closed periods and duplicate sources.
- Posted journals and lines reject UPDATE/DELETE; reversal journal links to original and balances.
- Every M7 invoice, payment and cash source posts exactly once; failed source posting rolls back all journal writes.
- Cross-currency payment uses approved effective rates, exact integer conversion and immutable snapshots.
- Realized FX gain/loss reconciles to base-currency cash value less base-currency receivable value.
- Changing a later FX rate does not alter existing invoice/payment/journal snapshots.
- Receipt WAC test: initial 10 units at 100, receive 10 at 200 => WAC 150; issue 5 => COGS 750, remaining value 2250.
- FEFO remains independent from WAC; issue lines record selected batch and WAC cost.
- Quarantine/rejected quantities do not enter valuation; approved returns restore original issue cost.
- Reversal/adjustment cost events are unique and cannot be replayed.
- Inventory valuation projection reconciles to cost-event ledger and GL inventory control account.
- COGS subledger reconciles to GL COGS account.
- Customer ledger, invoice balances, payment allocations, cash movements and journals reconcile.
- Concurrent payment and inventory posting cannot create negative balances or duplicate source journals.
- Backup/restore verifies SQLite integrity, foreign keys, journal balance, source uniqueness and WAC rebuild equality.
- CI, migration and all regression suites pass before PR merge.

## Completion record

- PR #34 restored the missing accounting service/API layer on the current M9 schema.
- PR #35 completed WAC-safe movement reversals, quarantine release valuation, cashier variance journals and deterministic WAC event sequencing.
- Final validation: 187 tests passed with zero failures; fresh database migration and idempotent rerun passed.
- Legacy PR #18 is superseded by the integrated changes and is retained only until its closure/branch cleanup is verified.

## Implementation sequence (completed)

1. Freeze M8 account mapping, posting rules, base-currency and FX rounding policy.
2. Add migration 0010 for accounts, periods, FX rates/snapshots, journal headers/lines/source links, WAC balances/events and valuation issue snapshots.
3. Implement exact BigInt money/FX/WAC primitives with overflow and rounding boundary tests.
4. Implement journal engine and source-event posting registry.
5. Add invoice/payment FX settlement support and realized FX postings.
6. Integrate WAC receipt/issue/adjustment/return events and inventory/COGS journals.
7. Add reconciliation read models and operational reports.
8. Add migration/service/API/concurrency/recovery tests, run CI, open PR and merge only after full acceptance.
