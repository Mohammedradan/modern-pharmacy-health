import { randomUUID } from 'node:crypto';

export function appendAuditEvent(db, {
  actorUserId = null,
  branchId = null,
  action,
  entityType,
  entityId,
  before = null,
  after = null,
  reason = null,
  requestId,
  occurredAt = new Date().toISOString()
}) {
  for (const [name, value] of Object.entries({ action, entityType, entityId, requestId })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} is required`);
  }
  const id = randomUUID();
  db.prepare(`
    INSERT INTO audit_logs
      (id, actor_user_id, branch_id, action, entity_type, entity_id,
       before_json, after_json, reason, request_id, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, actorUserId, branchId, action.trim(), entityType.trim(), entityId,
    before === null ? null : JSON.stringify(before),
    after === null ? null : JSON.stringify(after),
    reason?.trim() || null,
    requestId,
    occurredAt
  );
  return id;
}
