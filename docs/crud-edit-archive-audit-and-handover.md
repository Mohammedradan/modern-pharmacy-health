# CRUD Edit / Archive — Audit and Implementation Handover

**Branch:** `arena/2e0f107e-modern-pharmacy-health`  
**Date:** 2026-12-12  
**Scope:** catalog-browser (الأصناف — products, categories, units first), purchasing, branches-admin, staff-admin, categories-admin, publishing-admin, entity-portal. Confirm actions for inactive rows. Backend → frontend.

Design rules applied throughout: Arabic UI text; server-side RBAC with `audit_logs` entries (actor, id, before/after) on every mutation; no hard deletes of records linked to invoices/orders/stock movements (soft archive with reactivation instead); locked fields (SKU / unit-change / tracking policy once the product has inventory history) are disabled in the UI with a calm reason and rejected by the server; full backward compat (routes, ids, tests untouched).

---

## 1. Pre-implementation audit (4 columns)

| Screen / entity | API status before this round | UI button status before this round | Required action |
|---|---|---|---|
| **الأصناف — product** | `PATCH /catalog/products/:id` existed for name/genericName/category/trackingPolicy/isSplittable/requiresPrescription; **no SKU argument**, no history lock, no sku duplicate check, no no-op short-circuit, no `changed` flag. | Grid card: no edit button. Detail: edit form filled with no SKU/baseUnit fields, no locked-field handling. Detail had «أرشفة الصنف» but no row-level action. | Server: add `sku`, reject baseUnit change (Arabic), history lock for SKU + tracking policy with Arabic message, duplicate-sku check, no-op short-circuit, audit before/after incl. SKU. Frontend: «تعديل» per card (permission-gated), «أرشفة»/«تفعيل» per card, edit form with SKU/baseUnit/lock note (disabled+reason), edit focus button. |
| **الأصناف — categories** | `PATCH /categories/:id` (name/trackingPolicy) and `PATCH /categories/:id/status` with `isActive:false` only. **No reactivation endpoint.** | In-place name/tracking form + «تعطيل» per row; no reactivate UI; no confirm dialog for deactivate (kept `confirm()` as-is); inactive categories still offered as select options. | Server: add `reactivateCatalogCategory` (parent-active guard + audit `catalog.category.reactivated`); status route now accepts `isActive` both directions; list GET supports `includeInactive=true`. Frontend: active/inactive row split with pill, «تفعيل التصنيف» button with confirm. |
| **الأصناف — units** | `PATCH /units/:id` (name/symbol) and `PATCH /units/:id/status` (isActive:false only). **No reactivation.** | Same as categories: in-place form + «تعطيل»; no reactivate; no confirm. | Server: add `reactivateCatalogUnit` (audit `catalog.unit.reactivated`); status route dual-direction; list GET `includeInactive=true`. Frontend: inactive rows show pill + «تفعيل الوحدة» with confirm. |
| **الموردون (purchasing)** | `POST /suppliers` and `GET /suppliers` only. **No edit/archive endpoint.** | No suppliers list/edit UI — create form only. | Server: `updateSupplier` (partial patch, unset-vs-null clears optional fields, code uniqueness, audit `purchasing.supplier.updated`) and `setSupplierActive` (`purchasing.supplier.deactivated|reactivated` audit, `changed` flag, idempotency); new routes `PATCH /suppliers/:id` and `PATCH /suppliers/:id/status`; GET uses `?includeInactive=true`. Frontend: suppliers table (name+code/contact/tax/status/actions), edit dialog (pre-filled), «تعطيل»/«تفعيل» with confirm. |
| **العروض — publishing-admin** | Admin actions only: approve/reject/pause/publish/feature/reorder. **No content edit.** | Row actions were action-only. No pause confirm (entity-portal has it). No edit dialog. | Server: `adminUpdateOffer` (draft/pending_review/paused only; title/description/kind/priceMinor/discountPercent/currencyCode/targetCategories/startsAt/endsAt validated; audit `entity.offer.updated`) + `PATCH /admin/offers/:id` with `action: 'edit'` whitelisted keys. Frontend: «تعديل» button per editable row (draft/pending_review/paused), edit dialog (full). |
| **العروض — entity-portal** | Edit (`PATCH /entity/offers/:id`) and pause/resume (`/status`) existed; delete-draft backend (`DELETE /entity/offers/:id`, draft-only) existed but **had no UI**. Pause had no confirm dialog. | Offer row: «تعديل» + «إيقاف مؤقت»/«الاستئناف»; no delete button; no pause confirm. | Frontend: pause confirm dialog; delete-draft button (draft only) with confirm. |
| **فروع (branches-admin)** | `PATCH /branches/:id` (isActive, isDefault). **Full per-row actions existed; no confirm dialogs.** | «تعطيل/تفعيل», «تعيين افتراضي» with no confirm. | Frontend: confirm before deactivate/set-default. |
| **المشرفون (staff-admin)** | `PATCH /users/:id/branch-membership` + status. **Actions existed; no confirm dialogs.** | Toggles with no confirm. | Frontend: confirm before toggles. |
| **الفئات (categories-admin)** | `PATCH /admin/categories/:id/status`. Actions existed; no confirm dialogs. | «تعطيل/تفعيل» with no confirm. | Frontend: confirm before toggle. |
| **الأصناف-الحالة (product archive)** | `PATCH /products/:id/status` existed (archive/reactivate via `isActive`). **Detail-only UI; no row-level action.** | Detail panel only. | Frontend: per-card «أرشفة الصنف»/«تفعيل الصنف» button (permission-gated + confirm). |

