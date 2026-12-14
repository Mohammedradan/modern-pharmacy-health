import { hasPermission } from '../services/authorization.js';

// This is not a customer directory: expose only active branch accounts and
// their usable credit, never contact details, ledger entries or overrides.
export function canUseCredit(db, branchId, userId) {
  return ['customer.account.read', 'finance.invoice.read', 'finance.invoice.issue'].every(
    (permissionCode) => hasPermission(db, { branchId, userId, permissionCode }),
  );
}
export function creditCustomers(db, branchId, { customerId = null, currency = 'YER', search = '' }) {
  return db
    .prepare(
      `SELECT c.id,c.display_name AS name,substr(c.phone_normalized,-4) AS lastFour,
    CAST(MAX(0,a.credit_limit_minor-a.balance_minor) AS TEXT) AS available,
    m.minor_unit_scale AS scale,a.currency_code AS currency
    FROM customer_accounts a JOIN customers c ON c.id=a.customer_id AND c.is_active=1
    JOIN customer_branch_access ba ON ba.customer_id=c.id AND ba.branch_id=a.branch_id
    JOIN currencies m ON m.code=a.currency_code AND m.is_active=1
    WHERE a.branch_id=? AND a.currency_code=? AND a.is_active=1
    AND ((? IS NOT NULL AND c.id=?) OR (? IS NULL AND instr(lower(c.display_name),lower(?))>0))
    ORDER BY c.display_name,c.id LIMIT 20`,
    )
    .all(branchId, currency, customerId, customerId, customerId, search);
}
