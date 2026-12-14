// Only the actor's own drafts and recent receipts; posting permission alone
// must not become a branch-wide inventory history permission.
export function receivingWorkspace(db, branchId, userId) {
  const quarantine = Boolean(
    db
      .prepare(
        `SELECT 1 FROM stock_locations WHERE branch_id=?
    AND is_active=1 AND location_type='quarantine'`,
      )
      .get(branchId),
  );
  const receipts = db
    .prepare(
      `SELECT id,receipt_number AS number,received_at AS receivedAt,
    source_type AS source,source_reference AS reference,status FROM goods_receipts
    WHERE branch_id=? AND created_by=? AND (status='draft' OR id IN (
      SELECT id FROM goods_receipts WHERE branch_id=? AND created_by=? AND status='posted'
      ORDER BY received_at DESC,id LIMIT 30)) ORDER BY received_at DESC,id`,
    )
    .all(branchId, userId, branchId, userId);
  const lines = db.prepare(`SELECT l.id,p.name,p.sku,sl.code AS location,l.batch_number AS batch,
    l.expiry_date AS expiry,CAST(l.base_quantity AS TEXT) AS quantity,
    CAST(l.rejected_quantity_base AS TEXT) AS rejected,CAST(l.unit_cost_scaled AS TEXT) AS cost
    FROM goods_receipt_lines l JOIN products p ON p.id=l.product_id
    JOIN stock_locations sl ON sl.id=l.location_id AND sl.branch_id=l.branch_id
    WHERE l.branch_id=? AND l.receipt_id=? ORDER BY l.rowid`);
  return { quarantine, receipts: receipts.map((r) => ({ ...r, lines: lines.all(branchId, r.id) })) };
}