**Out of scope (kept as-is):** hard deletes (forbidden), storefront visibility grid (pre-existing), stock limits (settings-admin, pre-existing), orders/payments/returns screens.

---

## 2. Implementation order

1. **Backend** — catalog service/http: history guards + SKU edit + reactivation + includeInactive. Purchasing: supplier update/status + GET query. Offers: adminUpdateOffer + http-entities edit branch. No API paths, migrations or tests were modified.
2. **Frontend** — catalog (grid buttons, detail edit form + lock note + focus button, taxonomy reactivate, active-only selects), purchasing (supplier table + edit dialog + toggle), publishing-admin (edit dialog), entity-portal (pause confirm + delete-draft), branches/staff/categories-admin (confirm dialogs).
3. **Tests** — `test/platform-edit-flows.test.js` (4 tests); full suite green.

---

## 3. Handover table

| File | What added/changed | Test result |
|---|---|---|
| `server/src/platform/catalog/service.js` | `hasInventoryHistory()` (receipt lines/batches/movement lines/order lines); `updateCatalogProduct` now accepts `sku` + `baseUnitId`, rejects non-null base-unit change (Arabic), locks SKU + tracking policy under history (Arabic message), duplicate-SKU check, no-op short-circuit (no audit on identical values), audit body includes SKU; added `reactivateCatalogCategory` (parent-active guard + audit `catalog.category.reactivated`) and `reactivateCatalogUnit` (audit `catalog.unit.reactivated`) | 296/296 pass |
| `server/src/platform/catalog/http-catalog.js` | Categories/units list: `includeInactive=true/1` query + `isActive` field; product GET: `hasInventoryHistory` + `baseUnitLocked`; status routes accept boolean `isActive` both directions | 296/296 pass |
| `server/src/platform/finance/purchasing-service.js` | `updateSupplier` (partial patch; unset-vs-null optional fields; code-uniqueness; audit `purchasing.supplier.updated`); `setSupplierActive` (audit `purchasing.supplier.deactivated|reactivated`, `changed` flag, idempotency); `serializeSupplier` | 296/296 pass |
| `server/src/platform/finance/http-finance.js` | `query` param threaded through; suppliers GET reads `?includeInactive=true|1`; new `PATCH /suppliers/:id` (manage) and `PATCH /suppliers/:id/status` (manage) | 296/296 pass |
| `server/src/platform/entities/offers.js` | `adminUpdateOffer` (status guard, title 2–160, description ≤1000, kind/currencyCode validated, priceMinor/discountPercent validated with both-null rejection, startsAt/endsAt, targetCategories, audit `entity.offer.updated`) | 296/296 pass |
| `server/src/platform/entities/http-entities.js` | Admin offers PATCH: `action: 'edit'` branch (whitelisted keys → `adminUpdateOffer`, `200 { offer }`) | 296/296 pass |
| `server/public/catalog-browser.html` | SKU/baseUnit-readonly/lock-note fields in the edit form; `#product-edit-focus` button; `#detail-edit-admin` wrapper (only the edit block is hidden for non-managers — unit/barcode/price forms keep their own `data-requires` gating) | static + 296/296 |
| `server/public/catalog-browser.js` | `state.permissions`; `includeInactive` taxonomy list; `isActiveRow()`; active-first taxonomy rows (active rows: form+تعطيل; inactive rows: pill+تفعيل with confirm); edit form submit includes SKU/trackingPolicy when unlocked; edit-focus click handler; per-card «تعديل» (manage) + «أرشفة/تفعيل» (archive) buttons; archive toggle with confirm + row refresh; SKU/tracking disabled + calm Arabic lock note; edit-category dropdown keeps archived current category visible («(معطّل)» suffix); `unitNamesById` map for base-unit display and unit-version headings | static + 296/296 |
| `server/public/catalog-browser.css` | `.lock-note`, `.edit-button/.status-button`, disabled input styling, `.taxonomy-item.is-inactive`, focus-ring safety | — |
| `server/public/purchasing.html` | Suppliers list panel: name+code, contact, tax, status, actions (`#supplier-rows`, `data-requires="purchasing.supplier.read"`) | 296/296 |
| `server/public/purchasing.js` | `suppliersAll` fetch; `renderSupplierList()`; `openSupplierEditDialog()` (pre-filled, required code/name, unset-vs-null clearing); `toggleSupplier()` with confirm; click handlers + `load()` wiring | 296/296 |
| `server/public/purchasing.css` | Supplier table/dialog/row-actions/tag/cell styles (isolated, tokens shared) | — |
| `server/public/publishing-admin.js` | `#product-edit-focus`-style «تعديل» button per editable row; full-screen `openOfferEditDialog()` (title/description/kind/price/discount/dates/targetCategories, client validation, save via `action: 'edit'`) | 296/296 |
| `server/public/publishing-admin.css` | `.form-dialog .dialog-grid` field/textarea/full-span rules | — |
| `server/public/entity-portal.js` | Pause confirm dialog on entity offers; delete-draft button + confirm (draft offers, `DELETE /entity/offers/:id`) | 296/296 |
| `server/public/branches-admin.js` | Confirm dialogs: deactivate branch, set-default branch | 296/296 |
| `server/public/staff-admin.js` | Confirm dialogs: toggle branch membership, toggle account | 296/296 |
| `server/public/categories-admin.js` | Confirm dialog before toggle active/inactive | 296/296 |
| `server/test/platform-edit-flows.test.js` | 4 tests: (1) SKU/tracking lock after inventory history + audit count; (2) category/unit reactivation + audit + no-op changed:false; (3) supplier update/deactivate/reactivate + RBAC 403 + audit; (4) admin offer edit + published rejection + 403 + audit | 4/4 pass |

**Total:** 292 baseline tests + 4 new = **296/296 pass**. `node --check` clean on all touched JS. Static asset smoke check (HTML/CSS/JS) served 200 for all pages.

---

## 4. Notes for the next phase

- The edit form for archived products stays hidden (whole `.detail-admin` section is hidden when `!isActive`) — the archived product's lifecycle is handled via the «تفعيل الصنف» button on the card and in the detail panel.
- The base unit is immutable by design (schema trigger) and the UI shows it read-only with a note; SKU and tracking policy lock once the product has inventory history and the server returns 409 with an Arabic message — this is the intended behavior, not a UX gap.
- Hard-delete is forbidden for every entity linked to history; all archive/reactivate flows operate through `is_active=0` with audit trails.
