# M8 — General Ledger, FX Settlement and Inventory Valuation

**Branch:** implementation/phase-2-m8-accounting-fx-wac  
**Baseline:** M1–M7 are merged into `main`; M8's initial implementation was merged in PR #13.  
**Status:** implementation and hardening complete; final branch validation and follow-up merge are pending.  
**Migration:** `0010_accounting_fx_wac.sql`  
**Scope:** balanced double-entry accounting, accounting periods, approved FX snapshots, moving weighted-average inventory costing, linked reversals and source-event reconciliation.

## Objective

Make posted financial and inventory values traceable to immutable business source events. M8 adds the accounting and valuation layer without turning operational balances into writable truth. It preserves original transaction currency and historical FX, values stock at moving weighted average, and creates balanced base-currency journals exactly once.

## Implemented

1. Branch-scoped chart of accounts with account type, normal balance, control mapping, sequential immutable configuration versions and system-account protections.
2. Branch-scoped accounting periods with overlap prevention, controlled close/reopen, reason capture and posting-date validation.
3. Journal headers, lines and source links; exact debit/credit equality; source/posting-kind uniqueness; immutable posted journals; linked reversal journals.
4. Effective-dated directional FX rates with maker/checker approval, immutable approved rates and transaction snapshots.
5. Invoice base-currency valuation at issue and payment-time FX snapshots.
6. Cross-currency payment allocation against invoice currency, using exact integer arithmetic and stored conversion snapshots.
7. Realized FX gain/loss postings; original invoice valuation remains immutable.
8. Moving weighted-average cost per branch/product in base currency, with ordered immutable cost events for receipt, issue, adjustment, quarantine release and stock-movement reversal.
9. COGS snapshots for M6 sale issues, using the WAC in force at issue time; immutable reversal snapshots offset reversed sale issues.
10. Journal posting for invoice issue, payment settlement, cash-shift variance, inventory receipt, sale issue, adjustments and linked reversals.
11. Read-only APIs for chart, account versions, periods, journals, trial balance, reconciliation and inventory valuation.
12. Owner-only WAC projection rebuild with mandatory reason, idempotency and audited dry-run/apply modes.
13. Reconciliation checks for journal balance, inventory events/GL, COGS/GL, receivables, realized FX, customer ledgers, and missing source journals/cash movements.
14. Verified backup/restore regression covering journal and WAC ledger integrity.

## Non-negotiable invariants

- YER remains the initial base accounting currency unless a controlled migration changes it before production.
- Every posted journal balances exactly in base-currency minor units; floating point is never used.
- Journal lines preserve transaction currency, original amount, approved rate snapshot and base debit/credit values.
- Posted journal headers/lines are immutable. Corrections use linked reversal journals, never edits/deletes.
- A source event can produce at most one journal for each posting kind.
- A source event cannot post to a closed accounting period.
- FX rates are directional and effective-dated; reverse rates are not inferred.
- Invoice base value is fixed at issue using its FX snapshot. Settlement uses payment-time FX; the difference is explicit realized FX gain/loss.
- Cross-currency allocation uses exact integer arithmetic; tender allocation and invoice allocation are bounded and reconciled.
- Historical invoice, payment and journal snapshots never reprice when a rate changes.
- WAC uses integer base quantities, scaled integer costs and deterministic half-even rounding.
- Receipt cost increases WAC only for accepted saleable quantity. Rejected/quarantined stock is excluded until explicitly released.
- Sale issue consumes the current WAC value; batch/expiry FEFO allocation remains independent.
- Partial issue uses the pre-issue WAC; a final issue clears the remaining value exactly.
- Internal location transfers do not create branch-level inventory value or artificial profit/loss.
- Stock-movement reversals reverse the original immutable cost and journal snapshots. An invoiced sale cannot be reversed through a stock-only endpoint.
- Customer returns remain quarantined until inspection; their invoice credit and original issue-cost restoration require the dedicated return workflow deferred to M9.
- Inventory value, COGS, receivables and realized FX are projections derived from immutable source events and journals.
- WAC projection can be reconstructed from ordered immutable cost events; unsafe or incomplete event histories cannot be rebuilt.
- No journal is created from a draft, failed, cancelled or idempotently replayed source event.

## Accounting and FX model

- Base currency: YER, with currency minor-unit scale from M1.
- Account classes: asset, liability, equity, income, expense, contra-asset, contra-income and clearing.
- System control accounts include cash on hand, receivables, inventory, GRNI, revenue, discounts, tax payable, COGS, inventory variance, cash over/short, FX gain/loss and opening-balance clearing.
- User chart changes use optimistic version checks and immutable version snapshots. System account identity and control mappings cannot be altered.
- Accounting periods are branch-scoped. Close is blocked while drafts or reconciliation discrepancies remain; reopen requires a reason and permission.
- Each journal line is validated against its approved directional FX snapshot. Base-currency lines must match their base amount exactly.

