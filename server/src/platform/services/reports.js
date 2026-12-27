import { assertPermission } from './authorization.js';
import { readStoreSettings } from './settings.js';

export class ReportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReportError';
    this.code = code;
  }
}

export const REPORT_TABS = Object.freeze(['sales', 'purchasing', 'inventory', 'activity', 'financial']);

/** Order states a manager may filter by; mirrors the orders table CHECK list. */
export const REPORT_ORDER_STATUSES = Object.freeze([
  'submitted', 'under_review', 'accepted', 'preparing', 'ready', 'dispatched',
  'delivered', 'rejected', 'cancelled', 'delivery_failed', 'needs_revalidation'
]);

function dateRange(from, to, now) {
  const today = now.slice(0, 10);
  const start = from === undefined || from === null || from === '' ? shiftDays(today, -29) : from;
  const end = to === undefined || to === null || to === '' ? today : to;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    throw new ReportError('INVALID_RANGE', 'النطاق الزمني يجب أن يكون بصيغة YYYY-MM-DD.');
  }
  if (![start,end].every(day=>Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day))
    throw new ReportError('INVALID_RANGE','التاريخ غير صالح.');
  if (start > end) throw new ReportError('INVALID_RANGE', 'تاريخ البداية يجب أن يسبق تاريخ النهاية.');
  if (end > today) throw new ReportError('INVALID_RANGE', 'لا يمكن تقرير مستقبلي حتى تاريخ اليوم.');
  return { from: start, to: end, fromTs: `${start}T00:00:00.000Z`, toTs: `${end}T23:59:59.999Z` };
}

/**
 * SQLite hands back INTEGER aggregates as BigInt-safe values, but a connection-local
 * fixture (or a driver that binds numbers as REAL) may return 9000.0. Normalise
 * both shapes so a huge money column never silently leaves BigInt arithmetic.
 */
function toBig(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  const text = String(value ?? '0');
  const integer = text.includes('.') ? text.slice(0, text.indexOf('.')) : text;
  return BigInt(integer === '' || integer === '-' ? '0' : integer);
}

function shiftDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86400000).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86400000);
}

/**
 * Optional report filters. Every value is an opaque identifier that is only ever
 * bound to a prepared statement after the permission and branch checks ran, so a
 * forged identifier can at most select nothing.
 */
function reportFilters(raw) {
  const query = raw && typeof raw === 'object' ? raw : {};
  const pick = key => {
    const value = query[key];
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 64) return null;
    return trimmed;
  };
  const orderStatus = pick('orderStatus');
  if (orderStatus !== null && !REPORT_ORDER_STATUSES.includes(orderStatus)) {
    throw new ReportError('INVALID_FILTER', 'حالة الطلب المطلوبة غير معروفة.');
  }
  // Free-text search (product name/SKU, supplier, movement reason) is matched
  // literally with instr() on the server, never as a LIKE pattern.
  let search = null;
  if (typeof query.search === 'string') {
    const trimmed = query.search.trim();
    if (trimmed) {
      if (trimmed.length > 120) throw new ReportError('INVALID_FILTER', 'نص البحث طويل جداً.');
      search = trimmed;
    }
  }
  return {
    employeeId: pick('employeeId'),
    supplierId: pick('supplierId'),
    categoryId: pick('categoryId'),
    paymentMethodId: pick('paymentMethodId'),
    orderStatus,
    search
  };
}

/**
 * Filter option lists travel inside the report payload: the accountant role holds
 * `reports.read` only, so the staff, supplier, category and payment-method
 * endpoints (each guarded by another permission) must never be called from the
 * reports screen. Every list below is scoped to the requested branch.
 */
function reportOptions(db, branchId) {
  const employees = db.prepare(`
    SELECT u.id, u.display_name AS name
    FROM branch_users bu JOIN users u ON u.id = bu.user_id
    WHERE bu.branch_id = ? AND bu.is_active = 1 AND u.is_active = 1
    ORDER BY u.display_name, u.id`).all(branchId);
  const suppliers = db.prepare(`
    SELECT id, supplier_code AS code, name FROM suppliers
    WHERE branch_id = ? ORDER BY supplier_code, name`).all(branchId);
  const categories = db.prepare(`
    SELECT id, code, name FROM categories WHERE is_active = 1 ORDER BY code, name`).all();
  const paymentMethods = db.prepare(`
    SELECT id, code, name FROM payment_methods
    WHERE branch_id = ? AND is_active = 1 ORDER BY code, name`).all(branchId);
  return { employees, suppliers, categories, paymentMethods, orderStatuses: [...REPORT_ORDER_STATUSES] };
}

// Preserve the historical half-up rounding per non-negative order line without
// letting SQLite promote a large price × numerator intermediate to REAL.
const prepared = new WeakSet();
function prepareQuote(db) {
  if (prepared.has(db)) return;
  db.function('report_quote', { deterministic: true, directOnly: true, useBigIntArguments: true },
    (price, numerator, denominator) => price === null ? 0n : (price * numerator + denominator / 2n) / denominator);
  prepared.add(db);
}

