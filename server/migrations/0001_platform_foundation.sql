-- M1 / 0001: platform foundation only. No legacy tables or demo records.
CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Aden',
  address_text TEXT,
  phone TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX one_active_default_branch
  ON branches(is_default) WHERE is_default = 1 AND is_active = 1;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX users_phone_unique ON users(phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX users_email_unique ON users(email) WHERE email IS NOT NULL;

CREATE TABLE credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  hash_algorithm TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1))
) STRICT;

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
) STRICT;
CREATE INDEX sessions_user_expiry ON sessions(user_id, expires_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
) STRICT;
CREATE TABLE permissions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL
) STRICT;
CREATE TABLE role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY(role_id, permission_id)
) STRICT;
CREATE TABLE branch_users (
  branch_id TEXT NOT NULL REFERENCES branches(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  assigned_at TEXT NOT NULL,
  assigned_by TEXT REFERENCES users(id),
  PRIMARY KEY(branch_id, user_id)
) STRICT;
CREATE TABLE user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role_id TEXT NOT NULL REFERENCES roles(id),
  branch_id TEXT,
  assigned_at TEXT NOT NULL,
  assigned_by TEXT REFERENCES users(id),
  FOREIGN KEY(branch_id, user_id) REFERENCES branch_users(branch_id, user_id)
) STRICT;
CREATE UNIQUE INDEX user_roles_global_unique
  ON user_roles(user_id, role_id) WHERE branch_id IS NULL;
CREATE UNIQUE INDEX user_roles_branch_unique
  ON user_roles(user_id, role_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX user_roles_user ON user_roles(user_id);
CREATE INDEX user_roles_branch ON user_roles(branch_id);

CREATE TABLE currencies (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  minor_unit_scale INTEGER NOT NULL CHECK (minor_unit_scale BETWEEN 0 AND 6),
  is_base INTEGER NOT NULL DEFAULT 0 CHECK (is_base IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
) STRICT;
CREATE UNIQUE INDEX one_active_base_currency
  ON currencies(is_base) WHERE is_base = 1 AND is_active = 1;
INSERT INTO currencies(code, name, minor_unit_scale, is_base, is_active)
VALUES ('YER', 'Yemeni Rial', 2, 1, 1);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id),
  branch_id TEXT REFERENCES branches(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  request_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL
) STRICT;
CREATE INDEX audit_logs_branch_time ON audit_logs(branch_id, occurred_at);
CREATE INDEX audit_logs_entity ON audit_logs(entity_type, entity_id);
CREATE TRIGGER audit_logs_no_update
BEFORE UPDATE ON audit_logs BEGIN
  SELECT RAISE(ABORT, 'audit_logs are append-only');
END;
CREATE TRIGGER audit_logs_no_delete
BEFORE DELETE ON audit_logs BEGIN
  SELECT RAISE(ABORT, 'audit_logs are append-only');
END;

CREATE TABLE idempotency_keys (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id),
  client_scope TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing','succeeded','failed')),
  resource_type TEXT,
  resource_id TEXT,
  response_json TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(client_scope, operation, idempotency_key)
) STRICT;
CREATE INDEX idempotency_expiry ON idempotency_keys(expires_at);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id)
) STRICT;