## WAC and reversal model

- One valuation balance per branch/product, independent of FEFO batch selection.
- Receipt: add accepted quantity and extended cost, then recompute WAC.
- Issue: subtract quantity at current WAC and persist COGS snapshots.
- Loss adjustment: remove quantity at current WAC. Gain adjustment: add quantity at an explicit approved cost or the current WAC.
- Quarantine release: add the released quantity at the original batch cost and post the corresponding inventory/clearing entry.
- Stock-movement reversal: reverse the original event deltas and the linked source journal. Sale-issue reversals also preserve a separate immutable COGS reversal snapshot.
- WAC event sequence numbers make replay deterministic, including multiple same-timestamp receipt lines.
- Rebuild first reports the proposed projection; applying it requires owner permission, a reason and an idempotency key.

## Explicitly deferred

- Customer sales returns, inspection disposition, credit notes/refunds and restoring original sale-issue cost after return approval. Stock-only reversal of an invoiced sale is blocked; implement the complete workflow in M9.
- Full cashbox/bank subledger-to-GL reconciliation by individual cashbox and currency. M8 verifies posted cash-payment movements and journals every non-zero cash-shift variance; opening float remains an internal shift movement.
- Supplier invoice matching, accounts payable ageing and supplier settlement.
- Bank statement import, automated payment gateway settlement and external FX feeds.
- Full tax/fiscal invoice compliance until authoritative Yemen requirements are confirmed.
- Consolidated multi-branch financial statements; M8 journals remain branch-scoped.
- Budgeting, payroll, fixed assets and advanced financial reporting.

## Acceptance evidence

- Fresh migration and idempotent rerun pass.
- Chart seed is branch-safe; account versions are sequential and immutable.
- Journal creation rejects imbalance, invalid account mapping, unapproved/mismatched FX snapshots, closed periods and duplicate sources.
- Posted journals and lines reject UPDATE/DELETE; reversal journals link to originals and balance.
- Cross-currency payment uses approved effective rates, exact integer conversion and immutable snapshots.
- Realized FX gain/loss reconciles to tender base value less invoice receivable base value.
- Changing a later FX rate does not alter existing invoice/payment/journal snapshots.
- WAC test: 10 units at 100 plus 10 at 200 => WAC 150; issue 5 => COGS 750 and remaining value 2250.
- FEFO remains independent from WAC; issue lines record selected batch and WAC cost.
- Rejected stock is excluded until release; release uses original batch cost.
- Pre-invoice sale, receipt, adjustment and quarantine-release reversals use original snapshots and linked journal reversals.
- An invoiced sale cannot be reversed by a stock-only endpoint.
- WAC projection reconciles to ordered immutable cost events and the GL inventory account.
- COGS net of immutable reversal snapshots reconciles to the GL COGS account.
- Customer ledger, receivables, realized FX, cash-payment movement existence and cash-shift variance journals reconcile.
- Backup/restore verifies SQLite integrity, foreign keys, posted journal preservation and WAC replay equality.
- Latest completed validation before the final schema assertion: 152 tests passed, 0 failed; migration 0010 applied and rerun idempotently. Re-run against the final branch head before merge.

## API surface

- `GET/POST /api/v1/accounting/accounts`
- `PATCH /api/v1/accounting/accounts/:id`
- `GET /api/v1/accounting/accounts/:id/versions`
- `GET/POST /api/v1/accounting/periods`
- `POST /api/v1/accounting/periods/:id/close`
- `POST /api/v1/accounting/periods/:id/reopen`
- `GET /api/v1/accounting/journals`
- `GET /api/v1/accounting/journals/:id`
- `POST /api/v1/accounting/journals/:id/reverse`
- `GET /api/v1/accounting/trial-balance`
- `GET /api/v1/accounting/reconciliation`
- `GET /api/v1/inventory/valuation`
- `GET /api/v1/inventory/valuation/reconciliation`
- `POST /api/v1/inventory/valuation/rebuild`
- `GET/POST /api/v1/finance/fx-rates`
- `POST /api/v1/finance/fx-rates/:id/approve`

## Finalization sequence

1. Run the full suite and fresh/idempotent migration checks on the exact final branch head.
2. Compare with current `main`; review any M9 integration conflicts.
3. Open a focused follow-up PR for the post-merge M8 hardening.
4. Merge only after PR checks pass and the merge result preserves the current M9 work.
