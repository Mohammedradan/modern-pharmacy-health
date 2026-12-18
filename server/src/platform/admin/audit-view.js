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
export function listAuditLogs(db, {
  actorUserId, branchId, action = '', actor = '', entityType = '',
  from = '', to = '', limit = 50, after = null
}) {
  assertPermission(db, { userId: actorUserId, permissionCode: 'audit.read', branchId });
  const pageLimit = limit === undefined ? 50 : Number(limit);
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 100) {
    throw new AuditViewError('INVALID_FILTER', 'limit must be between 1 and 100.');
  }
  const filters = optionalFilter(action, 'action', 120);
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
      AND (? = '' OR a.action = ?)
      AND (? = '' OR instr(lower(coalesce(u.display_name, '')), ?) > 0
        OR instr(lower(coalesce(u.id, '')), ?) > 0)
      AND (? = '' OR a.entity_type = ?)
      AND (? IS NULL OR a.occurred_at >= ?)
      AND (? IS NULL OR a.occurred_at <= ?)
      AND (? IS NULL OR (a.occurred_at < ?) OR (a.occurred_at = ? AND a.id < ?))
    ORDER BY a.occurred_at DESC, a.id DESC
    LIMIT ?
  `).all(
    branchId, filters, filters,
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
