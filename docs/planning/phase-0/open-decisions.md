# Decisions Register — Phase 0

**Status:** Core Phase 0 decisions approved  
**Target branch:** `planning/phase-0`

The decisions below were explicitly approved for the planning baseline. Any later change must be documented with its rationale, impact, and approval; implementation must not silently reinterpret them.

## Approved deployment decisions

- Multi-branch-aware database and services from day one.
- One default active branch in release one; branch administration/switching hidden from the initial UI.
- Central local server and SQLite database; browser/Android clients use the LAN server as the sole transaction authority.
- Core operations continue without external Internet while local server and LAN are available.
- Configurable base currency, additional currencies, and immutable historical exchange-rate snapshots.

## D-01 — Inventory costing method and precision

<badge>Approved</badge>

**Decision:** Moving weighted-average cost per product and branch, retaining actual acquisition cost by batch and batch allocation traceability.

Rules:
- Purchase returns remove stock at the original receipt/batch acquisition cost, then recalculate moving weighted average for the remaining stock.
- Negative stock is prohibited.
- Directly attributable freight/transport/landed costs are distributed proportionally across eligible purchase lines when reliably allocable at purchase approval.
- Costs that cannot reasonably be allocated are recorded as operating expenses.
- Supplier discounts, credit notes, and post-receipt cost corrections require linked adjustment records and deterministic recalculation.
- Unit costs use scaled integers with a fixed 6-decimal scale; no binary floating point for authoritative costing.
- Intermediate cost calculations use round-half-to-even at 6 decimal places.
- Posted monetary totals/allocations round half-to-even to the currency minor unit; any residual allocation is distributed deterministically so line totals reconcile exactly.

## D-02 — Credit sales eligibility

<badge>Approved</badge>

**Decision:** Credit sales are for registered customers only. A configurable credit limit applies. Exceeding the limit requires a designated manager permission, a reason, and an audit record. Walk-in credit is disabled by default.

All credit movements and settlements are recorded in the customer's account ledger and linked to source documents.

## D-03 — Returned goods disposition

<badge>Approved</badge>

**Decision:** Returned goods are quarantined/non-saleable by default. An authorized user inspects them. Only items explicitly approved as saleable return to available stock. Damaged, expired, recalled, or uncertain items remain excluded.

The credit note retains original document valuation/currency; an actual refund is a separate settlement using the currency/rate actually applied.

## D-04 — Accounting scope in release one

<badge>Approved</badge>

**Decision: Option B.** Build the double-entry foundation, chart of accounts, journal-entry structures, and automatic source postings with balancing/reconciliation. Defer advanced accounting screens and reports beyond what is necessary for operational control and reconciliation.

## D-05 — Cash and payment methods

<badge>Approved</badge>

**Decision:** Payment methods are configurable, not hard-coded. Initial supported method types should include cash, bank transfer, mobile wallet, and card where operationally available. Payment method and transaction currency are separate dimensions. Each cash/bank/wallet account is branch-scoped as appropriate.

## D-06 — Product and batch policy

<badge>Approved</badge>

**Decision:** Batch and expiry tracking are mandatory for medicines. Other product categories (such as cosmetics/accessories) may use an explicit category/product-level exception. Products requiring tracking cannot be received or sold without required batch/expiry information. FEFO applies to tracked eligible batches; expired/blocked/recalled batches cannot be sold. Near-expiry warning windows are configurable.

## D-07 — Local regulatory validation

<badge>Approved — validation required before compliance claims</badge>

**Decision:** Controlled-product classifications, prescription rules, invoice/tax requirements, and record-retention periods remain configurable until verified against applicable local requirements by authoritative sources or qualified local review. The system must support audit and prescription linkage where required, but must not claim legal compliance based on unverified assumptions.

## D-08 — Backup and recovery targets

<badge>Approved</badge>

**Decision:** Three backup layers:
1. Automated consistent local backup at least every 15 minutes.
2. Separate physical backup device/copy with retention generations.
3. Encrypted off-site/cloud copy, queued/retried when Internet is unavailable.

Targets: **RPO 15 minutes** and **RTO 2 hours** in tested recovery scenarios. These are design/acceptance targets, not guarantees until demonstrated on representative hardware. Restore drills, integrity checks, and monitored backup failures are mandatory.

## Additional approved invariants

1. **No direct balance manipulation:** on-hand stock cannot be changed by directly editing a balance field. Every physical change must be represented by an immutable movement linked to a source or approved adjustment. Projections must reconcile to the ledger.
2. **Reservation is not sale:** reservation affects available-to-promise only; it creates no revenue and no physical issue. Completion converts reservation to a single sale/issue atomically. No double deduction.
3. **Restore must be proven:** backup acceptance requires actual restoration into a clean environment, integrity/relationship checks, and verification of representative business balances.
4. **External outage conflict:** local completed sales take precedence over delayed external orders. On reconnection, delayed orders are revalidated; conflicts are reviewed without negative stock or silent displacement.
5. **Multi-branch foundation:** operational records are branch-scoped according to the architecture document, while shared catalog and identity data remain global where appropriate.
6. **Audit append-only:** normal application roles and APIs cannot update/delete audit history; tamper-evidence exports may be added as defense in depth.

## Phase 0 exit criteria

Phase 0 is ready to close when:
- All eight decisions above are reflected consistently in requirements, architecture, and acceptance workflows.
- The five planning documents cross-reference the same approved deployment and policy decisions.
- No unresolved critical ambiguity remains in stock quantity/cost precision, purchase returns, landed costs, FX settlement, reservation lifecycle, branch ownership, or backup/restore.
- The final document consistency review is complete.

Implementation may begin only after this planning baseline is reviewed and explicitly accepted. Any unresolved implementation detail must be recorded before the relevant schema/migration is frozen.