function salesReport(db, branchId, range, filters) {
  // Predicates are appended only when the filter is set: a report with no
  // filters must run exactly the historical SQL (frozen by its own tests).
  const orderPredicates = [];
  const orderParams = [];
  if (filters.orderStatus) { orderPredicates.push('AND o.status = ?'); orderParams.push(filters.orderStatus); }
  if (filters.employeeId) { orderPredicates.push('AND o.created_by = ?'); orderParams.push(filters.employeeId); }
  const perOrder = db.prepare(`
    SELECT o.id, o.status,
      (SELECT CAST(COALESCE(sum(report_quote(ol.quoted_unit_price_minor, ol.entered_quantity_numerator, ol.entered_quantity_denominator)), 0) AS TEXT)
       FROM order_lines ol WHERE ol.order_id = o.id AND ol.quoted_unit_price_minor IS NOT NULL) AS valueMinor
    FROM orders o WHERE o.branch_id = ? AND o.submitted_at >= ? AND o.submitted_at <= ?
      ${orderPredicates.join(' ')}`)
    .all(branchId, range.fromTs, range.toTs, ...orderParams);
  const byStatus = {};
  let ordersCount = 0, ordersValueMinor = 0n;
  for (const row of perOrder) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    ordersCount += 1;
    ordersValueMinor += BigInt(row.valueMinor);
  }
  const salePredicates = [];
  const saleParams = [];
  if (filters.employeeId) { salePredicates.push('AND s.created_by = ?'); saleParams.push(filters.employeeId); }
  if (filters.paymentMethodId) {
    // Only sales that a posted payment of the requested method actually settled.
    salePredicates.push(`AND EXISTS (SELECT 1 FROM payments p
        JOIN payment_allocations pa ON pa.payment_id = p.id AND pa.branch_id = p.branch_id
        JOIN invoices i ON i.id = pa.invoice_id AND i.branch_id = pa.branch_id
        WHERE i.sale_id = s.id AND p.branch_id = s.branch_id
          AND p.payment_method_id = ? AND p.status = 'posted')`);
    saleParams.push(filters.paymentMethodId);
  }
  // gross = total + discount − tax, which equals the subtotal without selecting a
  // column the frozen sales-report fixture does not declare.
  const sales = db.prepare(`
    SELECT s.status, count(*) AS count,
      CAST(COALESCE(sum(s.total_minor), 0) AS TEXT) AS totalMinor,
      CAST(COALESCE(sum(s.discount_minor), 0) AS TEXT) AS discountMinor,
      CAST(COALESCE(sum(s.tax_minor), 0) AS TEXT) AS taxMinor
    FROM sales s WHERE s.branch_id = ?
      AND COALESCE(s.posted_at, s.created_at) >= ? AND COALESCE(s.posted_at, s.created_at) <= ?
      ${salePredicates.join(' ')}
    GROUP BY s.status`).all(branchId, range.fromTs, range.toTs, ...saleParams);
  const posted = sales.find(row => row.status === 'posted');
  const cancelled = sales.find(row => row.status === 'cancelled');
  const postedTotal = BigInt(posted?.totalMinor ?? 0);
  const postedDiscount = BigInt(posted?.discountMinor ?? 0);
  const postedTax = BigInt(posted?.taxMinor ?? 0);
  const postedGross = postedTotal + postedDiscount - postedTax;
  const revenue = {
    // `total_minor` is already net of the discount (subtotal − discount + tax), so
    // the net figure is the posted total itself and the gross one adds the discount back.
    grossMinor: String(postedGross),
    discountMinor: String(postedDiscount),
    taxMinor: String(postedTax),
    netMinor: String(postedTotal),
    cancelledCount: cancelled?.count ?? 0,
    cancelledMinor: String(BigInt(cancelled?.totalMinor ?? 0)),
    discountRatePermille: postedGross > 0n
      ? Number((postedDiscount * 1000n + postedGross / 2n) / postedGross)
      : 0
  };
  // Only what the schema really stores: cancelled sales and inventory return
  // movements. There is no customer-refund table, so no refund figure is invented.
  const returns = db.prepare(`
    SELECT
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'return_in' THEN 1 ELSE 0 END), 0) AS INTEGER) AS returnInCount,
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'return_in' THEN l.quantity_base ELSE 0 END), 0) AS INTEGER) AS returnInQuantity,
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'return_out' THEN 1 ELSE 0 END), 0) AS INTEGER) AS returnOutCount,
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'return_out' THEN l.quantity_base ELSE 0 END), 0) AS INTEGER) AS returnOutQuantity
    FROM stock_movements m
    JOIN stock_movement_lines l ON l.movement_id = m.id AND l.branch_id = m.branch_id
    WHERE m.branch_id = ? AND m.status = 'posted'
      AND m.occurred_at >= ? AND m.occurred_at <= ?`).get(branchId, range.fromTs, range.toTs);
  const collectionPredicates = [];
  const collectionParams = [];
  if (filters.paymentMethodId) { collectionPredicates.push('AND pm.id = ?'); collectionParams.push(filters.paymentMethodId); }
  const collections = db.prepare(`
    SELECT pm.id AS methodId, pm.code, pm.name, count(*) AS count,
      CAST(COALESCE(sum(p.amount_minor), 0) AS TEXT) AS totalMinor
    FROM payments p JOIN payment_methods pm ON pm.id = p.payment_method_id AND pm.branch_id = p.branch_id
    WHERE p.branch_id = ? AND p.status = 'posted'
      AND p.posted_at >= ? AND p.posted_at <= ?
      ${collectionPredicates.join(' ')}
    GROUP BY pm.id ORDER BY totalMinor DESC`).all(branchId, range.fromTs, range.toTs, ...collectionParams)
    .map(row => ({ ...row, totalMinor: String(row.totalMinor) }));
  const collectionsTotalMinor = collections.reduce((total, row) => total + toBig(row.totalMinor), 0n);
  return {
    range,
    orders: { count: ordersCount, byStatus, valueMinor: String(ordersValueMinor) },
    sales: sales.map(row => ({ status: row.status, count: row.count,
      totalMinor: String(row.totalMinor), discountMinor: String(row.discountMinor),
      taxMinor: String(row.taxMinor) })),
    postedTotalMinor: String(posted?.totalMinor ?? 0),
    postedCount: posted?.count ?? 0,
    revenue,
    returns,
    collections: { count: collections.reduce((n, row) => n + row.count, 0),
      totalMinor: String(collectionsTotalMinor), byMethod: collections }
  };
}

function purchasingReport(db, branchId, range, filters) {
  const supplierPredicate = filters.supplierId ? 'AND supplier_id = ?' : '';
  const invoiceParams = [range.to, range.to, branchId, range.from, range.to];
  if (filters.supplierId) invoiceParams.push(filters.supplierId);
  const invoices = db.prepare(`
    SELECT count(*) AS count,
      CAST(COALESCE(sum(total_base_minor), 0) AS TEXT) AS totalMinor,
      CAST(COALESCE(sum(CASE WHEN due_date IS NOT NULL AND due_date < ? AND status='posted'
        THEN total_base_minor ELSE 0 END), 0) AS TEXT) AS overdueMinor,
      CAST(COALESCE(sum(CASE WHEN due_date IS NOT NULL AND due_date < ? AND status='posted'
        THEN 1 ELSE 0 END), 0) AS INTEGER) AS overdueCount
    FROM supplier_invoices WHERE branch_id = ?
      AND invoice_date >= ? AND invoice_date <= ? ${supplierPredicate}`)
    .get(...invoiceParams);
  const paymentParams = [branchId, range.fromTs, range.toTs];
  if (filters.supplierId) paymentParams.push(filters.supplierId);
  const payments = db.prepare(`
    SELECT count(*) AS count, CAST(COALESCE(sum(amount_minor), 0) AS TEXT) AS totalMinor
    FROM supplier_payments WHERE branch_id = ? AND status = 'posted'
      AND paid_at >= ? AND paid_at <= ? ${supplierPredicate}`).get(...paymentParams);
  const supplierParams = [branchId];
  let supplierWhere = 's.branch_id = ?';
  if (filters.supplierId) { supplierWhere += ' AND s.id = ?'; supplierParams.push(filters.supplierId); }
  const suppliers = db.prepare(`
    SELECT s.id, s.supplier_code AS code, s.name,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_ledger_entries l
        WHERE l.supplier_id = s.id AND l.branch_id = s.branch_id), 0) AS TEXT) AS invoiceMinor,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_payment_ledger_entries l
        WHERE l.supplier_id = s.id AND l.branch_id = s.branch_id), 0) AS TEXT) AS paidMinor,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_return_ledger_entries l
        WHERE l.supplier_id = s.id AND l.branch_id = s.branch_id), 0) AS TEXT) AS returnMinor
    FROM suppliers s WHERE ${supplierWhere} ORDER BY s.supplier_code`).all(...supplierParams)
    .map(row => ({ id: row.id, code: row.code, name: row.name,
      invoiceMinor: String(row.invoiceMinor), paidMinor: String(row.paidMinor),
      returnMinor: String(row.returnMinor),
      balanceMinor: String(BigInt(row.invoiceMinor) - BigInt(row.paidMinor) - BigInt(row.returnMinor)) }));
  const settlement = {
    dueMinor: String(BigInt(invoices.totalMinor) - BigInt(payments.totalMinor)),
    overdueMinor: String(invoices.overdueMinor),
    overdueCount: invoices.overdueCount,
    balanceMinor: String(suppliers.reduce((total, row) => total + toBig(row.balanceMinor), 0n))
  };
  return {
    range,
    invoices: { count: invoices.count, totalMinor: String(invoices.totalMinor),
      overdueMinor: String(invoices.overdueMinor), overdueCount: invoices.overdueCount },
    payments: { count: payments.count, totalMinor: String(payments.totalMinor) },
    suppliers,
    settlement
  };
}

