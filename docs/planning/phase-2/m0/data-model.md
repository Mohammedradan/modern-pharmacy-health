# M0 — Data Model, ERD and Data Dictionary

**Status:** Detailed design proposal for review. It is not executable SQL.

## 1. Modeling conventions

- Primary identifiers: opaque UUIDs (final UUID version to be selected before M1); never expose sequential database row IDs as public identifiers.
- Timestamps: UTC ISO-8601 at API boundaries; store normalized UTC timestamps consistently.
- Branch scope: every operational record carries `branch_id`. Global reference/catalog entities do not.
- Soft lifecycle: referenced business documents are voided/reversed through linked records; do not delete posted history.
- Status values: controlled constants enforced by service transitions and database CHECK constraints where practical.
- Foreign keys: enabled on every SQLite connection. Composite foreign keys include `branch_id` for branch-owned references where this prevents cross-branch linking.
- Text: UTF-8; user-facing Arabic names are supported. Normalize search keys separately; do not destructively normalize the display name.
- Monetary/quantity fields never use SQLite REAL or JavaScript Number as authoritative storage.

## 2. Conceptual ERD

```mermaid
erDiagram
  BRANCHES ||--o{ BRANCH_USERS : grants
  USERS ||--o{ BRANCH_USERS : assigned
  USERS ||--o{ SESSIONS : owns
  ROLES ||--o{ USER_ROLES : assigned
  USERS ||--o{ USER_ROLES : receives
  ROLES ||--o{ ROLE_PERMISSIONS : contains
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : grants

  PRODUCTS ||--o{ PRODUCT_UNITS : offers
  UNITS ||--o{ PRODUCT_UNITS : measures
  PRODUCTS ||--o{ BARCODES : identified_by
  PRODUCTS ||--o{ BRANCH_PRICES : priced
  BRANCHES ||--o{ BRANCH_PRICES : overrides

  BRANCHES ||--o{ STOCK_LOCATIONS : contains
  BRANCHES ||--o{ PURCHASE_DOCUMENTS : orders
  SUPPLIERS ||--o{ PURCHASE_DOCUMENTS : supplies
  PURCHASE_DOCUMENTS ||--o{ GOODS_RECEIPTS : received_as
  GOODS_RECEIPTS ||--o{ BATCHES : creates
  PRODUCTS ||--o{ BATCHES : tracked_as
  BRANCHES ||--o{ BATCHES : holds
  BATCHES ||--o{ STOCK_MOVEMENT_LINES : moves
  STOCK_MOVEMENTS ||--|{ STOCK_MOVEMENT_LINES : contains

  BRANCHES ||--o{ ORDERS : receives
  ORDERS ||--o{ ORDER_LINES : contains
  ORDERS ||--o{ RESERVATIONS : may_hold
  RESERVATIONS ||--o{ RESERVATION_LINES : contains
  BRANCHES ||--o{ SALES : posts
  SALES ||--|{ SALE_LINES : contains
  SALES ||--o| INVOICES : invoices
  SALES ||--o{ SALE_ISSUES : issues
  SALE_ISSUES ||--|{ SALE_ISSUE_LINES : contains

  SALES ||--o{ PAYMENTS : settled_by
  PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : allocated
  CASHBOXES ||--o{ CASH_SHIFTS : opens
  CASH_SHIFTS ||--o{ CASH_MOVEMENTS : records

  SALES ||--o{ SALE_RETURNS : returned
  SALE_RETURNS ||--|{ SALE_RETURN_LINES : contains
  SALE_RETURN_LINES }o--|| SALE_LINES : references

  JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : contains
  ACCOUNTS ||--o{ JOURNAL_LINES : account
  BRANCHES ||--o{ JOURNAL_ENTRIES : posts
  USERS ||--o{ AUDIT_LOGS : acts
```

The ERD is conceptual. The dictionary below is the authoritative scope guide; implementation may split tables further if normalization and traceability require it.

