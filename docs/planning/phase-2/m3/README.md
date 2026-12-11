# M3 — Product Catalog, Units and Barcodes

**Branch:** `implementation/phase-2-m3-catalog`  
**Baseline:** Phase 0 requirements, M0 data model, M1 platform foundation and merged M2 identity/authorization.  
**Status:** implementation and acceptance coverage are complete; final CI validation on the latest fix is pending.  
**Dependency:** M2 was merged into `main` by PR #4. This branch now contains a merge commit syncing it with the M2 merge result.

## Objective

Implement the shared product master and exact product-unit model without introducing stock balances, purchases, batches, sales or legacy-storefront changes. The catalog is global; branch availability and branch price overrides remain separately scoped.

## Included

1. Global units of measure and product categories.
2. Global products with stable SKU, Arabic display name, optional generic/manufacturer data, tracking policy and split policy.
3. Versioned product-unit conversions with exact integer numerator/denominator.
4. Effective-dated barcode mappings to specific product-unit versions.
5. Global product price history and branch-scoped price overrides using integer currency minor units and effective dates.
6. Server-side catalog permissions, validation, audit events, idempotent mutations and versioned `/api/v1/catalog` endpoints.
7. Product search, catalog metadata updates, safe deactivation, migration/service/HTTP tests.

## Explicitly excluded

- Stock quantities, stock balances, batches, expiry, reservations and inventory movements.
- Purchasing, goods receipts, POS, invoices, payments, accounting and costing.
- Physical deletion of catalog records; lifecycle is managed through deactivation.
- Legacy server routes, storefront schema and legacy database migration.
- Regulatory claims about local medicine registration or tax requirements.

## Design decisions

- Product and unit identifiers are opaque text IDs; no public sequential identifiers.
- SKU and barcode values are normalized for lookup while display values are preserved.
- One product has exactly one smallest/base stock unit; its base-unit identity is immutable after unit history exists.
- Each product-unit conversion is a versioned record; conversion ratios are never edited in place. A new effective version supersedes the prior one.
- Conversion is exact rational arithmetic. Later stock commands must reject any conversion that cannot produce an integer base-unit quantity; no rounding is permitted.
- Base-unit conversion is exactly 1/1.
- Later document lines snapshot the product-unit version, numerator, denominator, entered quantity and normalized base quantity.
- Money is stored as integer minor units plus currency code; no SQLite REAL or JavaScript floating-point arithmetic.
- Global prices and branch overrides are effective-dated. Branch overrides do not mutate global prices.
- All catalog mutations require server-side permission checks and append-only audit events.
- Idempotency keys are scoped to actor, branch and operation; same key/body replays the original result, while a different body conflicts.
- No stock field is introduced on products.

## Acceptance gates

- Fresh migration and idempotent rerun pass.
- Foreign keys and required uniqueness/interval constraints are verified.
- Exactly one current base unit per product and no overlapping active conversion intervals.
- Active barcode uniqueness, effective-dated remapping and product-unit ownership are enforced.
- Conversion boundary tests cover 10 cartons × 10 strips × 10 tablets = 1000 base tablets; 2 strips + 1 tablet = 21; remaining quantity = 979; fractional base results are rejected.
- Branch price overrides cannot leak into another branch.
- Unauthorized and cross-branch requests are rejected.
- Arabic names and normalized search keys are covered.
- Product, category and unit metadata updates are audited.
- Deactivation is blocked while active references exist; no physical deletion is exposed.
- No changes to the legacy storefront or database.

## Implemented

- Migration 0005: units, categories, products, versioned product units, versioned barcodes, global prices and branch overrides.
- Exact BigInt rational conversion and Arabic/search normalization primitives.
- Transactional creation, versioning, barcode remapping, price resolution and product/category/unit deactivation.
- Product/category/unit metadata update services and HTTP PATCH routes.
- Catalog product listing/search and branch-aware price override endpoints.
- Session, Origin, CSRF, branch and permission enforcement through the shared M2 request policy.
- Audit events for catalog mutations and idempotency protection for mutation endpoints.
- Tests for exact conversion, service behavior, HTTP boundaries, idempotency, catalog metadata lifecycle and migration integrity constraints.

## Remaining before M3 merge

1. Confirm the latest workflow run on the synchronized and expanded branch head is successful.
2. Complete explicit API tests for non-owner permission denial and cross-branch price mutation denial.
3. Implement and test authenticated effective-dated barcode lookup and Arabic generic-name search.
4. Confirm the latest CI run is green on the final branch head.
5. Open the M3 PR, review its final diff and checks, then merge M3 as an independent unit.

## Operational notes

- The catalog is not inventory. M4 will introduce stock ledgers, balances, receipts, batches, expiry and FEFO.
- No legacy cutover is included. M2's production HTTPS reverse-proxy validation and target-device scrypt benchmark remain deployment/release gates, not claims made by this milestone.
