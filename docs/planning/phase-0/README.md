# Phase 0 — Planning and Design

**Project:** Modern Pharmacy Health  
**Version:** 1.1  
**Status:** Approved planning baseline  
**Target branch:** `planning/phase-0`

## Approved decisions

| Area | Decision |
|---|---|
| Branch scope | Multi-branch-aware schema/services from day one; one default active branch in release one; branch administration hidden in initial UI |
| Deployment | Central local server and SQLite database; browser/Android clients operate over LAN |
| Offline behavior | Core local workflows continue without external Internet while server/LAN remain available; external orders are revalidated after reconnection |
| Currencies | Configurable base currency, additional currencies, immutable historical rates, and separately recorded settlement/FX differences |
| Inventory | FEFO for tracked medicines, integer smallest-unit quantities, moving weighted-average costing per product/branch |
| Cost precision | Scaled integer unit costs at 6 decimal places; deterministic half-to-even rounding |
| Backup | Three layers: local scheduled, separate physical copy, encrypted cloud/off-site copy; target RPO 15 minutes / RTO 2 hours |

## Documents

- [Product requirements](./requirements.md)
- [Architecture and data model](./architecture-data-model.md)
- [Workflows, controls, and acceptance tests](./workflows-and-acceptance.md)
- [Decisions register](./open-decisions.md)

## Non-negotiable implementation constraints

1. The central local server and database are the sole authority for posted business transactions.
2. Client devices do not maintain independent business databases for later uncontrolled merging.
3. Core LAN operations must not depend on external Internet availability.
4. Every physical stock change is represented by a traceable stock movement; on-hand balances are not directly edited.
5. Reservations are separate from sales and physical stock issues; conversion to sale/issue happens exactly once.
6. Sales, stock, cash, and accounting effects are committed atomically where they form one business operation.
7. FEFO excludes expired/blocked batches; quantities use exact integer smallest-unit conversions.
8. Unit costing uses 6-decimal scaled integers and deterministic rounding; monetary postings use currency minor units.
9. Branch scope is enforced server-side for every branch-owned operational record.
10. Posted business records are corrected through linked reversals/adjustments, not silent edits.
11. Audit history is append-only through normal application interfaces and captures sensitive actions.
12. Backups require integrity checks and actual restore drills; a backup file alone is not proof of recoverability.
13. Do not change `main`. Implementation work proceeds on a separate branch and is reviewed before merging.

## Scope note

This is an approved planning baseline, not a claim that the current application already satisfies these requirements. Existing features should be inspected, tested, and integrated rather than removed without a documented reason. No application code or database migration is included in this Phase 0 documentation update.
