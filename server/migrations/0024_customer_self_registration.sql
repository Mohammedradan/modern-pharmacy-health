-- M9.34: isolated self-registration policy and approval queue.
-- Pending identities remain inactive; they receive only the customer role and no session.
CREATE TABLE storefront_registration_settings (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  registration_mode TEXT NOT NULL DEFAULT 'manual_approval'
    CHECK (registration_mode IN ('auto_approve','manual_approval','disabled')),
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
) STRICT;

INSERT INTO storefront_registration_settings(singleton_id,registration_mode,updated_at)
VALUES(1,'manual_approval','1970-01-01T00:00:00.000Z');

CREATE TABLE customer_registration_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  normalized_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled')),
  decision_source TEXT NOT NULL DEFAULT 'pending'
    CHECK (decision_source IN ('pending','self_service','administrator')),
  requested_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewed_by TEXT REFERENCES users(id),
  review_note TEXT,
  CHECK (
    (status='pending' AND decision_source='pending' AND reviewed_at IS NULL AND reviewed_by IS NULL AND review_note IS NULL) OR
    (status='approved' AND decision_source='self_service' AND reviewed_at IS NOT NULL AND reviewed_by IS NULL AND review_note IS NULL) OR
    (status IN ('approved','rejected','cancelled') AND decision_source='administrator'
      AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL
      AND length(trim(COALESCE(review_note,''))) BETWEEN 8 AND 500)
  )
) STRICT;

CREATE UNIQUE INDEX customer_registration_pending_phone
  ON customer_registration_requests(normalized_phone) WHERE status='pending';
CREATE INDEX customer_registration_branch_queue
  ON customer_registration_requests(branch_id,status,requested_at);
CREATE INDEX customer_registration_user_history
  ON customer_registration_requests(user_id,requested_at);

CREATE TRIGGER customer_registration_identity_immutable
BEFORE UPDATE OF user_id,customer_id,branch_id,normalized_phone,requested_at
ON customer_registration_requests BEGIN
  SELECT RAISE(ABORT,'customer registration identity is immutable');
END;

CREATE TRIGGER customer_registration_no_delete
BEFORE DELETE ON customer_registration_requests BEGIN
  SELECT RAISE(ABORT,'customer registration history cannot be deleted');
END;

CREATE TRIGGER storefront_registration_settings_no_delete
BEFORE DELETE ON storefront_registration_settings BEGIN
  SELECT RAISE(ABORT,'storefront registration settings cannot be deleted');
END;

CREATE TABLE customer_registration_attempts (
  id TEXT PRIMARY KEY,
  identifier_hash TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  attempted_at TEXT NOT NULL
) STRICT;
CREATE INDEX customer_registration_attempts_identifier_time
  ON customer_registration_attempts(identifier_hash,attempted_at);
CREATE INDEX customer_registration_attempts_source_time
  ON customer_registration_attempts(source_hash,attempted_at);
