import { assertPermission } from './authorization.js';
import { readStoreSettings } from './settings.js';

export class ReportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReportError';
    this.code = code;
  }
}

export const REPORT_TABS = Object.freeze(['sales', 'purchasing', 'inventory', 'activity']);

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

function shiftDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86400000).toISOString().slice(0, 10);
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

function salesReport(db, branchId, range) {
  const perOrder = db.prepare(`
    SELECT o.id, o.status,
      (SELECT CAST(COALESCE(sum(report_quote(ol.quoted_unit_price_minor, ol.entered_quantity_numerator, ol.entered_quantity_denominator)), 0) AS TEXT)
       FROM order_lines ol WHERE ol.order_id = o.id AND ol.quoted_unit_price_minor IS NOT NULL) AS valueMinor
    FROM orders o WHERE o.branch_id = ? AND o.submitted_at >= ? AND o.submitted_at <= ?`)
    .all(branchId, range.fromTs, range.toTs);
  const byStatus = {};
  let ordersCount = 0, ordersValueMinor = 0n;
  for (const row of perOrder) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    ordersCount += 1;
    ordersValueMinor += BigInt(row.valueMinor);
  }
  const sales = db.prepare(`
    SELECT status, count(*) AS count,
      CAST(COALESCE(sum(total_minor), 0) AS TEXT) AS totalMinor,
      CAST(COALESCE(sum(discount_minor), 0) AS TEXT) AS discountMinor,
      CAST(COALESCE(sum(tax_minor), 0) AS TEXT) AS taxMinor
    FROM sales WHERE branch_id = ?
      AND COALESCE(posted_at, created_at) >= ? AND COALESCE(posted_at, created_at) <= ?
    GROUP BY status`).all(branchId, range.fromTs, range.toTs);
  const posted = sales.find(row => row.status === 'posted');
  return {
    range,
    orders: { count: ordersCount, byStatus, valueMinor: String(ordersValueMinor) },
    sales: sales.map(row => ({ status: row.status, count: row.count,
      totalMinor: String(row.totalMinor), discountMinor: String(row.discountMinor),
      taxMinor: String(row.taxMinor) })),
    postedTotalMinor: String(posted?.totalMinor ?? 0),
    postedCount: posted?.count ?? 0
  };
}

function purchasingReport(db, branchId, range) {
  const invoices = db.prepare(`
    SELECT count(*) AS count,
      CAST(COALESCE(sum(total_base_minor), 0) AS TEXT) AS totalMinor,
      CAST(COALESCE(sum(CASE WHEN due_date IS NOT NULL AND due_date < ? AND status='posted'
        THEN total_base_minor ELSE 0 END), 0) AS TEXT) AS overdueMinor,
      CAST(COALESCE(sum(CASE WHEN due_date IS NOT NULL AND due_date < ? AND status='posted'
        THEN 1 ELSE 0 END), 0) AS INTEGER) AS overdueCount
    FROM supplier_invoices WHERE branch_id = ?
      AND invoice_date >= ? AND invoice_date <= ?`)
    .get(range.to, range.to, branchId, range.from, range.to);
  const payments = db.prepare(`
    SELECT count(*) AS count, CAST(COALESCE(sum(amount_minor), 0) AS TEXT) AS totalMinor
    FROM supplier_payments WHERE branch_id = ? AND status = 'posted'
      AND paid_at >= ? AND paid_at <= ?`).get(branchId, range.fromTs, range.toTs);
  const suppliers = db.prepare(`
    SELECT s.id, s.supplier_code AS code, s.name,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_ledger_entries l
        WHERE l.supplier_id = s.id AND l.branch_id = s.branch_id), 0) AS TEXT) AS invoiceMinor,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_payment_ledger_entries l
        WHERE l.supplier_id = s.id AND l.branch_id = s.branch_id), 0) AS TEXT) AS paidMinor,
      CAST(COALESCE((SELECT sum(amount_minor) FROM supplier_return_ledger_entries l
        WHERE l.supplier_id = s.id AND l.branch_id = s.branch_id), 0) AS TEXT) AS returnMinor
    FROM suppliers s WHERE s.branch_id = ? ORDER BY s.supplier_code`).all(branchId)
    .map(row => ({ id: row.id, code: row.code, name: row.name,
      invoiceMinor: String(row.invoiceMinor), paidMinor: String(row.paidMinor),
      returnMinor: String(row.returnMinor),
      balanceMinor: String(BigInt(row.invoiceMinor) - BigInt(row.paidMinor) - BigInt(row.returnMinor)) }));
  return {
    range,
    invoices: { count: invoices.count, totalMinor: String(invoices.totalMinor),
      overdueMinor: String(invoices.overdueMinor), overdueCount: invoices.overdueCount },
    payments: { count: payments.count, totalMinor: String(payments.totalMinor) },
    suppliers
  };
}

