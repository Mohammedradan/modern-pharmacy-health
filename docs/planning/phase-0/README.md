# Phase 0 — Planning and Design

**Project:** Modern Pharmacy Health  
**Version:** 1.0  
**Status:** Draft for review  
**Target branch:** `planning/phase-0`

## Approved decisions

| Area | Decision |
|---|---|
| Initial scope | One pharmacy in the first release; keep the data model extensible for future branches |
| Offline operation | Central local server accessed by clients over the LAN |
| Currencies | Configurable base currency, additional currencies, and historically preserved exchange rates |

## Documents

- [Product requirements](./requirements.md)
- [Architecture and data model](./architecture-data-model.md)
- [Workflows, controls, and acceptance tests](./workflows-and-acceptance.md)
- [Open decisions](./open-decisions.md)

## Important implementation constraints

1. The central server and database are the source of truth. Client devices must not independently commit sales or stock movements.
2. Loss of external internet must not stop core LAN operations while the local server and LAN remain available.
3. Sales, stock, cash, and accounting effects must be committed atomically where they form one business operation.
4. Approved financial and stock documents must be corrected through reversal or adjustment records, not silent edits.
5. An online order is not a completed sale. Reservations must not cause a second stock deduction when the order becomes a sale.
6. Do not change `main`. Implementation work must proceed on a separate branch and be reviewed before merging.

## Scope note

This is a planning baseline, not a claim that the current application already satisfies these requirements. Existing features should be inspected and integrated rather than removed without a documented reason.
