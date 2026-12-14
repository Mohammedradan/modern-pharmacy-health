# Pre-go-live smoke-test record — RELEASE-ACCEPTANCE §5

Fillable working copy of the pre-go-live smoke test in [RELEASE-ACCEPTANCE.md §5](RELEASE-ACCEPTANCE.md). Run it on the production-like deployment with **synthetic data only**, then transcribe the final record into the release record **outside** this repository (§7); do not store credentials, tokens or customer data here.

Rules:

- Every row runs against the production-like deployment (platform-server behind the trusted reverse proxy), not the legacy demo runtime or `start-phone.mjs`.
- Record the release commit/SHA, migration version and the backup snapshot used for the restore row.
- A row passes only when the observed behavior matches the expected result; otherwise record `Fail` or `Blocked (reason)` and stop the release until reviewed.
- The reconciliation and restore rows must show **zero unexplained differences** (§5).

| # | Check (§5) | Expected result | Result | Notes |
|---|---|---|---|---|
| 1 | Owner enrollment and sign-in | Enrolled once via the trusted terminal; branch context comes from the session | | |
| 2 | Test product lifecycle | Created, explicitly published to one branch; received batch shows correct stock projections | | |
| 3 | Test order lifecycle | Reservation, sale, inventory issue, invoice and payment remain distinct steps | | |
| 4 | Prescription-required order | Only an approved pharmacist review satisfies it; unrelated/unapproved prescription rejected | | |
| 5 | Support ticket isolation | Customer ownership and branch isolation hold | | |
| 6 | Courier visibility | Courier sees only assigned deliveries | | |
| 7 | Zero-stock archive/reactivate | Archived product disappears from all branch storefronts; reactivation stays unpublished until explicit branch publication | | |
| 8 | Archived product stock guards | Adjustment gain and movement rejection cannot receive stock for an archived product | | |
| 9 | Inventory and accounting/WAC reconciliation | Zero unexplained differences | | |
| 10 | Backup restore drill | Latest backup restored to an isolated location; integrity, foreign-key and reconciliation checks pass (`npm run restore-drill`, then this record) | | |

Result values: `Pass` / `Fail` / `Blocked (reason)`.

Environment record:

- Release commit/SHA: ____________________
- Migration version (`latestVersion` from the backup manifest): ____________________
- Backup snapshot used for row 10: ____________________
- Test date: ____________________

## Sign-off

- Performed by: ____________________  Date: ____________
- Release record updated outside the repository (§7): ____________________
- Pharmacy owner acceptance of the release (§7): ____________________  Date: ____________