function inventoryReport(db, branchId, range, settings, now) {
  const today = now.slice(0, 10);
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
      GROUP BY p.id
    ) SELECT sku, name, unit, quantity FROM available
      WHERE quantity <= ? ORDER BY quantity, sku LIMIT 200`)
    .all(now, branchId, settings.lowStockThreshold);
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
    GROUP BY b.id HAVING sum(ib.on_hand_base) > 0
    ORDER BY b.expiry_date, p.sku LIMIT 200`).all(branchId, today, until);
  const expired = db.prepare(`
    SELECT CAST(COALESCE(sum(ib.on_hand_base), 0) AS INTEGER) AS quantity, count(*) AS batchCount
    FROM inventory_balances ib
    JOIN stock_locations sl ON sl.id = ib.location_id AND sl.branch_id = ib.branch_id
    JOIN batches b ON b.id = ib.batch_id AND b.branch_id = ib.branch_id
    WHERE ib.branch_id = ? AND sl.location_type = 'saleable' AND sl.is_active = 1
      AND b.expiry_date IS NOT NULL AND b.expiry_date < ? AND ib.on_hand_base > 0`)
    .get(branchId, today);
  return {
    range,
    thresholds: { lowStockThreshold: settings.lowStockThreshold, expiryAlertDays: settings.expiryAlertDays },
    lowStock, nearExpiry,
    expired: { batchCount: expired.batchCount, quantity: String(expired.quantity) }
  };
}

function activityReport(db, branchId, range) {
  const topProducts = db.prepare(`
    SELECT ol.sku_snapshot AS sku, ol.product_name_snapshot AS name,
      count(DISTINCT ol.order_id) AS orderCount,
      CAST(sum(ol.base_quantity) AS INTEGER) AS quantity,
      CAST(COALESCE(sum(report_quote(ol.quoted_unit_price_minor, ol.entered_quantity_numerator, ol.entered_quantity_denominator)), 0) AS TEXT) AS valueMinor
    FROM order_lines ol JOIN orders o ON o.id = ol.order_id AND o.branch_id = ol.branch_id
    WHERE ol.branch_id = ? AND o.submitted_at >= ? AND o.submitted_at <= ?
    GROUP BY ol.sku_snapshot, ol.product_name_snapshot
    ORDER BY quantity DESC, CAST(valueMinor AS INTEGER) DESC LIMIT 20`).all(branchId, range.fromTs, range.toTs)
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
  return { range, topProducts, fulfillmentStatus, couriers, dailyOrders };
}

// The summary has one money column, not an exchange rate. Never label mixed
// transaction currencies as base currency in the new report or its export.
function checkCurrency(db,branchId,tab,range,base) {
  const incompatible=(sql,...params)=>db.prepare(sql).get(branchId,base.code,...params);
  const {fromTs,toTs}=range;
  if ((['sales','activity'].includes(tab) && incompatible(`SELECT 1 FROM order_lines l
    JOIN orders o ON o.id=l.order_id AND o.branch_id=l.branch_id WHERE o.branch_id=? AND l.currency_code<>?
    AND l.quoted_unit_price_minor IS NOT NULL AND o.submitted_at BETWEEN ? AND ?`,fromTs,toTs)) ||
    (tab==='sales' && incompatible(`SELECT 1 FROM sales WHERE branch_id=? AND (currency_code<>? OR currency_minor_scale<>?)
      AND COALESCE(posted_at,created_at) BETWEEN ? AND ?`,base.scale,fromTs,toTs)) ||
    (tab==='purchasing' && (incompatible(`SELECT 1 FROM supplier_payments WHERE branch_id=? AND
      (currency_code<>? OR currency_minor_scale<>?) AND status='posted' AND paid_at BETWEEN ? AND ?`,base.scale,fromTs,toTs) ||
      incompatible(`SELECT 1 FROM (SELECT branch_id,currency_code FROM supplier_ledger_entries
        UNION ALL SELECT branch_id,currency_code FROM supplier_payment_ledger_entries
        UNION ALL SELECT branch_id,currency_code FROM supplier_return_ledger_entries)
        WHERE branch_id=? AND currency_code<>?`)))) {
    throw new ReportError('MIXED_CURRENCY','لا يمكن جمع مبالغ بعملات مختلفة.');
  }
}

/** Runs one report tab for a branch after the reports.read permission check. */
export function runReport(db, { actorUserId, branchId, tab, from, to, workspace=false, now = new Date().toISOString() }) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'reports.read', branchId });
  if (!REPORT_TABS.includes(tab)) {
    throw new ReportError('UNKNOWN_TAB', 'التقرير المطلوب غير معروف.');
  }
  const range = dateRange(from, to, now);
  if (tab === 'sales' || tab === 'activity') prepareQuote(db);
  const settings = readStoreSettings(db);
  const meta={tab,branchId};
  if(workspace) {
    meta.base=db.prepare('SELECT code,minor_unit_scale AS scale FROM currencies WHERE is_base=1 AND is_active=1').get();
    checkCurrency(db,branchId,tab,range,meta.base);
  }
  if (tab === 'sales') return { ...meta, ...salesReport(db, branchId, range) };
  if (tab === 'purchasing') return { ...meta, ...purchasingReport(db, branchId, range) };
  if (tab === 'inventory') return { ...meta, ...inventoryReport(db, branchId, range, settings, now) };
  return { ...meta, ...activityReport(db, branchId, range) };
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
  const rows = report.topProducts.map(row => ({ القسم: 'أصناف مطلوبة', الصنف: row.name,
    الكمية: row.quantity, الطلبات: row.orderCount, القيمة: row.valueMinor }));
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
 * Excel and LibreOffice without extra configuration.
 */
export function toCsv(rows) {
  const BOM = '\uFEFF';
  if (!Array.isArray(rows) || rows.length === 0) return BOM;
  const headers = Object.keys(rows[0]);
  const escape = value => {
    if (value === null || value === undefined) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [headers.map(escape).join(',')];
  for (const row of rows) lines.push(headers.map(key => escape(row[key])).join(','));
  return BOM + lines.join('\r\n') + '\r\n';
}