## 3. Global and identity tables

### `branches` — global
- `id` PK; `code` unique; `name`; `address_text`; `phone`; `timezone`; `is_default`; `is_active`; `created_at`; `updated_at`.
- Exactly one active default branch at initial bootstrap. Enforce default selection transactionally; do not rely on a partial UI rule.

### `users` — global identity
- `id` PK; `display_name`; `phone_e164_or_local`; `email` nullable; `is_active`; `created_at`; `updated_at`.
- Unique normalized login identifier. Decide whether phone or username is primary during M0 review. Do not assume every customer needs a login.

### `credentials`
- `id` PK; `user_id` FK unique; `password_hash`; `hash_algorithm`; `changed_at`; `must_change_password`.
- Passwords only as modern salted password hashes; never plaintext or reversible encryption.

### `sessions`
- `id` PK; `user_id` FK; `token_hash` unique; `created_at`; `expires_at`; `revoked_at`; `last_seen_at`; `client_label`; `created_ip` subject to privacy policy.
- Store only a hash of the opaque session token.

### Authorization tables
- `roles(id, code, name, is_system, is_active)`
- `permissions(id, code, description)`
- `role_permissions(role_id, permission_id)` composite PK
- `user_roles(user_id, role_id, branch_id nullable)`
- `branch_users(branch_id, user_id, is_active, assigned_at, assigned_by)` composite PK.
- A role assignment with a branch is limited to that branch. Global/system permissions must be explicit, not inferred from a null branch.

## 4. Catalog and pricing

### `categories` — global
- `id`; `parent_id` nullable; `code`; `name`; `is_active`; `tracking_policy`.
- Category tracking policy is a default only; a product-specific stricter policy may override it.

### `products` — global
- `id`; `sku` unique; `name`; `generic_name` nullable; `category_id`; `description`; `manufacturer` nullable; `is_active`; `base_unit_id`; `tracking_policy`; `is_splittable`; `created_at`; `updated_at`.
- Do not store current stock on this table.
- `tracking_policy`: `batch_expiry_required`, `batch_required_only`, or `not_tracked`, subject to category and regulatory policy. Medicines default to batch+expiry required.

### `units` — global
- `id`; `code` unique; `name`; `symbol`; `precision_policy`; `is_active`.
- Examples: tablet, capsule, strip, box, bottle. A unit is a measurement/packaging label, not a stock balance.

### `product_units`
- `id`; `product_id`; `unit_id`; `to_base_numerator`; `to_base_denominator`; `is_base`; `can_purchase`; `can_sell`; `is_active`.
- Exact relation: entered quantity × numerator ÷ denominator = base stock units. Require exact representability for stock postings. For simple pack hierarchy, denominator is usually 1; rational representation supports exact ratios without floating point.
- Once referenced by a posted document, conversion definition is immutable. A change creates a new version/effective definition; posted lines snapshot numerator and denominator.

### `barcodes`
- `id`; `product_id`; `product_unit_id`; `code` unique; `is_primary`; `is_active`.
- A barcode resolves to product plus sale/purchase unit.

### `product_prices` — global base price
- `id`; `product_id`; `product_unit_id`; `currency_code`; `amount_minor`; `valid_from`; `valid_to` nullable; `created_by`.
- Amount is integer minor units for the named currency; never REAL.

### `branch_prices`
- `id`; `branch_id`; `product_id`; `product_unit_id`; `currency_code`; `amount_minor`; `valid_from`; `valid_to`; `created_by`.
- Branch override wins only during its validity interval; fallback to global price is explicit and tested.

### `price_changes`
- `id`; `branch_id` nullable for global; `product_id`; `old_price_snapshot`; `new_price_snapshot`; `reason`; `actor_id`; `created_at`; `source_request_id`.

## 5. Suppliers and purchasing