function inventoryReport(db, branchId, range, settings, now, filters) {
  const today = now.slice(0, 10);
  const categoryPredicate = filters.categoryId ? 'AND p.category_id = ?' : '';
  const categoryParam = filters.categoryId ? [filters.categoryId] : [];
  const lowStock = db.prepare(`
    WITH available AS (
      SELECT p.id, p.sku, p.name, u.name AS unit,
        CAST(COALESCE(sum(ib.on_hand_base - COALESCE((
          SELECT sum(srl.quantity_base) FROM stock_reservation_lines srl
          JOIN stock_reservations sr ON sr.id = srl.reservation_id
          WHERE srl.branch_id = ib.branch_id AND srl.location_id = ib.location_id
            AND srl.product_id = ib.product_id AND srl.batch_id = ib.batch_id
            AND sr.status = 'active' AND sr.expires_at > ?), 0)), 0) AS INTEGER) AS quantity
      FROM inventory_balances ib
      JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
      JOIN products p ON p.id = ib.product_id AND p.is_active = 1
      JOIN units u ON u.id = p.base_unit_id
      WHERE ib.branch_id = ? AND sl.location_type = 'saleable' AND sl.is_active = 1
        ${categoryPredicate}
      GROUP BY p.id
    ) SELECT sku, name, unit, quantity FROM available
      WHERE quantity <= ? ORDER BY quantity, sku LIMIT 200`)
    .all(now, branchId, ...categoryParam, settings.lowStockThreshold);
  const until = shiftDays(today, settings.expiryAlertDays);
  const nearExpiry = db.prepare(`
    SELECT p.sku, p.name, b.expiry_date AS expiryDate, b.batch_number AS batchNumber,
      CAST(sum(ib.on_hand_base) AS INTEGER) AS quantity, u.name AS unit
    FROM inventory_balances ib
    JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
    JOIN batches b ON b.id = ib.batch_id AND b.branch_id = ib.branch_id AND b.product_id = ib.product_id
    JOIN products p ON p.id = ib.product_id AND p.is_active = 1
    JOIN units u ON u.id = p.base_unit_id
    WHERE ib.branch_id = ? AND sl.location_type = 'saleable' AND sl.is_active = 1
      AND b.status = 'active' AND b.expiry_date IS NOT NULL
      AND b.expiry_date >= ? AND b.expiry_date <= ?
      ${categoryPredicate}
    GROUP BY b.id HAVING sum(ib.on_hand_base) > 0
    ORDER BY b.expiry_date, p.sku LIMIT 200`).all(branchId, today, until, ...categoryParam);
  const expired = db.prepare(`
    SELECT CAST(COALESCE(sum(ib.on_hand_base), 0) AS INTEGER) AS quantity, count(*) AS batchCount
    FROM inventory_balances ib
    JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
    JOIN batches b ON b.id = ib.batch_id AND b.branch_id = ib.branch_id
    WHERE ib.branch_id = ? AND sl.location_type = 'saleable' AND sl.is_active = 1
      AND b.expiry_date IS NOT NULL AND b.expiry_date < ? AND ib.on_hand_base > 0`)
    .get(branchId, today);
  // 30/60/90 day windows over every saleable batch that still holds stock.
  const expiring = db.prepare(`
    SELECT bt.expiry_date AS expiryDate, CAST(sum(ib.on_hand_base) AS INTEGER) AS quantity
    FROM batches bt
    JOIN inventory_balances ib ON ib.batch_id = bt.id AND ib.branch_id = bt.branch_id
      AND ib.product_id = bt.product_id
    JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
    JOIN products p ON p.id = ib.product_id AND p.is_active = 1
    WHERE bt.branch_id = ? AND bt.status = 'active' AND bt.expiry_date IS NOT NULL
      AND sl.location_type = 'saleable' AND sl.is_active = 1
      ${categoryPredicate}
    GROUP BY bt.id HAVING sum(ib.on_hand_base) > 0`).all(branchId, ...categoryParam);
  const buckets = [
    { days: 30, batchCount: 0, quantity: 0 },
    { days: 60, batchCount: 0, quantity: 0 },
    { days: 90, batchCount: 0, quantity: 0 }
  ];
  let expiredBatchCount = 0, expiredQuantity = 0;
  for (const row of expiring) {
    const left = daysBetween(today, row.expiryDate);
    if (left < 0) { expiredBatchCount += 1; expiredQuantity += row.quantity; continue; }
    for (const bucket of buckets) {
      if (left <= bucket.days) { bucket.batchCount += 1; bucket.quantity += row.quantity; break; }
      }
  }
  // Blocked and quarantined batches are counted in every location: they are not
  // sellable, so restricting the figure to saleable locations would hide them.
  const blocked = db.prepare(`
    SELECT count(DISTINCT bt.id) AS batchCount, CAST(COALESCE(sum(ib.on_hand_base), 0) AS INTEGER) AS quantity
    FROM batches bt
    JOIN inventory_balances ib ON ib.batch_id = bt.id AND ib.branch_id = bt.branch_id
      AND ib.product_id = bt.product_id
    JOIN products p ON p.id = ib.product_id
    WHERE bt.branch_id = ? AND bt.status IN ('quarantine', 'blocked') AND ib.on_hand_base > 0
      ${categoryPredicate}`).get(branchId, ...categoryParam);
  const writeOff = db.prepare(`
    SELECT count(DISTINCT m.id) AS movementCount,
      CAST(COALESCE(sum(l.quantity_base), 0) AS INTEGER) AS quantity
    FROM stock_movements m
    JOIN stock_movement_lines l ON l.movement_id = m.id AND l.branch_id = m.branch_id
    WHERE m.branch_id = ? AND m.movement_type = 'adjustment_loss' AND m.status = 'posted'
      AND m.occurred_at >= ? AND m.occurred_at <= ?`).get(branchId, range.fromTs, range.toTs);
  return {
    range,
    thresholds: { lowStockThreshold: settings.lowStockThreshold, expiryAlertDays: settings.expiryAlertDays },
    lowStock, nearExpiry,
    expired: { batchCount: expired.batchCount, quantity: String(expired.quantity) },
    expiry: {
      today,
      buckets,
      expired: { batchCount: expiredBatchCount, quantity: expiredQuantity },
      blocked: { batchCount: blocked.batchCount, quantity: blocked.quantity }
    },
    writeOff: { movementCount: writeOff.movementCount, quantity: writeOff.quantity }
  };
}

/** Direction bucket shown in the UI: stock in, stock out, or an adjustment. */
export const MOVEMENT_DIRECTIONS = Object.freeze({
  receipt: 'in', return_in: 'in',
  issue: 'out', return_out: 'out',
  adjustment_gain: 'adjustment', adjustment_loss: 'adjustment',
  transfer: 'adjustment', reversal: 'adjustment'
});

