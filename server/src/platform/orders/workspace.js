import { hasPermission } from '../services/authorization.js';
import { partnerReturnBadgeLabel } from '../partner/badges.js';
import { canDecideOrder } from './service.js';
import { getQueueResponsibilityMap } from './responsibility.js';
import { readActiveOrderPlan } from './plan.js';

// The courier source is restricted before either counts or searches. No order
// lines, internal notes or unrelated branch totals are sent to a courier.
export function orderQueue(db, { branchId, userId, courier, query }) {
  const search = String(query.search ?? '')
    .trim()
    .toLowerCase();
  const status = String(query.status ?? '');
  const method = String(query.method ?? '');
  const page = Number(query.page ?? 1);
  if (
    search.length > 128 ||
    status.length > 40 ||
    !['', 'delivery', 'pickup'].includes(method) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100000000
  )
    throw new TypeError('Invalid queue filters.');
  const source = courier
    ? `SELECT ca.fulfillment_id AS id, f.status, ca.assigned_at AS sortAt,
      o.order_number AS orderNumber, o.contact_name AS contactName, o.contact_phone AS contactPhone,
      o.delivery_method AS deliveryMethod, o.delivery_address AS address, o.delivery_notes AS notes
    FROM courier_assignments ca
    JOIN fulfillments f ON f.id=ca.fulfillment_id AND f.branch_id=ca.branch_id
    JOIN orders o ON o.id=f.order_id AND o.branch_id=f.branch_id
    WHERE ca.branch_id=? AND ca.courier_user_id=? AND ca.revoked_at IS NULL
      AND f.delivery_method='delivery' AND f.status IN ('ready','dispatched')`
    : `SELECT id, status, approval_required AS approvalRequiredRaw, submitted_at AS sortAt,
      CASE WHEN status IN ('submitted','under_review') THEN submitted_at ELSE NULL END AS waitingSince,
      order_number AS orderNumber,
      contact_name AS contactName, contact_phone AS contactPhone, delivery_method AS deliveryMethod,
      partner_return_badge AS returnBadgeCode,
      partner_profile_id,
      partner_routed_profile_id AS routedProfileId,
      CASE WHEN partner_profile_id IS NULL
        AND EXISTS(SELECT 1 FROM order_lines ol WHERE ol.order_id=orders.id AND ol.branch_id=orders.branch_id AND ol.requires_prescription=1)
        AND NOT EXISTS(SELECT 1 FROM prescriptions p WHERE p.order_id=orders.id AND p.branch_id=orders.branch_id AND p.status='approved')
       THEN 1 ELSE 0 END AS rxPending
    FROM orders WHERE branch_id=?`;
  const scope = courier ? [branchId, userId] : [branchId];
  const filter = `FROM (${source}) WHERE (?='' OR status=?) AND (?='' OR deliveryMethod=?)
    AND (?='' OR instr(lower(orderNumber||' '||contactName||' '||contactPhone),?)>0)`;
  const params = [...scope, status, status, method, method, search, search];
  db.exec('SAVEPOINT order_queue');
  try {
    const counts = db.prepare(`SELECT status,count(*) n FROM (${source}) GROUP BY status`).all(...scope);
    const { total } = db.prepare(`SELECT count(*) total ${filter}`).get(...params);
    const priority = courier ? "(status='dispatched') DESC," : '';
    const pageSize = 12;
    const rawRows = db
      .prepare(`SELECT * ${filter} ORDER BY ${priority}sortAt DESC,id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize);
    const respMap = courier ? null : getQueueResponsibilityMap(db, { branchId, rows: rawRows });
    const rows = rawRows
      .map((row) => ({
        ...row,
        rxPending: row.rxPending === undefined ? undefined : row.rxPending === 1,
        ...(courier ? {} : {
          approvalRequired: row.approvalRequiredRaw === 1,
          canDecide: canDecideOrder(db, {
            userId, branchId,
            order: { id: row.id, approval_required: row.approvalRequiredRaw, partner_profile_id: row.partner_profile_id }
          }),
          partnerReturnBadge: partnerReturnBadgeLabel(row.returnBadgeCode),
          partnerWholesale: row.partner_profile_id !== null,
          routedToPartner: row.routedProfileId !== null,
          responsibility: respMap?.get(row.id) ?? null,
        }),
      })).map(({ returnBadgeCode, approvalRequiredRaw, partner_profile_id, routedProfileId, ...row }) => row);
    const can = (permissionCode) => !courier && hasPermission(db, { userId, branchId, permissionCode });
    return {
      branchId,
      pageSize,
      rows,
      total,
      counts: Object.fromEntries(counts.map((r) => [r.status, r.n])),
      review: can('orders.review'),
      approve: can('orders.approve'),
      dispatch: can('fulfillment.dispatch'),
      partnerRoutingEnabled: readActiveOrderPlan(db).plan.partnerRoutingEnabled === true,
    };
  } finally {
    db.exec('RELEASE order_queue');
  }
}
