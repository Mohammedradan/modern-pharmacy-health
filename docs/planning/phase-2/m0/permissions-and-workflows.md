# M0 — Permission Matrix and Workflow State Machines

**Status:** Proposed baseline for review.

## 1. Authorization model

Authorization combines:
1. Identity: authenticated active user.
2. Role permissions: action capability.
3. Branch membership: allowed operational scope.
4. Resource scope: ownership/assignment and any customer/prescription privacy restriction.
5. Contextual rules: shift ownership, approval threshold, status transition, reason requirement.

The server evaluates all five. Hiding a button is never authorization.

Permission codes are granular and stable, for example:
`catalog.product.read`, `inventory.receipt.post`, `sales.sale.post`, `sales.discount.override`, `cash.shift.close.any`.

## 2. Initial role catalogue

Roles are templates, not hard-coded security identities. A user may receive multiple roles; effective permissions are the union of permitted grants, constrained by branch membership and explicit deny/security rules.

- **System Owner:** platform setup and emergency administration; should not be used for routine sales.
- **Branch Manager:** branch operations, approvals, staff assignment and reports.
- **Pharmacist:** medicine review/dispensing permissions as locally configured, prescription access, batch controls.
- **Cashier:** POS, permitted payment methods and own shift.
- **Inventory Officer:** purchase preparation, receipt/count workflows and batch management.
- **Accountant:** financial documents, settlements, journals and reconciliation read/review.
- **Courier:** assigned fulfillment and delivery updates only.
- **Support Agent:** support tickets and limited customer/order details.
- **Customer:** own profile, own orders, own prescriptions and own support tickets.

## 3. Permission matrix

Legend: R=read, C=create draft, E=edit draft, P=post/approve, A=administer. A dash means no default grant. Exact assignment is configurable.

| Capability | Owner | Manager | Pharmacist | Cashier | Inventory | Accountant | Courier | Support | Customer |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Manage users/roles | A | branch | - | - | - | - | - | - | - |
| Read catalog | R | R | R | R | R | R | limited | limited | public |
| Edit product master | A | branch | limited | - | limited | - | - | - | - |
| Change prices | A | P | - | - | - | - | - | - | - |
| View inventory | R | R | R | availability | R | R | - | limited | availability |
| Create purchase | A | C/P | - | - | C | R | - | - | - |
| Post goods receipt | A | P | - | - | P* | - | - | - | - |
| Create stock count | A | C | - | - | C | R | - | - | - |
| Approve stock variance | A | P | - | - | -** | R | - | - | - |
| Create/post sale | A | R | dispensing | P | - | R | - | - | - |
| Exceptional discount | A | P | - | limited | - | R | - | - | - |
| Credit override | A | P | - | - | - | R | - | - | - |
| View prescription | A | assigned | assigned | - | - | - | - | minimal | own |
| Review restricted medicine | A | as configured | P | - | - | - | - | - | - |
| Manage reservations/orders | A | P | review | limited | - | R | assigned | limited | own |
| Dispatch/delivery | A | P | - | - | - | - | assigned | - | own status |
| Manage cash shifts | A | branch | - | own | - | R | - | - | - |
| View/post journals | A | summary | - | - | - | P | - | - | - |
| Returns inspection | A | P | P* | - | inspect | R | - | - | request |
| Audit log read | A | branch | relevant | own actions | relevant | finance | - | limited | - |
| Backup/restore operations | A | status only | - | - | - | - | - | - | - |
| Manage support tickets | A | branch | - | - | - | - | - | P | own |

* Posting/inspection is limited to configured role and segregation-of-duties policy.  
** A user who counted stock should not approve their own material variance unless a documented small-branch exception is explicitly configured and audited.

## 4. Mandatory authorization rules

- Every operational permission is evaluated in a branch context.
- A user cannot infer access to a branch because it is the default branch.
- Manager approval is required for configured discount/credit/stock variance thresholds.
- Overrides require a reason and an audit event; empty/whitespace-only reason is rejected.
- Courier can see only assigned deliveries and the minimum contact/address data required to deliver.
- Customer can access only their own profile, order, prescription and ticket records.
- Prescription access is a separate permission and must be audited.
- Deactivated users and revoked sessions cannot perform new commands.
- System Owner emergency access is audited and not used as a bypass for normal business controls.
- Prefer separation of duties: creator, approver, receiver and payer are distinct where practical; exceptions are explicit configuration.

