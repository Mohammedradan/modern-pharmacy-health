import { stockAlerts } from '../services/dashboard.js';
import { readStoreSettings } from '../services/settings.js';
import { listInventoryBalances, listInventoryBatches } from './service.js';

// One read transaction and one clock for the batch totals, live holds and alerts.
export function inventoryOverview(db, branchId, now) {
  db.exec('SAVEPOINT inventory_overview');
  try {
    const locations = db.prepare(`SELECT id,code,name,location_type AS type FROM stock_locations
      WHERE branch_id=? AND is_active=1 ORDER BY code,id`).all(branchId);
    const balances = listInventoryBalances(db, {branchId, now});
    const batches = listInventoryBatches(db, {branchId, now}).map(({original_unit_cost_scaled, ...batch}) => batch);
    const alerts = stockAlerts(db, branchId, now, readStoreSettings(db), {all:true});
    return {branchId, asOf:now, locations, balances, batches, alerts};
  } finally {
    db.exec('RELEASE inventory_overview');
  }
}

// One row per posted movement line: a receipt may have many products/batches.
export function movementHistory(db, branchId, query) {
  const offset = Number(query.offset ?? 0);
  const search = String(query.search ?? '').trim().toLowerCase();
  const type = String(query.type ?? '');
  const location = String(query.location ?? '');
  if (!Number.isSafeInteger(offset) || offset < 0 || search.length > 128 || type.length > 40 || location.length > 128) {
    throw new TypeError('Invalid movement filter.');
  }
  const rows = db.prepare(`SELECT l.id,m.id AS movementId,m.movement_type AS type,m.posted_at AS postedAt,
      m.reason,p.name,p.sku,b.batch_number AS batchNumber,u.name AS unit,
      f.name AS origin,t.name AS destination,CAST(l.quantity_base AS TEXT) AS quantity
    FROM stock_movements m JOIN stock_movement_lines l ON m.id=l.movement_id AND m.branch_id=l.branch_id
    JOIN products p ON p.id=l.product_id JOIN units u ON u.id=p.base_unit_id
    JOIN batches b ON b.id=l.batch_id AND b.branch_id=l.branch_id
    LEFT JOIN stock_locations f ON f.id=l.from_location_id AND f.branch_id=l.branch_id
    LEFT JOIN stock_locations t ON t.id=l.to_location_id AND t.branch_id=l.branch_id
    WHERE m.branch_id=? AND m.status='posted' AND (?='' OR m.movement_type=?)
      AND (?='' OR l.from_location_id=? OR l.to_location_id=?)
      AND (?='' OR instr(lower(p.name||' '||p.sku||' '||coalesce(b.batch_number,'')||' '||m.id),?)>0)
    ORDER BY m.posted_at DESC,m.rowid DESC,l.id LIMIT 13 OFFSET ?`)
    .all(branchId,type,type,location,location,location,search,search,offset);
  return {branchId, rows:rows.slice(0,12), hasMore:rows.length>12};
}