function activityReport(db, branchId, range, filters) {
  const categoryPredicate = filters.categoryId ? 'AND p.category_id = ?' : '';
  const categoryParam = filters.categoryId ? [filters.categoryId] : [];
  const search = filters.search || null;
  const topSearchPredicate = search
    ? 'AND (instr(lower(ol.product_name_snapshot), lower(?)) > 0 OR instr(lower(ol.sku_snapshot), lower(?)) > 0)' : '';
  const topSearchParam = search ? [search, search] : [];
  const topProducts = db.prepare(`
    SELECT ol.sku_snapshot AS sku, ol.product_name_snapshot AS name,
      count(DISTINCT ol.order_id) AS orderCount,
      CAST(sum(ol.base_quantity) AS INTEGER) AS quantity,
      CAST(COALESCE(sum(report_quote(ol.quoted_unit_price_minor, ol.entered_quantity_numerator, ol.entered_quantity_denominator)), 0) AS TEXT) AS valueMinor
    FROM order_lines ol JOIN orders o ON o.id = ol.order_id AND o.branch_id = ol.branch_id
    JOIN products p ON p.id = ol.product_id
    WHERE ol.branch_id = ? AND o.submitted_at >= ? AND o.submitted_at <= ?
      ${categoryPredicate} ${topSearchPredicate}
    GROUP BY ol.sku_snapshot, ol.product_name_snapshot
    ORDER BY quantity DESC, CAST(valueMinor AS INTEGER) DESC LIMIT 20`)
    .all(branchId, range.fromTs, range.toTs, ...categoryParam, ...topSearchParam)
    .map(row => ({ ...row, quantity: String(row.quantity), valueMinor: String(row.valueMinor) }));
  const fulfillmentStatus = db.prepare(`
    SELECT status, delivery_method AS deliveryMethod, count(*) AS count
    FROM fulfillments WHERE branch_id = ? AND created_at >= ? AND created_at <= ?
    GROUP BY status, deliveryMethod ORDER BY status`).all(branchId, range.fromTs, range.toTs);
  const couriers = db.prepare(`
    SELECT u.display_name AS courierName, count(*) AS assigned,
      CAST(COALESCE(sum(CASE WHEN f.status = 'delivered' THEN 1 ELSE 0 END), 0) AS INTEGER) AS delivered
    FROM courier_assignments ca
    JOIN fulfillments f ON f.id = ca.fulfillment_id AND f.branch_id = ca.branch_id
    JOIN users u ON u.id = ca.courier_user_id
    WHERE ca.branch_id = ? AND ca.assigned_at >= ? AND ca.assigned_at <= ? AND ca.revoked_at IS NULL
    GROUP BY u.id, u.display_name ORDER BY delivered DESC, assigned DESC LIMIT 20`).all(
      branchId, range.fromTs, range.toTs);
  const dailyOrders = db.prepare(`
    SELECT substr(submitted_at, 1, 10) AS day, count(*) AS count
    FROM orders WHERE branch_id = ? AND submitted_at >= ? AND submitted_at <= ?
    GROUP BY day ORDER BY day`).all(branchId, range.fromTs, range.toTs);
  // Items with no order line in the period but stock on hand: slow movers, not
  // "dead stock" judged by inventory value, which this module does not own.
  const leastMoving = db.prepare(`
    SELECT p.sku, p.name, c.name AS category,
      CAST(COALESCE((SELECT sum(ib.on_hand_base) FROM inventory_balances ib
        WHERE ib.branch_id = ? AND ib.product_id = p.id), 0) AS INTEGER) AS quantity
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.is_active = 1
      AND NOT EXISTS (SELECT 1 FROM order_lines ol
        JOIN orders o ON o.id = ol.order_id AND o.branch_id = ol.branch_id
        WHERE ol.product_id = p.id AND ol.branch_id = ?
          AND o.submitted_at >= ? AND o.submitted_at <= ?)
      ${categoryPredicate}
      ${search ? 'AND (instr(lower(p.name), lower(?)) > 0 OR instr(lower(p.sku), lower(?)) > 0)' : ''}
    ORDER BY quantity DESC, p.sku LIMIT 20`)
    .all(branchId, branchId, range.fromTs, range.toTs, ...categoryParam, ...(search ? [search, search] : []));
  // Margin comes from the WAC cost actually recorded for each issue (scale 1e6);
  // lines without a recorded issue cost report no margin instead of an invented one.
  const margins = db.prepare(`
    SELECT p.sku, p.name,
      CAST(sum(sl.base_quantity) AS INTEGER) AS quantity,
      CAST(COALESCE(sum(sl.line_total_minor), 0) AS TEXT) AS revenueMinor,
      CAST(COALESCE(sum(ic.cogs_value_scaled), 0) AS TEXT) AS cogsScaled,
      CAST(COALESCE(sum(CASE WHEN ic.id IS NULL THEN sl.base_quantity ELSE 0 END), 0) AS INTEGER) AS uncostedQuantity
    FROM sale_lines sl
    JOIN sales s ON s.id = sl.sale_id AND s.branch_id = sl.branch_id
    JOIN products p ON p.id = sl.product_id
    LEFT JOIN sale_issue_lines sil ON sil.sale_line_id = sl.id AND sil.branch_id = sl.branch_id
    LEFT JOIN inventory_issue_costs ic ON ic.sale_issue_line_id = sil.id
    WHERE s.branch_id = ? AND s.status = 'posted'
      AND COALESCE(s.posted_at, s.created_at) >= ? AND COALESCE(s.posted_at, s.created_at) <= ?
      ${categoryPredicate}
    GROUP BY p.id ORDER BY revenueMinor DESC LIMIT 20`)
    .all(branchId, range.fromTs, range.toTs, ...categoryParam);
  const base = db.prepare('SELECT minor_unit_scale AS scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  const divisor = 10n ** BigInt(Math.max(0, 6 - Number(base?.scale ?? 2)));
  const productMargins = margins.map(row => {
    const cogsMinor = (BigInt(row.cogsScaled) + divisor / 2n) / divisor;
    const revenueMinor = BigInt(row.revenueMinor);
    const marginMinor = revenueMinor - cogsMinor;
    return {
      sku: row.sku, name: row.name, quantity: row.quantity,
      revenueMinor: String(revenueMinor), cogsMinor: String(cogsMinor),
      marginMinor: String(marginMinor),
      marginPermille: revenueMinor > 0n ? Number((marginMinor * 1000n + revenueMinor / 2n) / revenueMinor) : 0,
      uncostedQuantity: row.uncostedQuantity
    };
  });
  // Posted stock movements with their direction bucket. The supplier is derived
  // only from documents that name one (supplier invoice over a goods receipt,
  // or a supplier return); every other movement honestly reports no supplier.
  const movementPredicates = [];
  const movementParams = [branchId, range.fromTs, range.toTs];
  if (filters.categoryId) { movementPredicates.push('AND p.category_id = ?'); movementParams.push(filters.categoryId); }
  if (filters.supplierId) {
    movementPredicates.push('AND COALESCE(si.supplier_id, sr.supplier_id) = ?');
    movementParams.push(filters.supplierId);
  }
  if (search) {
    movementPredicates.push(`AND (instr(lower(p.name), lower(?)) > 0 OR instr(lower(p.sku), lower(?)) > 0
      OR instr(lower(COALESCE(sup.name, '')), lower(?)) > 0
      OR instr(lower(COALESCE(m.reason, '')), lower(?)) > 0)`);
    movementParams.push(search, search, search, search);
  }
  const movements = db.prepare(`
    SELECT m.id, m.occurred_at AS occurredAt, m.movement_type AS movementType,
      m.source_type AS sourceType, m.source_id AS sourceId, m.reason,
      p.sku, p.name, c.name AS category, u.name AS unit,
      CAST(l.quantity_base AS TEXT) AS quantity,
      CAST(l.line_value_scaled AS TEXT) AS valueScaled,
      b.batch_number AS batchNumber, b.expiry_date AS expiryDate,
      sup.id AS supplierId, sup.supplier_code AS supplierCode, sup.name AS supplierName
    FROM stock_movements m
    JOIN stock_movement_lines l ON l.movement_id = m.id AND l.branch_id = m.branch_id
    JOIN products p ON p.id = l.product_id
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN units u ON u.id = p.base_unit_id
    LEFT JOIN batches b ON b.id = l.batch_id AND b.branch_id = l.branch_id AND b.product_id = l.product_id
    LEFT JOIN supplier_invoices si ON si.goods_receipt_id = m.source_id AND si.branch_id = m.branch_id
      AND m.source_type = 'goods_receipt'
    LEFT JOIN supplier_returns sr ON sr.id = m.source_id AND sr.branch_id = m.branch_id
      AND m.source_type = 'supplier_return'
    LEFT JOIN suppliers sup ON sup.id = COALESCE(si.supplier_id, sr.supplier_id) AND sup.branch_id = m.branch_id
    WHERE m.branch_id = ? AND m.status = 'posted'
      AND m.occurred_at >= ? AND m.occurred_at <= ?
      ${movementPredicates.join(' ')}
    ORDER BY m.occurred_at DESC, m.id DESC, l.id LIMIT 200`)
    .all(...movementParams)
    .map(row => ({
      id: row.id, occurredAt: row.occurredAt, movementType: row.movementType,
      direction: MOVEMENT_DIRECTIONS[row.movementType] ?? 'adjustment',
      sourceType: row.sourceType, sourceId: row.sourceId, reason: row.reason,
      sku: row.sku, name: row.name, category: row.category, unit: row.unit,
      quantity: String(row.quantity),
      valueMinor: String((toBig(row.valueScaled) + divisor / 2n) / divisor),
      batchNumber: row.batchNumber, expiryDate: row.expiryDate,
      supplierId: row.supplierId, supplierCode: row.supplierCode, supplierName: row.supplierName
    }));
  return { range, topProducts, leastMoving, productMargins, movements, fulfillmentStatus, couriers, dailyOrders };
}

/**
 * Financial performance summary. It aggregates the operational tables the reports
 * module already reads (sales, payments, supplier invoices, cash movements) and
 * never posts, reverses or reconciles anything in the accounting module.
 */
function financialReport(db, branchId, range, filters) {
  const sales = db.prepare(`
    SELECT count(*) AS count,
      CAST(COALESCE(sum(total_minor), 0) AS TEXT) AS totalMinor,
      CAST(COALESCE(sum(discount_minor), 0) AS TEXT) AS discountMinor,
      CAST(COALESCE(sum(tax_minor), 0) AS TEXT) AS taxMinor
    FROM sales WHERE branch_id = ? AND status = 'posted'
      AND COALESCE(posted_at, created_at) >= ? AND COALESCE(posted_at, created_at) <= ?`)
    .get(branchId, range.fromTs, range.toTs);
  const cancelled = db.prepare(`
    SELECT count(*) AS count, CAST(COALESCE(sum(total_minor), 0) AS TEXT) AS totalMinor
    FROM sales WHERE branch_id = ? AND status = 'cancelled'
      AND COALESCE(posted_at, created_at) >= ? AND COALESCE(posted_at, created_at) <= ?`)
    .get(branchId, range.fromTs, range.toTs);
  const collectionPredicates = [];
  const collectionParams = [];
  if (filters.paymentMethodId) { collectionPredicates.push('AND pm.id = ?'); collectionParams.push(filters.paymentMethodId); }
  const collections = db.prepare(`
    SELECT pm.id AS methodId, pm.code, pm.name,
      CASE WHEN pm.method_type = 'cash' THEN 'نقدي' ELSE 'تحويل بنكي' END AS methodType,
      count(*) AS count, CAST(COALESCE(sum(p.amount_minor), 0) AS TEXT) AS totalMinor
    FROM payments p JOIN payment_methods pm ON pm.id = p.payment_method_id AND pm.branch_id = p.branch_id
    WHERE p.branch_id = ? AND p.status = 'posted'
      AND p.posted_at >= ? AND p.posted_at <= ?
      ${collectionPredicates.join(' ')}
    GROUP BY pm.id ORDER BY totalMinor DESC`).all(branchId, range.fromTs, range.toTs, ...collectionParams)
    .map(row => ({ ...row, totalMinor: String(row.totalMinor) }));
  const cash = db.prepare(`
    SELECT
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'opening_float' THEN m.amount_minor ELSE 0 END), 0) AS TEXT) AS openingMinor,
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'payment_receipt' THEN m.amount_minor ELSE 0 END), 0) AS TEXT) AS receiptMinor,
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'variance_in' THEN m.amount_minor ELSE 0 END), 0) AS TEXT) AS varianceInMinor,
      CAST(COALESCE(sum(CASE WHEN m.movement_type = 'variance_out' THEN m.amount_minor ELSE 0 END), 0) AS TEXT) AS varianceOutMinor,
      count(DISTINCT m.cash_shift_id) AS shiftCount
    FROM cash_movements m
    WHERE m.branch_id = ? AND m.occurred_at >= ? AND m.occurred_at <= ?`)
    .get(branchId, range.fromTs, range.toTs);
  const shifts = db.prepare(`
    SELECT CAST(COALESCE(sum(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS INTEGER) AS openCount,
      CAST(COALESCE(sum(CASE WHEN status = 'closed' THEN 1 ELSE 0 END), 0) AS INTEGER) AS closedCount,
      CAST(COALESCE(sum(CASE WHEN status = 'closed' THEN variance_minor ELSE 0 END), 0) AS TEXT) AS varianceMinor
    FROM cash_shifts WHERE branch_id = ? AND opened_at >= ? AND opened_at <= ?`)
    .get(branchId, range.fromTs, range.toTs);
  const payables = db.prepare(`
    SELECT count(*) AS invoiceCount,
      CAST(COALESCE(sum(total_base_minor), 0) AS TEXT) AS invoiceMinor,
      CAST(COALESCE(sum(CASE WHEN due_date IS NOT NULL AND due_date < ? THEN total_base_minor ELSE 0 END), 0) AS TEXT) AS overdueMinor
    FROM supplier_invoices WHERE branch_id = ? AND status = 'posted'
      AND invoice_date >= ? AND invoice_date <= ?`).get(range.to, branchId, range.from, range.to);
  const supplierPayments = db.prepare(`
    SELECT count(*) AS count, CAST(COALESCE(sum(amount_minor), 0) AS TEXT) AS totalMinor
    FROM supplier_payments WHERE branch_id = ? AND status = 'posted'
      AND paid_at >= ? AND paid_at <= ?`).get(branchId, range.fromTs, range.toTs);
  const collectedMinor = collections.reduce((total, row) => total + toBig(row.totalMinor), 0n);
  return {
    range,
    revenue: {
      grossMinor: String(BigInt(sales.totalMinor) + BigInt(sales.discountMinor) - BigInt(sales.taxMinor)),
      discountMinor: String(BigInt(sales.discountMinor)),
      taxMinor: String(BigInt(sales.taxMinor)),
      netMinor: String(BigInt(sales.totalMinor)),
      salesCount: sales.count,
      cancelledCount: cancelled.count,
      cancelledMinor: String(BigInt(cancelled.totalMinor))
    },
    collections: { count: collections.reduce((n, row) => n + row.count, 0),
      totalMinor: String(collectedMinor), byMethod: collections },
    cash: {
      openingMinor: String(BigInt(cash.openingMinor)),
      receiptMinor: String(BigInt(cash.receiptMinor)),
      varianceInMinor: String(BigInt(cash.varianceInMinor)),
      varianceOutMinor: String(BigInt(cash.varianceOutMinor)),
      shiftCount: cash.shiftCount,
      openShifts: shifts.openCount,
      closedShifts: shifts.closedCount,
      shiftVarianceMinor: String(BigInt(shifts.varianceMinor))
    },
    payables: {
      invoiceCount: payables.invoiceCount,
      invoiceMinor: String(BigInt(payables.invoiceMinor)),
      paidMinor: String(BigInt(supplierPayments.totalMinor)),
      paymentCount: supplierPayments.count,
      overdueMinor: String(BigInt(payables.overdueMinor)),
      outstandingMinor: String(BigInt(payables.invoiceMinor) - BigInt(supplierPayments.totalMinor))
    }
  };
}

// The summary has one money column, not an exchange rate. Never label mixed
// transaction currencies as base currency in the new report or its export.
function checkCurrency(db,branchId,tab,range,base) {
  const incompatible=(sql,...params)=>db.prepare(sql).get(branchId,base.code,...params);
  const {fromTs,toTs}=range;
  if ((['sales','activity','financial'].includes(tab) && incompatible(`SELECT 1 FROM order_lines l
    JOIN orders o ON o.id=l.order_id AND o.branch_id=l.branch_id WHERE o.branch_id=? AND l.currency_code<>?
    AND l.quoted_unit_price_minor IS NOT NULL AND o.submitted_at BETWEEN ? AND ?`,fromTs,toTs)) ||
    (['sales','financial'].includes(tab) && incompatible(`SELECT 1 FROM sales WHERE branch_id=? AND (currency_code<>? OR currency_minor_scale<>?)
      AND COALESCE(posted_at,created_at) BETWEEN ? AND ?`,base.scale,fromTs,toTs)) ||
    (tab==='financial' && incompatible(`SELECT 1 FROM payments WHERE branch_id=? AND (currency_code<>? OR currency_minor_scale<>?)
      AND status='posted' AND posted_at BETWEEN ? AND ?`,base.scale,fromTs,toTs)) ||
    (tab==='purchasing' && (incompatible(`SELECT 1 FROM supplier_payments WHERE branch_id=? AND
      (currency_code<>? OR currency_minor_scale<>?) AND status='posted' AND paid_at BETWEEN ? AND ?`,base.scale,fromTs,toTs) ||
      incompatible(`SELECT 1 FROM (SELECT branch_id,currency_code FROM supplier_ledger_entries
        UNION ALL SELECT branch_id,currency_code FROM supplier_payment_ledger_entries
        UNION ALL SELECT branch_id,currency_code FROM supplier_return_ledger_entries)
        WHERE branch_id=? AND currency_code<>?`)))) {
    throw new ReportError('MIXED_CURRENCY','لا يمكن جمع مبالغ بعملات مختلفة.');
  }
}

/**
 * Dashboard aggregates behind the KPI strip and the three charts. Every figure
 * is computed from the same operational/SKU tables the tabs read — posted
 * sales for trend, category and top items, recorded issue costs for profit,
 * the WAC balance table for inventory value, and live balances for the expiry
 * and low-stock counters. Nothing is invented for an empty branch: counts are
 * zero and every series is empty.
 */
export function getReportsDashboard(db, {
  actorUserId, branchId, from, to, filters: rawFilters, now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'reports.read', branchId });
  const range = dateRange(from, to, now);
  const filters = reportFilters(rawFilters);
  prepareQuote(db);
  const settings = readStoreSettings(db);
  const base = db.prepare('SELECT code,minor_unit_scale AS scale FROM currencies WHERE is_base=1 AND is_active=1').get();
  if (!base) throw new ReportError('MIXED_CURRENCY', 'لا توجد عملة أساسية نشطة.');
  checkCurrency(db, branchId, 'financial', range, base);

  const today = now.slice(0, 10);
  const salePredicates = [];
  const saleParams = [];
  if (filters.employeeId) { salePredicates.push('AND s.created_by = ?'); saleParams.push(filters.employeeId); }
  if (filters.paymentMethodId) {
    salePredicates.push(`AND EXISTS (SELECT 1 FROM payments p
      JOIN payment_allocations pa ON pa.payment_id = p.id AND pa.branch_id = p.branch_id
      JOIN invoices i ON i.id = pa.invoice_id AND i.branch_id = pa.branch_id
      WHERE i.sale_id = s.id AND p.branch_id = s.branch_id
        AND p.payment_method_id = ? AND p.status = 'posted')`);
    saleParams.push(filters.paymentMethodId);
  }
  const saleWhere = `s.branch_id = ? AND s.status = 'posted'
    AND COALESCE(s.posted_at, s.created_at) >= ? AND COALESCE(s.posted_at, s.created_at) <= ?
    ${salePredicates.join(' ')}`;

  const trendRows = db.prepare(`
    SELECT substr(COALESCE(s.posted_at, s.created_at), 1, 10) AS day, count(*) AS count,
      CAST(COALESCE(sum(s.total_minor), 0) AS TEXT) AS netMinor,
      CAST(COALESCE(sum(s.total_minor + s.discount_minor - s.tax_minor), 0) AS TEXT) AS grossMinor,
      CAST(COALESCE(sum(s.discount_minor), 0) AS TEXT) AS discountMinor
    FROM sales s WHERE ${saleWhere}
    GROUP BY day ORDER BY day`).all(branchId, range.fromTs, range.toTs, ...saleParams);
  const salesTrend = trendRows.map(row => ({
    day: row.day, count: row.count, netMinor: String(row.netMinor),
    grossMinor: String(row.grossMinor)
  }));
  const totals = trendRows.reduce((acc, row) => ({
    net: acc.net + toBig(row.netMinor), gross: acc.gross + toBig(row.grossMinor),
    discount: acc.discount + toBig(row.discountMinor), count: acc.count + row.count
  }), { net: 0n, gross: 0n, discount: 0n, count: 0 });

  // Net profit from costed posted lines only: revenue of lines with a recorded
  // WAC issue cost minus that cost. Uncosted lines never inflate the figure.
  const categoryPredicate = filters.categoryId ? 'AND p.category_id = ?' : '';
  const categoryParam = filters.categoryId ? [filters.categoryId] : [];
  const search = filters.search || null;
  const productSearchPredicate = search
    ? 'AND (instr(lower(p.name), lower(?)) > 0 OR instr(lower(p.sku), lower(?)) > 0)' : '';
  const productSearchParam = search ? [search, search] : [];
  const margin = db.prepare(`
    WITH line_costs AS (
      SELECT sl.id, sl.line_total_minor,
        CAST(COALESCE(sum(ic.cogs_value_scaled), 0) AS TEXT) AS cogsScaled,
        count(ic.id) AS costedLines
      FROM sale_lines sl
      JOIN sales s ON s.id = sl.sale_id AND s.branch_id = sl.branch_id
      JOIN products p ON p.id = sl.product_id
      LEFT JOIN sale_issue_lines sil ON sil.sale_line_id = sl.id AND sil.branch_id = sl.branch_id
      LEFT JOIN inventory_issue_costs ic ON ic.sale_issue_line_id = sil.id
      WHERE ${saleWhere} ${categoryPredicate} ${productSearchPredicate}
      GROUP BY sl.id
    ) SELECT
      CAST(COALESCE(sum(CASE WHEN costedLines > 0 THEN line_total_minor ELSE 0 END), 0) AS TEXT) AS revenueMinor,
      CAST(COALESCE(sum(CASE WHEN costedLines > 0 THEN CAST(cogsScaled AS INTEGER) ELSE 0 END), 0) AS TEXT) AS cogsScaled
    FROM line_costs`).get(branchId, range.fromTs, range.toTs, ...saleParams, ...categoryParam, ...productSearchParam);
  const divisor = 10n ** BigInt(Math.max(0, 6 - Number(base.scale ?? 2)));
  const cogsMinor = (toBig(margin.cogsScaled) + divisor / 2n) / divisor;
  const profitMinor = toBig(margin.revenueMinor) - cogsMinor;

  const inventoryRow = db.prepare(`
    SELECT CAST(COALESCE(sum(inventory_value_scaled), 0) AS TEXT) AS valueScaled
    FROM inventory_cost_balances WHERE branch_id = ?`).get(branchId);
  const inventoryValueMinor = (toBig(inventoryRow.valueScaled) + divisor / 2n) / divisor;

  const expiryUntil = shiftDays(today, settings.expiryAlertDays);
  const nearExpiry = db.prepare(`
    SELECT count(DISTINCT p.id) AS productCount, count(DISTINCT b.id) AS batchCount,
      CAST(COALESCE(sum(ib.on_hand_base), 0) AS INTEGER) AS quantity
    FROM inventory_balances ib
    JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
    JOIN batches b ON b.id = ib.batch_id AND b.branch_id = ib.branch_id AND b.product_id = ib.product_id
    JOIN products p ON p.id = ib.product_id AND p.is_active = 1
    WHERE ib.branch_id = ? AND sl.location_type = 'saleable' AND sl.is_active = 1
      AND b.status = 'active' AND b.expiry_date IS NOT NULL
      AND b.expiry_date >= ? AND b.expiry_date <= ? AND ib.on_hand_base > 0
      ${categoryPredicate}`).get(branchId, today, expiryUntil, ...categoryParam);
  const lowStock = db.prepare(`
    WITH available AS (
      SELECT p.id, CAST(COALESCE(sum(ib.on_hand_base - COALESCE((
        SELECT sum(srl.quantity_base) FROM stock_reservation_lines srl
        JOIN stock_reservations sr ON sr.id = srl.reservation_id
        WHERE srl.branch_id = ib.branch_id AND srl.location_id = ib.location_id
          AND srl.product_id = ib.product_id AND srl.batch_id = ib.batch_id
          AND sr.status = 'active' AND sr.expires_at > ?), 0)), 0) AS INTEGER) AS quantity
      FROM inventory_balances ib
      JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
      JOIN products p ON p.id = ib.product_id AND p.is_active = 1
      WHERE ib.branch_id = ? AND sl.location_type = 'saleable' AND sl.is_active = 1
        ${categoryPredicate}
      GROUP BY p.id
    ) SELECT count(*) AS productCount FROM available WHERE quantity <= ?`)
    .get(now, branchId, ...categoryParam, settings.lowStockThreshold);

  const topProducts = db.prepare(`
    SELECT sl.sku_snapshot AS sku, sl.product_name_snapshot AS name,
      CAST(sum(sl.base_quantity) AS TEXT) AS quantity, count(DISTINCT sl.sale_id) AS orderCount,
      CAST(COALESCE(sum(sl.line_total_minor), 0) AS TEXT) AS valueMinor
    FROM sale_lines sl
    JOIN sales s ON s.id = sl.sale_id AND s.branch_id = sl.branch_id
    JOIN products p ON p.id = sl.product_id
    WHERE ${saleWhere} ${categoryPredicate} ${productSearchPredicate}
    GROUP BY sl.sku_snapshot, sl.product_name_snapshot
    ORDER BY CAST(quantity AS INTEGER) DESC, CAST(valueMinor AS INTEGER) DESC LIMIT 10`)
    .all(branchId, range.fromTs, range.toTs, ...saleParams, ...categoryParam, ...productSearchParam)
    .map(row => ({ sku: row.sku, name: row.name, quantity: String(row.quantity),
      orderCount: row.orderCount, valueMinor: String(row.valueMinor) }));

  const leastMoving = db.prepare(`
    SELECT p.sku, p.name, c.name AS category,
      CAST(COALESCE((SELECT sum(ib.on_hand_base) FROM inventory_balances ib
        WHERE ib.branch_id = ? AND ib.product_id = p.id), 0) AS TEXT) AS quantity
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.is_active = 1
      AND COALESCE((SELECT sum(ib.on_hand_base) FROM inventory_balances ib
        WHERE ib.branch_id = ? AND ib.product_id = p.id), 0) > 0
      AND NOT EXISTS (SELECT 1 FROM sale_lines sl
        JOIN sales s ON s.id = sl.sale_id AND s.branch_id = sl.branch_id
        WHERE sl.product_id = p.id AND s.status = 'posted'
          AND COALESCE(s.posted_at, s.created_at) >= ? AND COALESCE(s.posted_at, s.created_at) <= ?)
      ${categoryPredicate} ${productSearchPredicate}
    ORDER BY CAST(quantity AS INTEGER) DESC, p.sku LIMIT 10`)
    .all(branchId, branchId, range.fromTs, range.toTs, ...categoryParam, ...productSearchParam)
    .map(row => ({ sku: row.sku, name: row.name, category: row.category, quantity: String(row.quantity) }));

  const salesByCategory = db.prepare(`
    SELECT c.id AS categoryId, COALESCE(c.name, 'بدون تصنيف') AS category,
      CAST(COALESCE(sum(sl.base_quantity), 0) AS TEXT) AS quantity,
      CAST(COALESCE(sum(sl.line_total_minor), 0) AS TEXT) AS totalMinor
    FROM sale_lines sl
    JOIN sales s ON s.id = sl.sale_id AND s.branch_id = sl.branch_id
    JOIN products p ON p.id = sl.product_id
    LEFT JOIN categories c ON c.id = p.category_id
    WHERE ${saleWhere} ${categoryPredicate} ${productSearchPredicate}
    GROUP BY c.id, c.name
    ORDER BY CAST(totalMinor AS INTEGER) DESC LIMIT 10`)
    .all(branchId, range.fromTs, range.toTs, ...saleParams, ...categoryParam, ...productSearchParam)
    .map(row => ({ categoryId: row.categoryId, category: row.category,
      quantity: String(row.quantity), totalMinor: String(row.totalMinor) }));

  return {
    tab: 'dashboard', branchId, range: { from: range.from, to: range.to }, base,
    kpis: {
      totalSalesMinor: String(totals.net), grossSalesMinor: String(totals.gross),
      discountMinor: String(totals.discount), salesCount: totals.count,
      netProfitMinor: String(profitMinor),
      inventoryValueMinor: String(inventoryValueMinor),
      nearExpiryCount: nearExpiry.productCount, nearExpiryBatchCount: nearExpiry.batchCount,
      nearExpiryQuantity: String(nearExpiry.quantity),
      lowStockCount: lowStock.productCount
    },
    salesTrend, topProducts, leastMoving, salesByCategory
  };
}