### `suppliers` — shared identity
- `id`; `code`; `name`; `phone`; `address`; `tax_reference` nullable; `is_active`.
- Supplier financial balances are derived from branch-scoped invoices, credit notes and payments, not a writable field here.

### `purchase_documents` — branch-scoped
- `id`; `branch_id`; `supplier_id`; `document_number`; `supplier_invoice_number` nullable; `status`; `currency_code`; `fx_rate_snapshot`; `subtotal_minor`; `discount_minor`; `freight_minor`; `total_minor`; `base_total_scaled`; `created_by`; `approved_by`; `created_at`; `posted_at`.
- Draft/approved/partially_received/received/voided lifecycle. Approval does not imply physical receipt unless an explicit receipt is posted.

### `purchase_lines`
- `id`; `purchase_document_id`; `product_id`; `product_unit_id`; `entered_quantity_num`; `entered_quantity_den`; `base_quantity`; `unit_cost_minor`; `discount_minor`; `line_total_minor`; conversion and cost snapshots.
- Use rational entered quantities only if the unit policy permits fractional input; posted stock quantity remains an integer base-unit count.

### `goods_receipts`
- `id`; `branch_id`; `purchase_document_id`; `receipt_number`; `status`; `received_at`; `received_by`; `posted_at`; `posted_by`.

### `goods_receipt_lines`
- `id`; `goods_receipt_id`; `purchase_line_id`; `product_id`; `product_unit_id`; `entered_quantity_num`; `entered_quantity_den`; `base_quantity`; `unit_cost_minor`; `allocated_landed_cost_minor`; `accepted_quantity`; `rejected_quantity`.

### `supplier_returns` and `supplier_return_lines`
- Branch-scoped return header references supplier and original receipt/invoice.
- Lines reference original receipt line and batch; quantity cannot exceed unreturned received quantity.
- Return valuation uses original batch acquisition cost, then weighted average is recalculated for remaining inventory.

## 6. Inventory and stock ledger

### `stock_locations`
- `id`; `branch_id`; `code`; `name`; `location_type`; `is_active`.
- Include saleable storage and quarantine location types. A returned item in quarantine is not ATP.

### `batches`
- `id`; `branch_id`; `product_id`; `stock_location_id`; `goods_receipt_line_id`; `batch_number`; `expiry_date` nullable only when policy allows; `manufactured_date`; `supplier_lot_reference`; `original_unit_cost_scaled`; `status`; `created_at`.
- Original batch acquisition cost is retained even when product branch moving average changes.
- Unique/lookup indexes on branch, product, batch number and expiry as appropriate.

### `stock_movements`
- `id`; `branch_id`; `movement_type`; `source_type`; `source_id`; `status`; `occurred_at`; `posted_at`; `posted_by`; `reversal_of_id` nullable; `reason`.
- Posted movements are immutable. Corrections are compensating movements referencing the original.

### `stock_movement_lines`
- `id`; `stock_movement_id`; `product_id`; `batch_id`; `from_location_id` nullable; `to_location_id` nullable; `quantity_base` positive integer; `unit_cost_scaled`; `line_value_base_scaled`.
- Direction is represented by movement type/from/to; do not encode arbitrary signed quantities from client input.

### `stock_reservations` / `reservation_lines`
- Header: `id`; `branch_id`; `order_id`; `status`; `expires_at`; `created_at`; `released_at`; `converted_sale_id`.
- Lines: product and exact batch allocation/quantity. Reservation affects ATP only. Allocation must be released or consumed once.

### `stock_counts` / `stock_count_lines`
- Count session is branch/location scoped with status and approver.
- Lines store expected snapshot, counted base quantity, variance, reason and approval. Posting creates stock movement; never overwrite balance.

### `inventory_balances` — derived projection only
- Key: `branch_id, stock_location_id, product_id, batch_id`.
- Fields: `on_hand_base`, `reserved_base`, `updated_at`, `last_movement_id`.
- This is a rebuildable performance projection, not an authoritative ledger. No public endpoint writes it. Reconciliation compares it with posted movements and active reservations.

