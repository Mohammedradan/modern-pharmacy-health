# Open Decisions — Phase 0

**Status:** Decisions required before final schema freeze and accounting implementation.

The deployment choices below are already approved and are not open questions:
- Single pharmacy for release one.
- Central local server with LAN clients.
- Configurable base currency with additional currencies and historical exchange rates.

## D-01 — Inventory costing method

**Recommendation:** Moving weighted-average cost at product level, while retaining actual batch acquisition costs and batch allocations.

Confirm treatment for:
- Purchase discounts and landed costs.
- Purchase returns.
- Supplier credit notes.
- Cost corrections after receipt.
- Negative stock (recommended: prohibit it).

This decision affects COGS and profit reports.

## D-02 — Credit sales eligibility

Choose the policy:
- Registered customers only.
- Registered customers plus a configurable walk-in account.
- Any sale can be marked as credit subject to permission.

Also decide whether a credit limit is mandatory and who can override it.

## D-03 — Returned goods disposition

Recommended policy:
- Returned items are quarantined / not saleable by default.
- An authorized user inspects them.
- Only explicitly approved saleable items return to available stock.
- Damaged, expired, or uncertain items remain excluded from saleable stock.

Confirm whether this default is acceptable.

## D-04 — Accounting scope in release one

Choose:
- A. Full double-entry workflow from the first operational release.
- B. Build the double-entry data foundation and automatic source postings, while deferring advanced accounting screens/reports.

Recommendation: B if it reduces delivery risk, provided every financial operation is designed so it can be posted consistently and reconciled.

## D-05 — Cash and payment methods

Confirm required methods at launch, such as cash, bank transfer, card, or mobile wallet. These should be configurable rather than hard-coded.

## D-06 — Product and batch policy

Confirm:
- Whether all products or only selected categories require expiry/batch tracking.
- How to handle products with no batch number or no expiry date.
- Near-expiry warning windows.
- Whether sale of near-expiry items requires a warning or manager approval.

## D-07 — Local regulatory validation

Identify the applicable pharmacy, prescription, controlled-product, invoice, tax, and record-retention requirements through authoritative local sources or qualified local review. Do not encode assumptions as legal rules until verified.

## D-08 — Backup and recovery targets

Set:
- Backup frequency.
- Retention count/period.
- Whether a second physical device or removable drive is available.
- Acceptable recovery point (maximum data loss) and recovery time.

## Exit criteria

Phase 0 is ready to close when D-01 through D-08 have an explicit decision, an owner, or a documented deferral with safe defaults. The schema and migrations should not be frozen while core monetary, stock, and return policies remain ambiguous.
