import { hasPermission, AuthorizationError } from './authorization.js';
import { resolveActiveBranchId } from './branches.js';
import { readStoreSettings } from './settings.js';

// Use base quantities, not a count of packs, rows or locations. Expiry alerts
// count distinct batches with stock; low stock counts products once, net of
// live reservations and excluding units that cannot be sold today. The alert
// thresholds come from the admin settings document so the console controls them.
export function stockAlerts(db, branchId, now, settings, {all = false} = {}) {
  const lowStockBase = settings.lowStockThreshold, expiryDays = settings.expiryAlertDays;
  const today = now.slice(0, 10);
  const until = new Date(Date.parse(now) + expiryDays * 86400000).toISOString().slice(0, 10);
  const rows = db.prepare(`WITH reserved AS (
      SELECT rl.product_id, rl.batch_id, rl.location_id, sum(rl.quantity_base) AS qty
      FROM stock_reservation_lines rl JOIN stock_reservations r ON r.id=rl.reservation_id
      WHERE rl.branch_id=? AND r.status='active' AND r.expires_at>?
      GROUP BY rl.product_id, rl.batch_id, rl.location_id
    ), balances AS (
      SELECT p.id, p.name, p.sku, u.name AS unit, b.id AS batchId, b.expiry_date AS expiryDate,
        ib.on_hand_base AS onHand, ib.on_hand_base-coalesce(reserved.qty,0) AS available
      FROM inventory_balances ib
      JOIN stock_locations sl ON sl.id=ib.location_id AND sl.branch_id=ib.branch_id
      JOIN products p ON p.id=ib.product_id AND p.is_active=1
      JOIN units u ON u.id=p.base_unit_id
      JOIN batches b ON b.id=ib.batch_id AND b.branch_id=ib.branch_id AND b.product_id=ib.product_id
      LEFT JOIN reserved USING (product_id,batch_id,location_id)
      WHERE ib.branch_id=? AND sl.location_type='saleable' AND sl.is_active=1
        AND b.status='active' AND (b.expiry_date IS NULL OR b.expiry_date>?)
    ), alerts AS (
      SELECT 'lowStock' AS kind, name, sku, unit, CAST(sum(available) AS TEXT) AS quantity, NULL AS expiryDate, NULL AS batchId
      FROM balances GROUP BY id HAVING sum(available)<=?
      UNION ALL
      SELECT 'nearExpiry', name, sku, unit, CAST(sum(onHand) AS TEXT), expiryDate, batchId
      FROM balances WHERE expiryDate<=? GROUP BY batchId HAVING sum(onHand)>0
    ), ranked AS (
      SELECT *, count(*) OVER (PARTITION BY kind) AS total,
        row_number() OVER (PARTITION BY kind ORDER BY expiryDate, CAST(quantity AS INTEGER), sku) AS rank
      FROM alerts
    ) SELECT * FROM ranked WHERE (? OR rank<=3) ORDER BY rank, kind`)
    .all(branchId, now, branchId, today, lowStockBase, until, Number(all));
  return {
    lowStockBase, expiryDays,
    lowStock: rows.find(row => row.kind === 'lowStock')?.total ?? 0,
    nearExpiry: rows.find(row => row.kind === 'nearExpiry')?.total ?? 0,
    alerts: rows.map(({ total, rank, batchId, ...alert }) => all ? {...alert, batchId} : alert)
  };
}

export function summarizeSalesTotals(rows, fallbackCurrency = null) {
  const salesCount = rows.reduce((total, row) => total + row.count, 0);
  if (rows.length > 1) {
    return { salesTotalMinor: null, salesCount, salesMixedCurrency: true };
  }
  const currency = rows[0] ?? fallbackCurrency;
  return {
    salesTotalMinor: rows[0]?.totalMinor ?? '0',
    salesCount,
    ...(currency ? {
      currencyCode: currency.currencyCode,
      minorUnitScale: Number(currency.minorUnitScale),
    } : {}),
  };
}