## 5. Purchase workflow

States:
`draft → submitted → approved → partially_received → received`
Alternative terminal path: `draft/submitted/approved → voided` with permission and reason. Receipt documents have their own `draft → posted` lifecycle.

Rules:
- Draft edits do not change inventory or supplier payable.
- Approval locks commercial terms; changes require revision/version or amendment.
- Receipt posting validates supplier, branch, quantities, unit conversions, batch and expiry policy.
- Partial receipts are supported; cumulative accepted quantity cannot exceed approved quantity unless over-receipt permission/threshold applies.
- Posting creates batches and stock movements exactly once, updates costing and creates accounting source events.
- Supplier invoice and payment can be recorded separately from physical receipt.

## 6. Inventory batch lifecycle

States:
`active → blocked`, `active → recalled`, `active → expired` (derived by date/status policy), `active → quarantine`, `quarantine → active` only after authorized inspection, or `quarantine → disposed`.

- Expiry is a hard eligibility check, not just a warning.
- Recall/block/quarantine immediately removes quantity from ATP.
- Batch identity and provenance are immutable after receipt; corrections use audited correction records.
- Moving stock between locations is a transfer movement, not a balance edit.

## 7. Reservation and order workflow

Order states:
`submitted → under_review → accepted`
or `submitted/under_review → rejected/cancelled`;
accepted order may proceed to `preparing → ready → dispatched → delivered`, with exception states `partially_fulfilled` or `delivery_failed`.

Reservation states:
`active → converted`, `active → released`, `active → expired`.
No transition from terminal state back to active. Renewal creates a new reservation/version or explicit extension event with audit.

Rules:
- Order submission is not a sale.
- Reservation is confirmed only after local server commit.
- Reservation reduces ATP only; no physical stock movement, revenue or payment.
- TTL worker and manual cancellation use the same idempotent release service.
- Conversion creates one linked sale and one issue; it consumes reservation allocation exactly once.
- Delayed external order must be revalidated after connectivity returns; never displace a committed local sale.

## 8. Sale and invoice workflow

Sale states:
`draft → posted`; before posting, `draft → cancelled`.
A posted sale is immutable. Any permitted correction is a linked void/reversal or return, never an edit.

Invoice states follow the legally validated invoice policy; at minimum, a posted sale's invoice snapshot is immutable. Number allocation is atomic and branch/document-type scoped.

Posting requires:
- authorized active cashier and valid shift policy;
- effective branch price or authorized override;
- eligible batch allocation (FEFO);
- exact unit conversion;
- payment/credit validation;
- stock, payment/receivable, journal and audit consistency.

## 9. Fulfillment and delivery

Fulfillment states:
`pending → picking → ready → dispatched → delivered`, with `failed`, `returned_to_branch`, or `cancelled` exception paths.

- Dispatch requires a posted sale/issue or an explicitly approved delivery workflow that does not imply revenue.
- Delivery confirmation changes fulfillment status only; it must not issue stock or post another sale.
- Courier updates are limited to assigned fulfillment records and are audited.

## 10. Payments and cash shifts

Payment states:
`pending → posted`; `pending → failed/cancelled`; `posted → reversed` only via linked reversal/refund policy.
A posted payment is never edited in place.

Cash shift:
`open → closing_requested → closed`; manager-authorized close of another user's shift is audited.
Cash movements are posted records with source references. Variance is a separate approved movement, not a changed expected balance.

## 11. Returns

Return states:
`draft → submitted → inspected → approved → posted`; alternate terminal paths include `rejected` or `cancelled`.

- Validate remaining returnable quantity against original sale and prior posted returns.
- Credit note valuation uses original invoice snapshot.
- Physical goods enter quarantine.
- Inspection determines restockable, damaged, expired, recalled or disposal outcome.
- Refund/payment settlement is separate and uses actual currency/rate at refund time.
- Original sale and invoice remain unchanged.

## 12. Accounting posting

Journal states:
`draft → posted`; `draft → cancelled`; `posted → reversed` through a linked reversal.
- Posted journal lines cannot be edited/deleted.
- Total debit equals total credit in base accounting minor units.
- Closed accounting periods reject ordinary posting.
- Source event uniqueness prevents duplicate journals from retries.