/**
 * Runs one report tab for a branch after the reports.read permission check.
 * Optional `filters` narrow the read queries (employee, supplier, category,
 * payment method, order status) and `includeOptions` controls whether the filter
 * option lists travel with the payload — never for a CSV download.
 */
export function runReport(db, {
  actorUserId, branchId, tab, from, to, workspace = false,
  filters: rawFilters, includeOptions = true, now = new Date().toISOString()
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'reports.read', branchId });
  if (!REPORT_TABS.includes(tab)) {
    throw new ReportError('UNKNOWN_TAB', 'التقرير المطلوب غير معروف.');
  }
  const range = dateRange(from, to, now);
  const filters = reportFilters(rawFilters);
  if (tab === 'sales' || tab === 'activity' || tab === 'financial') prepareQuote(db);
  const settings = readStoreSettings(db);
  const meta = { tab, branchId };
  // The pharmacy name belongs on the printed header; it travels with the report
  // so an accountant holding reports.read alone never needs settings.manage.
  if (includeOptions !== false) meta.pharmacyName = settings.pharmacyName ?? '';
  if (workspace) {
    meta.base=db.prepare('SELECT code,minor_unit_scale AS scale FROM currencies WHERE is_base=1 AND is_active=1').get();
    checkCurrency(db,branchId,tab,range,meta.base);
    if (includeOptions !== false) meta.options = reportOptions(db, branchId);
  }
  meta.filters = filters;
  if (tab === 'sales') return { ...meta, ...salesReport(db, branchId, range, filters) };
  if (tab === 'purchasing') return { ...meta, ...purchasingReport(db, branchId, range, filters) };
  if (tab === 'inventory') return { ...meta, ...inventoryReport(db, branchId, range, settings, now, filters) };
  if (tab === 'financial') return { ...meta, ...financialReport(db, branchId, range, filters) };
  return { ...meta, ...activityReport(db, branchId, range, filters) };
}