## 7. Orders, sales and fulfillment

### `orders` / `order_lines`
- Order header: `id`; `branch_id`; `channel`; `customer_id` nullable; `status`; contact/delivery snapshot; `submitted_at`; `reviewed_at`; `cancelled_at`; external source/idempotency reference.
- Lines: product/unit, entered quantity, conversion snapshot, normalized base quantity, requested price snapshot and review result.
- Order itself does not imply sale, revenue, payment or physical issue.

### `reservations` / `reservation_lines`
- A reservation is a time-bounded allocation. It reduces ATP only. It must reference the order and allocated eligible batch quantities.
- One active reservation per order version unless a documented split/renewal workflow is approved.

### `sales` / `sale_lines`
- Sales header: `id`; `branch_id`; `sale_number`; `customer_id` nullable; `source_order_id` nullable; `status`; currency/FX snapshot; totals; `cash_shift_id`; cashier; timestamps.
- Lines: product/unit, entered quantity, conversion snapshot, base quantity, price/discount/tax snapshots, line total.
- Posted sale is immutable. Corrections use void/reversal or linked return, not editing.

### `invoices` / `invoice_lines`
- Invoice header links one-to-one to a posted sale under the selected invoice policy; has branch-scoped unique number, issue timestamp and immutable totals.
- Preserve the original line/unit/price/tax snapshots needed to reproduce the printed invoice.

### `sale_issues` / `sale_issue_lines`
- Explicit physical issue document linked to sale and optionally fulfillment.
- Lines identify exact batch allocation and quantity. Unique source constraint prevents duplicate issue posting.

### `fulfillments`, `fulfillment_lines`, `courier_assignments`, `delivery_events`
- Branch-scoped fulfillment and delivery records. Delivery status does not independently create a second sale or stock issue.
- Courier assignment and delivery events are separately audited.

## 8. Payments, cash and credit

### `payment_methods`
- Configurable method code/name/type, active flag and behavior. Method is independent of currency.

### `payments`
- `id`; `branch_id`; `payment_method_id`; `currency_code`; `amount_minor`; FX snapshot; `status`; `paid_at`; `received_by`; external reference; reversal link.
- A payment is not an order status. Posted payment is immutable; refund/reversal is linked.

### `payment_allocations`
- Links payment to invoice, customer settlement or other permitted receivable/payable document. Enforce allocation totals and currency rules.

### `cashboxes`, `cash_shifts`, `cash_movements`
- Cashbox is branch-scoped and may be associated with a currency/account.
- Shift records cashier, opening/closing timestamps, expected and counted totals by currency/method.
- Cash movement links to payment, refund, payout, float or approved adjustment. No manual balance field update.

### `customer_accounts`, `customer_ledger_entries`, `credit_limit_overrides`
- Account/ledger branch-scoped. Entries reference sale, payment, credit note or settlement.
- Credit override records requested limit impact, manager, reason, permission and audit event.

## 9. Currency and accounting

### `currencies`
- `code` ISO-like or configured code; `name`; `minor_unit_scale`; `is_base`; `is_active`.
- Currency scale is explicit and immutable for historical documents.

### `exchange_rates`
- `id`; from/to currency; `rate_scaled`; fixed scale; effective timestamp; source/note; creator.
- Direction is explicit. A rate is never an unlabelled floating-point number.

### `accounts`
- Chart code, name, account type, normal side, parent, active flag, branch scope policy.
- System accounts are seeded by a versioned setup routine, not hard-coded into UI.

### `journal_entries` / `journal_lines`
- Entry: branch, posting date, source type/id, status, accounting currency, description, posted by/time, reversal link.
- Lines: account, debit/credit base minor amount (or chosen base fixed scale), optional transaction currency/amount and FX snapshot, party/product dimension references.
- Posted entries balance exactly in the base accounting unit. Posted journal is immutable; correction is reversal plus replacement.

