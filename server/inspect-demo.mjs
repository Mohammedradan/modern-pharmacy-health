// Offline, read-only diagnostics for the existing demo fixture. Never repairs data.
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { reconcileAccounting } from './src/platform/accounting/service.js';

function inventoryCheck(db, branchId) {
  const expected = new Map();
  const key = (location, product, batch) => JSON.stringify([location, product, batch]);
  const entry = k => {
    if (!expected.has(k)) expected.set(k, { onHand: 0n, reserved: 0n });
    return expected.get(k);
  };
  const readBig = sql => { const stmt = db.prepare(sql); stmt.setReadBigInts(true); return stmt; };
  for (const row of readBig(`SELECT l.from_location_id, l.to_location_id, l.product_id, l.batch_id, l.quantity_base
    FROM stock_movement_lines l JOIN stock_movements m ON m.id=l.movement_id AND m.branch_id=l.branch_id
    WHERE m.branch_id=? AND m.status='posted'`).all(branchId)) {
    if (row.from_location_id) entry(key(row.from_location_id, row.product_id, row.batch_id)).onHand -= row.quantity_base;
    if (row.to_location_id) entry(key(row.to_location_id, row.product_id, row.batch_id)).onHand += row.quantity_base;
  }
  // Expired reservations remain in the projection until the expiration command runs.
  for (const row of readBig(`SELECT l.location_id,l.product_id,l.batch_id,l.quantity_base
    FROM stock_reservation_lines l JOIN stock_reservations r ON r.id=l.reservation_id AND r.branch_id=l.branch_id
    WHERE r.branch_id=? AND r.status='active'`).all(branchId)) {
    entry(key(row.location_id, row.product_id, row.batch_id)).reserved += row.quantity_base;
  }
  let mismatches = 0;
  for (const row of readBig('SELECT location_id,product_id,batch_id,on_hand_base,reserved_base FROM inventory_balances WHERE branch_id=?').all(branchId)) {
    const k = key(row.location_id, row.product_id, row.batch_id);
    const value = expected.get(k) ?? { onHand: 0n, reserved: 0n };
    if (value.onHand !== row.on_hand_base || value.reserved !== row.reserved_base) mismatches++;
    expected.delete(k);
  }
  for (const value of expected.values()) if (value.onHand !== 0n || value.reserved !== 0n) mismatches++;
  return { reconciles: mismatches === 0, mismatches };
}

export function inspectDemo(db) {
  const markers = db.prepare(`SELECT b.id FROM audit_logs a JOIN branches b ON b.id=a.branch_id AND b.id=a.entity_id
    WHERE a.action='demo.seed.completed' AND a.entity_type='branch'`).all();
  if (markers.length !== 1) throw new Error('لم يُعثر على علامة عرض وحيدة صالحة؛ الفحص متاح لبذرة العرض الحالية فقط.');
  const branchId = markers[0].id;
  const count = (sql) => db.prepare(sql).get(branchId).n;
  const counts = {
    branches: count('SELECT count(*) AS n FROM branches WHERE id=?'),
    users: count('SELECT count(*) AS n FROM branch_users WHERE branch_id=? AND is_active=1'),
    productsWithStock: count('SELECT count(DISTINCT product_id) AS n FROM inventory_balances WHERE branch_id=? AND on_hand_base>0'),
    customers: count('SELECT count(*) AS n FROM customer_branch_access WHERE branch_id=?'),
    suppliers: count('SELECT count(*) AS n FROM suppliers WHERE branch_id=?'),
    orders: count('SELECT count(*) AS n FROM orders WHERE branch_id=?'),
    invoices: count('SELECT count(*) AS n FROM invoices WHERE branch_id=?'),
    prescriptions: count('SELECT count(*) AS n FROM prescriptions WHERE branch_id=?'),
    tickets: count('SELECT count(*) AS n FROM support_tickets WHERE branch_id=?')
  };
  const checkCount = sql => { const n = count(sql); return { ok: n === 0, violations: n }; };
  const checks = {
    databaseIntegrity: { ok: db.prepare('PRAGMA integrity_check').all().every(row => row.integrity_check === 'ok') },
    foreignKeys: { ok: db.prepare('PRAGMA foreign_key_check').all().length === 0 },
    inventory: inventoryCheck(db, branchId),
    accounting: reconcileAccounting(db, { branchId }),
    invoiceLines: checkCount(`SELECT count(*) AS n FROM invoices i WHERE i.branch_id=? AND i.status='issued' AND
      (NOT EXISTS(SELECT 1 FROM invoice_lines l WHERE l.invoice_id=i.id AND l.branch_id=i.branch_id)
      OR i.total_minor<>(SELECT COALESCE(SUM(l.line_total_minor),0) FROM invoice_lines l WHERE l.invoice_id=i.id AND l.branch_id=i.branch_id))`),
    invoicePayments: checkCount(`SELECT count(*) AS n FROM invoices i WHERE i.branch_id=? AND i.status='issued' AND
      i.paid_minor<>(SELECT COALESCE(SUM(p.amount_minor),0) FROM payment_allocations p WHERE p.invoice_id=i.id AND p.branch_id=i.branch_id)`),
    paymentAllocations: checkCount(`SELECT count(*) AS n FROM payments p WHERE p.branch_id=? AND p.status='posted' AND
      p.amount_minor<>(SELECT COALESCE(SUM(a.tender_equivalent_minor),0) FROM payment_allocations a WHERE a.payment_id=p.id AND a.branch_id=p.branch_id)`),
    orderCustomers: checkCount(`SELECT count(*) AS n FROM orders o WHERE o.branch_id=? AND (o.customer_id IS NULL OR NOT EXISTS
      (SELECT 1 FROM customer_branch_access c WHERE c.customer_id=o.customer_id AND c.branch_id=o.branch_id))`)
  };
  const ok = checks.databaseIntegrity.ok && checks.foreignKeys.ok && checks.inventory.reconciles && checks.accounting.reconciles &&
    checks.invoiceLines.ok && checks.invoicePayments.ok && checks.paymentAllocations.ok && checks.orderCustomers.ok;
  return { ok, scope: 'demo-marker-branch', branchId, counts, checks };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (!process.env.PHARMACY_V1_DB?.trim()) throw new Error('حدّد PHARMACY_V1_DB لقاعدة العرض صراحةً.');
    const db = new DatabaseSync(resolve(process.env.PHARMACY_V1_DB), { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON; BEGIN');
      const result = inspectDemo(db);
      db.exec('COMMIT');
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    } finally { db.close(); }
  } catch (error) {
    console.error('تعذر فحص العرض:', error.message);
    process.exitCode = 1;
  }
}