function todaySummary(db, branchId, now, settings) {
  const today = now.slice(0, 10);
  const orders = db.prepare(`
    SELECT count(*) AS count FROM orders
    WHERE branch_id = ? AND substr(submitted_at, 1, 10) = ?`).get(branchId, today).count;
  const sales = db.prepare(`
    SELECT currency_code AS currencyCode, currency_minor_scale AS minorUnitScale,
      CAST(COALESCE(sum(total_minor), 0) AS TEXT) AS totalMinor, count(*) AS count
    FROM sales
    WHERE branch_id = ? AND status = 'posted' AND substr(posted_at, 1, 10) = ?
    GROUP BY currency_code, currency_minor_scale`).all(branchId, today);
  const fallbackCurrency = db.prepare(`
    SELECT code AS currencyCode, minor_unit_scale AS minorUnitScale
    FROM currencies WHERE code = ? AND is_active = 1
  `).get(settings.currencyCode) ?? db.prepare(`
    SELECT code AS currencyCode, minor_unit_scale AS minorUnitScale
    FROM currencies WHERE is_base = 1 AND is_active = 1
  `).get();
  return { orders, ...summarizeSalesTotals(sales, fallbackCurrency) };
}

export function readDashboard(db, { userId, now = new Date().toISOString() }) {
  const branchId = resolveActiveBranchId(db, userId);
  if (!branchId) throw new AuthorizationError('FORBIDDEN');
  const branch = db.prepare('SELECT id, name FROM branches WHERE id = ? AND is_active = 1').get(branchId);
  if (!branch) throw new AuthorizationError('FORBIDDEN');
  const can = permissionCode => hasPermission(db, { userId, branchId, permissionCode });
  const settings = readStoreSettings(db);
  const result = { branchId: branch.id, branchName: branch.name, asOf: now };
  if (can('orders.read')) {
    // Submitted orders advance to under_review on queue read (migration 0036),
    // so the live workload counter reflects the review queue, never a dead
    // submitted bucket.
    result.orders = db.prepare(`SELECT count(*) FILTER (WHERE status='under_review') AS underReview
      FROM orders WHERE branch_id=?`).get(branchId);
    result.recentOrders = db.prepare(`SELECT o.order_number AS orderNumber, o.contact_name AS name,
        o.status, o.delivery_method AS deliveryMethod, o.submitted_at AS submittedAt,
        o.currency_code AS currencyCode, c.minor_unit_scale AS minorUnitScale,
        (SELECT CAST(COALESCE(sum((ol.quoted_unit_price_minor * ol.entered_quantity_numerator
          + ol.entered_quantity_denominator / 2) / ol.entered_quantity_denominator), 0) AS TEXT)
         FROM order_lines ol WHERE ol.order_id = o.id AND ol.quoted_unit_price_minor IS NOT NULL)
        AS totalMinor
      FROM orders o JOIN currencies c ON c.code=o.currency_code
      WHERE o.branch_id=? ORDER BY o.submitted_at DESC, o.id DESC LIMIT 6`).all(branchId);
    result.today = todaySummary(db, branchId, now, settings);
  }
  if (can('inventory.read')) result.inventory = stockAlerts(db, branchId, now, settings);
  const clinical = can('prescriptions.read');
  if (clinical) {
    result.pendingPrescriptions = db.prepare(`SELECT count(*) AS n FROM prescriptions
      WHERE branch_id=? AND status IN ('pending_review','in_review')`).get(branchId).n;
  }
  if (can('treatment_requests.read')) {
    // Same workload definition as the notification bell's treatment summary
    // (summary.new + summary.awaitingPatient): submitted and quoted requests.
    result.pendingTreatmentRequests = db.prepare(`SELECT count(*) AS n FROM treatment_requests
      WHERE branch_id=? AND status IN ('submitted','quoted')`).get(branchId).n;
  }
  if (can('customers.account.link')) {
    result.activeCustomers = db.prepare(`SELECT count(*) AS n FROM customer_user_links l
      JOIN customers c ON c.id=l.customer_id AND c.is_active=1
      JOIN users u ON u.id=l.user_id AND u.is_active=1
      JOIN credentials cr ON cr.user_id=u.id
      WHERE l.linked_branch_id=? AND l.revoked_at IS NULL`).get(branchId).n;
  }
  const support = can('support.manage');
  if (support || clinical) {
    result.openTickets = db.prepare(`SELECT count(*) AS n FROM support_tickets
      WHERE branch_id=? AND status NOT IN ('resolved','closed')
        AND ((? AND category<>'clinical') OR (? AND category='clinical'))`)
      .get(branchId, Number(support), Number(clinical)).n;
  }
  return result;
}