### `accounting_periods`
- Branch or company scope, start/end, status. Closed periods reject ordinary posting; authorized adjustment workflow is separately defined.

## 10. Returns, audit, backup and support

- `sale_returns` / `sale_return_lines`: branch, original sale/invoice, original line, quantity remaining check, credit valuation snapshot, inspection/disposition, refund link.
- `purchase_returns` / `purchase_return_lines`: branch, supplier, original receipt/batch/line, returned quantity, original acquisition cost.
- `return_inspections`: inspector, disposition, reason, time; only approved saleable disposition transfers from quarantine.
- `audit_logs`: actor, branch, action, entity, entity ID, before/after structured diff, reason, request ID, timestamp, previous hash/current hash optional. No ordinary update/delete API.
- `idempotency_keys`: actor/client scope, key, operation, request hash, status, resource ID, response snapshot, created/expiry. Unique scope+key.
- `schema_migrations`: version, checksum, applied timestamp, execution metadata.
- `backup_runs`, `backup_artifacts`, `restore_drills`: operational evidence, not business ledger.
- `support_tickets`, `support_replies`: basic manual support workflow, access-controlled.

## 11. Exact storage and arithmetic rules

### Quantity

- Stock quantity is a non-negative INTEGER count of the product's smallest stock unit.
- Entered document quantity is stored as exact rational numerator/denominator (or integer where the unit forbids fractions).
- Unit conversion is stored as integer numerator/denominator and snapshotted on each posted line.
- Conversion to stock units must be exact; if the result is fractional in the smallest stock unit, reject the command rather than round.
- Check SQLite INTEGER range before arithmetic; reject overflow.

### Money and FX

- Transaction amounts use INTEGER minor units plus currency code and the currency scale snapshot.
- Inventory unit cost and FX rates use INTEGER scaled values with explicitly versioned fixed scales. Cost scale follows Phase 0 six-decimal requirement.
- All arithmetic is performed in a decimal-safe/integer arithmetic module (for example BigInt-based scaled integer operations in Node.js), not JS binary floating point.
- API sends large integer values as decimal strings to avoid JSON/JavaScript precision loss. UI formatting converts only for display, never for posting.
- Intermediate cost calculations round half-even at six decimal places. Document totals round half-even to currency minor unit. Remainders are distributed deterministically by stable line order/ID.
- FX snapshot includes direction, rate scale, timestamp and source. Never infer rate direction from a display label.

## 12. Required database constraints and indexes

- Foreign keys on every connection; composite branch-aware foreign keys where relevant.
- CHECK constraints for positive quantities, valid statuses, nonnegative monetary fields where refunds/reversals are represented separately, and valid date ranges.
- Unique branch document number by document type.
- Unique idempotency key per actor/client+operation scope.
- Unique posted source event per source type/source ID/posting kind.
- Index all foreign keys and common lookups: branch+status+created_at; branch+product+expiry; SKU; barcode; customer phone; supplier code; document number; session expiry.
- Prevent more than one default branch at bootstrap.
- Posted records cannot be edited/deleted through application services; use reversal records.
- Do not depend on SQLite CHECK constraints for authorization or complex aggregate rules; enforce them in transactional services and test them.

## 13. Decisions still requiring explicit confirmation

1. Login identifier: phone number only, username, or phone plus optional username.
2. Final public ID format: UUIDv7 or random UUID.
3. Product unit conversion editing: effective-dated versions versus explicit new conversion rows (the posted-line snapshot is mandatory either way).
4. Document numbering format and reset policy per branch/year/document type.
5. Whether accounting journal lines store base minor units only or a six-decimal base scale for non-currency valuation adjustments.
6. Whether supplier/customer identities are globally shared with branch ledgers, or duplicated as branch-local business parties linked to a shared contact.
7. Tax model and invoice fields pending Yemen/local regulatory validation.
