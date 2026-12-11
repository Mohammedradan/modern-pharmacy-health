# M0 — Detailed Design Package

**Branch:** `planning/phase-2`  
**Status:** Draft for review; no application code or SQL migrations are authorized by this package alone.  
**Baseline:** Approved Phase 0 decisions and Phase 1 audit; see `../technical-blueprint.md`.

## Purpose

M0 resolves implementation-level design before schema or application code is written. It defines a consistent vocabulary, entity ownership, API conventions, permission boundaries, lifecycle transitions, transaction invariants and acceptance evidence.

## Package contents

1. `data-model.md` — ERD, table dictionary, ownership, keys, constraints and precision.
2. `api-contract.md` — versioned HTTP contract, payload conventions, error model and representative commands.
3. `permissions-and-workflows.md` — role/permission matrix and business state machines.
4. `transactions-and-tests.md` — atomic transaction matrix, idempotency, concurrency and acceptance mapping.

## Design status

| Area | Status | Notes |
|---|---|---|
| Deployment and modular monolith | Approved baseline | LAN server is authoritative |
| Branch ownership | Approved baseline | One default branch in v1 |
| Inventory costing | Approved baseline | Moving weighted average; original batch cost retained |
| Unit quantities | Design specified | Integer smallest-stock-unit quantities; exact rational conversions |
| Money/FX precision | Design specified | Integer minor units and fixed-scale integer rates/costs |
| API versioning | Design specified | `/api/v1` |
| Authentication mechanism | Proposal | Server-side sessions with secure cookies; confirm during security review |
| Identifier format | Proposal | UUIDv7 or random UUID; choose one before migrations |
| Product deletion | Design specified | Archive/disable, never hard-delete referenced catalog records |
| Document numbering | Open design item | Branch + document type + sequence; atomic allocator required |
| Tax and controlled products | Configurable pending validation | No compliance claims before authoritative local review |
| Concurrent write capacity | Deployment constraint | SQLite single-writer; load test on target hardware required |

## Rules for reviewing this package

- Phase 0 approved decisions are not reopened implicitly. A proposed change must state rationale, affected documents, migration impact and approval.
- Any unresolved field that affects accounting, inventory integrity, authorization or audit must be resolved before the relevant migration is frozen.
- Do not add `branch_id` indiscriminately to global catalog tables; follow the ownership classification in the data model.
- No endpoint may accept a client-calculated balance as an authoritative write.
- A screen or UI flow is not accepted until its server command, transaction and failure behavior are defined.
- The schema is built in small migration slices and tested from an empty database.

## M0 review gates

M0 is ready for approval when:

1. Entity relationships and ownership are accepted.
2. The field dictionary and SQL representation rules are accepted.
3. Role/permission scope and workflow transitions are accepted.
4. API routes and request/response semantics are accepted.
5. Posting transaction boundaries, idempotency and concurrency behavior are accepted.
6. All Phase 0 mandatory acceptance tests are mapped to executable tests.
7. Open items are either resolved or explicitly assigned to a later milestone without compromising data integrity.

## Next step after approval

Create a separate implementation branch from the approved planning baseline (for example, `implementation/phase-2`). Start with platform/bootstrap and migration infrastructure only. Do not implement all business modules in one large schema migration.