/**
 * Escapes one CSV cell and neutralises spreadsheet formulas. Pure numeric values
 * (including negative balances such as -1500) are left untouched so Excel still
 * sorts them as numbers; anything else starting with = + - @ or a control
 * whitespace character is prefixed with an apostrophe, exactly like the shared
 * browser helper `csvCell`.
 */
function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const numeric = /^-?\d+(?:\.\d+)?$/.test(text);
  const guarded = !numeric && /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return /[",\n\r]|^\s|\s$/.test(guarded) || guarded.startsWith("'")
    ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/** Flattens a report into CSV rows with Arabic labels for export. */
export function reportCsvRows(report) {
  if (report.tab === 'sales') {
    const rows = [{ القسم: 'الملخص', الحالة: 'كل الطلبات في النطاق',
      العدد: report.orders.count, المبلغ: report.orders.valueMinor }];
    for (const [status, count] of Object.entries(report.orders.byStatus)) {
      rows.push({ القسم: 'طلبات', الحالة: status, العدد: count, المبلغ: '' });
    }
    for (const row of report.sales) {
      rows.push({ القسم: 'مبيعات', الحالة: row.status, العدد: row.count, المبلغ: row.totalMinor });
    }
    return rows;
  }
  if (report.tab === 'purchasing') {
    const rows = [{ القسم: 'فواتير الموردين', العدد: report.invoices.count,
      المبلغ: report.invoices.totalMinor, متأخر: report.invoices.overdueMinor }];
    rows.push({ القسم: 'مدفوعات الموردين', العدد: report.payments.count,
      المبلغ: report.payments.totalMinor, متأخر: '' });
    for (const row of report.suppliers) {
      rows.push({ القسم: `مورد ${row.name}`, العدد: '', المبلغ: row.balanceMinor, متأخر: '' });
    }
    return rows;
  }
  if (report.tab === 'inventory') {
    const rows = report.lowStock.map(row => ({ النوع: 'مخزون منخفض', الصنف: row.name,
      الكمية: row.quantity, الوحدة: row.unit, التاريخ: '' }));
    for (const row of report.nearExpiry) {
      rows.push({ النوع: 'قريب الانتهاء', الصنف: row.name, الكمية: row.quantity,
        الوحدة: row.unit, التاريخ: row.expiryDate });
    }
    rows.push({ النوع: 'منتهي الصلاحية', الصنف: '', الكمية: report.expired.quantity,
      الوحدة: '', التاريخ: `دفعات: ${report.expired.batchCount}` });
    return rows;
  }
  if (report.tab === 'financial') {
    const rows = [
      { القسم: 'الإيرادات', البيان: 'إجمالي المبيعات قبل الخصم', العدد: report.revenue.salesCount,
        المبلغ: report.revenue.grossMinor },
      { القسم: 'الإيرادات', البيان: 'الخصومات', العدد: '', المبلغ: report.revenue.discountMinor },
      { القسم: 'الإيرادات', البيان: 'صافي المبيعات المرحلة', العدد: '', المبلغ: report.revenue.netMinor },
      { القسم: 'التحصيل', البيان: 'إجمالي المحصل', العدد: report.collections.count,
        المبلغ: report.collections.totalMinor }
    ];
    for (const row of report.collections.byMethod) {
      rows.push({ القسم: 'التحصيل', البيان: row.name, العدد: row.count, المبلغ: row.totalMinor });
    }
    rows.push(
      { القسم: 'الصندوق', البيان: 'الرصيد الافتتاحي', العدد: '', المبلغ: report.cash.openingMinor },
      { القسم: 'الصندوق', البيان: 'المقبوضات النقدية', العدد: '', المبلغ: report.cash.receiptMinor },
      { القسم: 'الصندوق', البيان: 'فروقات الإقفال', العدد: '', المبلغ: report.cash.shiftVarianceMinor },
      { القسم: 'الموردون', البيان: 'فواتير الموردين', العدد: report.payables.invoiceCount,
        المبلغ: report.payables.invoiceMinor },
      { القسم: 'الموردون', البيان: 'مدفوعات الموردين', العدد: report.payables.paymentCount,
        المبلغ: report.payables.paidMinor }
    );
    return rows;
  }
  const rows = (report.movements || []).map(row => ({ القسم: 'حركة مخزون', الصنف: row.name,
    الكمية: row.quantity, الطلبات: row.direction, القيمة: row.valueMinor }));
  rows.push(...report.topProducts.map(row => ({ القسم: 'أصناف مطلوبة', الصنف: row.name,
    الكمية: row.quantity, الطلبات: row.orderCount, القيمة: row.valueMinor })));
  for (const row of report.fulfillmentStatus) {
    rows.push({ القسم: 'التوصيل', الصنف: `${row.status}/${row.deliveryMethod}`,
      الكمية: '', الطلبات: row.count, القيمة: '' });
  }
  for (const row of report.couriers) {
    rows.push({ القسم: 'مندوبو التوصيل', الصنف: row.courierName,
      الكمية: row.delivered, الطلبات: row.assigned, القيمة: '' });
  }
  return rows;
}

/**
 * Renders rows as CSV with a UTF-8 BOM so Arabic headers open correctly in
 * Excel and LibreOffice without extra configuration. The first line is always
 * the header row: no title or comment line precedes it.
 */
export function toCsv(rows) {
  const BOM = '\uFEFF';
  if (!Array.isArray(rows) || rows.length === 0) return BOM;
  const headers = Object.keys(rows[0]);
  const escape = value => csvCell(value);
  const lines = [headers.map(escape).join(',')];
  for (const row of rows) lines.push(headers.map(key => escape(row[key])).join(','));
  return BOM + lines.join('\r\n') + '\r\n';
}
