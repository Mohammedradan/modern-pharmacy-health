# M3 — Product Catalog, Units and Barcodes

**Branch:** implementation/phase-2-m3-catalog  
**Baseline:** approved Phase 0 requirements, M0 data model, M1 platform foundation, and M2 identity/authorization branch.  
**Status:** implementation design established; schema and services are next.  
**Dependency:** this branch is stacked on implementation/phase-2-m2; merge M2 before proposing M3 to main.

## Objective

Implement the shared product master and exact product-unit model without introducing stock balances, purchases, batches, sales, or legacy-storefront changes. The catalog is global; branch availability and branch price overrides remain separately scoped.

## Included

1. Global units of measure and product categories.
2. Global products with stable SKU, Arabic display name, optional generic/manufacturer data, tracking policy and split policy.
3. Versioned product-unit conversions with exact integer numerator/denominator.
4. Multiple barcodes mapped to a specific product unit.
5. Global product price history and branch-scoped price overrides using integer currency minor units and effective dates.
6. Server-side catalog permissions, validation, audit events and versioned /api/v1/catalog endpoints.
7. Deterministic migration, idempotent tests, API tests and branch isolation tests for price overrides.

## Explicitly excluded

- Stock quantities, stock balances, batches, expiry, reservations and inventory movements.
- Purchasing, goods receipts, POS, invoices, payments, accounting and costing.
- Product deletion after reference; use deactivation.
- Legacy server routes, storefront schema, and legacy database migration.
- Regulatory claims about local medicine registration or tax requirements.

## Design decisions

- Product and unit identifiers are opaque text IDs; no public sequential identifiers.
- SKU and barcode values are normalized for lookup but display values are preserved.
- One product has exactly one smallest/base stock unit.
- Each product-unit conversion is a versioned record; conversion ratios are never edited in place. A new effective version supersedes the prior one.
- Conversion is exact rational arithmetic. A stock command later must reject any conversion that cannot produce an integer base-unit quantity; no rounding is permitted.
- Base-unit conversion is exactly 1/1.
- Historical document lines in later phases snapshot the product-unit version, numerator, denominator, entered quantity and normalized base quantity.
- Money is stored as integer minor units plus currency code; no SQLite REAL or JavaScript floating-point arithmetic.
- Global prices and branch overrides are effective-dated. Price resolution is deterministic and branch overrides do not mutate global prices.
- All catalog mutations require server-side permission checks and append-only audit events.
- No direct stock field is introduced on products.

## Acceptance gates

- Fresh migration and idempotent rerun pass.
- Foreign keys and required uniqueness constraints are verified.
- Exactly one base unit per product and no overlapping active conversion intervals.
- Barcode uniqueness and product-unit ownership are enforced.
- Conversion boundary tests include 10 cartons × 10 strips × 10 tablets = 1000 base tablets, 2 strips + 1 tablet = 21, and rejection of fractional base-unit results.
- Branch price overrides cannot leak into another branch.
- Unauthorized and cross-branch requests are rejected.
- Arabic names and normalized search keys are covered.
- No changes to the legacy storefront or database.
