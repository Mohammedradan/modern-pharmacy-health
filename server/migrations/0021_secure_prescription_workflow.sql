-- M9.27: private prescription attachments and auditable pharmacist review.
CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  order_id TEXT REFERENCES orders(id),
  storage_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png')),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 5242880),
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK(status IN ('pending_review','in_review','approved','rejected')),
  submitted_by TEXT NOT NULL REFERENCES users(id),
  submitted_at TEXT NOT NULL,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  CHECK(
    (status IN ('approved','rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL) OR
    (status IN ('pending_review','in_review') AND reviewed_by IS NULL AND reviewed_at IS NULL)
  )
) STRICT;
CREATE INDEX prescriptions_branch_status ON prescriptions(branch_id,status,submitted_at DESC);
CREATE INDEX prescriptions_customer ON prescriptions(customer_id,submitted_at DESC);
CREATE INDEX prescriptions_order ON prescriptions(order_id);

CREATE TRIGGER prescriptions_identity_immutable
BEFORE UPDATE OF branch_id,customer_id,order_id,storage_key,mime_type,size_bytes,submitted_by,submitted_at
ON prescriptions BEGIN
  SELECT RAISE(ABORT,'prescription identity and attachment metadata are immutable');
END;
CREATE TRIGGER prescriptions_no_delete BEFORE DELETE ON prescriptions BEGIN
  SELECT RAISE(ABORT,'prescription records cannot be deleted');
END;

CREATE TABLE prescription_events (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL REFERENCES prescriptions(id),
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  event_type TEXT NOT NULL CHECK(event_type IN ('submitted','review_started','approved','rejected')),
  note TEXT,
  occurred_at TEXT NOT NULL
) STRICT;
CREATE INDEX prescription_events_history ON prescription_events(prescription_id,occurred_at,id);
CREATE TRIGGER prescription_events_no_update BEFORE UPDATE ON prescription_events BEGIN
  SELECT RAISE(ABORT,'prescription events are append-only');
END;
CREATE TRIGGER prescription_events_no_delete BEFORE DELETE ON prescription_events BEGIN
  SELECT RAISE(ABORT,'prescription events cannot be deleted');
END;

CREATE TABLE prescription_command_keys (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(actor_user_id,operation,idempotency_key)
) STRICT;
