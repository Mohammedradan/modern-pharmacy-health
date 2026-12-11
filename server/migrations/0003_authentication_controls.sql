-- M2 / 0003: authentication session controls and persistent login throttling.
ALTER TABLE sessions ADD COLUMN idle_expires_at TEXT;
ALTER TABLE sessions ADD COLUMN csrf_token_hash TEXT;

CREATE TABLE login_attempts (
  id TEXT PRIMARY KEY,
  identifier_hash TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  attempted_at TEXT NOT NULL,
  succeeded INTEGER NOT NULL CHECK (succeeded IN (0,1))
) STRICT;
CREATE INDEX login_attempts_lookup ON login_attempts(identifier_hash, source_hash, attempted_at);
CREATE INDEX login_attempts_time ON login_attempts(attempted_at);

CREATE TABLE credential_enrollments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
) STRICT;
CREATE INDEX credential_enrollments_user ON credential_enrollments(user_id, expires_at);
