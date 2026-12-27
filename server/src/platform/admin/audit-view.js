import { assertPermission } from '../services/authorization.js';

export class AuditViewError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuditViewError';
    this.code = code;
  }
}

function optionalFilter(value, name, max) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > max) {
    throw new AuditViewError('INVALID_FILTER', `${name} filter is invalid.`);
  }
  return value.trim();
}

function dateFilter(value, name, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new AuditViewError('INVALID_FILTER', `${name} must be a YYYY-MM-DD date.`);
  }
  return value;
}

/**
 * Branch audit trail for the compliance console. Branch-scoped records are
 * joined with global platform events (logins, account lifecycle, settings)
 * because those carry no branch id. Cursor pagination is keyset based on
 * (occurred_at, id) so the append-only log never duplicates or skips rows.
 */
const ACTION_CODE = /^[a-z0-9][a-z0-9._-]{0,119}$/;
const MAX_ACTIONS = 25;

/**
 * `action` stays an exact single code for the existing console; `actions` is a
 * comma-separated list so the compliance tab can group sensitive operations
 * (voided invoices, price changes, posted receipts, permission edits) in one
 * authorized read. Every code is validated as a plain identifier; the SQL uses
 * one bound placeholder per code, never interpolated text.
 */
function actionFilter(action, actions) {
  const single = optionalFilter(action, 'action', 120);
  const list = optionalFilter(actions, 'actions', 2400);
  if (single && list) throw new AuditViewError('INVALID_FILTER', 'Use either action or actions, not both.');
  const raw = list || single;
  if (!raw) return [];
  const codes = [...new Set(raw.split(',').map(value => value.trim()).filter(Boolean))];
  if (!codes.length || codes.length > MAX_ACTIONS || codes.some(code => !ACTION_CODE.test(code))) {
    throw new AuditViewError('INVALID_FILTER', 'action filter is invalid.');
  }
  return codes;
}

export function listAuditLogs(db, {
  actorUserId, branchId, action = '', actions = '', actor = '', entityType = '',
  from = '', to = '', limit = 50, after = null
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'audit.read', branchId });
  const pageLimit = limit === undefined ? 50 : Number(limit);
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 100) {
    throw new AuditViewError('INVALID_FILTER', 'limit must be between 1 and 100.');
  }
  const actionCodes = actionFilter(action, actions);
  const actionSql = actionCodes.length ? `a.action IN (${actionCodes.map(() => '?').join(',')})` : '1';
  const actorFilter = optionalFilter(actor, 'actor', 120).toLowerCase();
  const entityFilter = optionalFilter(entityType, 'entityType', 64);
  const fromDate = dateFilter(from, 'from', null);
  const toDate = dateFilter(to, 'to', null);
  if (fromDate && toDate && fromDate > toDate) {
    throw new AuditViewError('INVALID_FILTER', 'from must be on or before to.');
  }
  let cursor = null;
  if (after !== null && after !== undefined && after !== '') {
    if (typeof after !== 'string' || !after.includes('|')) {
      throw new AuditViewError('INVALID_FILTER', 'after cursor is invalid.');
    }
    const [occurredAt, id] = [after.slice(0, after.lastIndexOf('|')), after.slice(after.lastIndexOf('|') + 1)];
    if (!/^\d{4}-\d{2}-\d{2}T/.test(occurredAt) || !id) {
      throw new AuditViewError('INVALID_FILTER', 'after cursor is invalid.');
    }
    cursor = { occurredAt, id };
  }
  const rows = db.prepare(`
    SELECT a.id, a.action, a.entity_type AS entityType, a.entity_id AS entityId,
      a.before_json AS beforeJson, a.after_json AS afterJson, a.reason,
      a.occurred_at AS occurredAt, a.branch_id AS branchId,
      u.display_name AS actorName, u.id AS actorUserId, b.name AS branchName
    FROM audit_logs a
    LEFT JOIN users u ON u.id = a.actor_user_id
    LEFT JOIN branches b ON b.id = a.branch_id
    WHERE (a.branch_id = ? OR a.branch_id IS NULL)
      AND (${actionSql})
      AND (? = '' OR instr(lower(coalesce(u.display_name, '')), ?) > 0
        OR instr(lower(coalesce(u.id, '')), ?) > 0)
      AND (? = '' OR a.entity_type = ?)
      AND (? IS NULL OR a.occurred_at >= ?)
      AND (? IS NULL OR a.occurred_at <= ?)
      AND (? IS NULL OR (a.occurred_at < ?) OR (a.occurred_at = ? AND a.id < ?))
    ORDER BY a.occurred_at DESC, a.id DESC
    LIMIT ?
  `).all(
    branchId, ...actionCodes,
    actorFilter, actorFilter, actorFilter,
    entityFilter, entityFilter,
    fromDate ? `${fromDate}T00:00:00.000Z` : null, fromDate ? `${fromDate}T00:00:00.000Z` : null,
    toDate ? `${toDate}T23:59:59.999Z` : null, toDate ? `${toDate}T23:59:59.999Z` : null,
    cursor ? cursor.occurredAt : null, cursor ? cursor.occurredAt : null,
    cursor ? cursor.occurredAt : null, cursor ? cursor.id : null,
    pageLimit + 1
  );
  const hasMore = rows.length > pageLimit;
  const page = hasMore ? rows.slice(0, pageLimit) : rows;
  const events = page.map(row => ({
    id: row.id,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    actorName: row.actorName ?? 'النظام',
    actorUserId: row.actorUserId,
    branchId: row.branchId,
    branchName: row.branchName,
    reason: row.reason,
    before: row.beforeJson ? safeJson(row.beforeJson) : null,
    after: row.afterJson ? safeJson(row.afterJson) : null,
    occurredAt: row.occurredAt
  }));
  const last = events.at(-1);
  const baseCurrency = db.prepare(
    'SELECT code, minor_unit_scale AS scale FROM currencies WHERE is_base = 1 AND is_active = 1'
  ).get() ?? null;
  return {
    events,
    nextCursor: hasMore && last ? `${last.occurredAt}|${last.id}` : null,
    ...(baseCurrency ? { baseCurrency: { code: baseCurrency.code, scale: Number(baseCurrency.scale) } } : {})
  };
}

function safeJson(value) {
  try { return JSON.parse(value); } catch { return null; }
}
