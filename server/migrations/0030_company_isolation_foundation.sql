-- Foundation only: no backfill, tenant provisioning, or change to existing grants.
-- The existing HTTP surfaces are NOT tenant-isolated by these tables. Do not use
-- them to onboard companies until every resource and route has been migrated.
CREATE TABLE tenant_companies (
  id TEXT PRIMARY KEY CHECK(length(trim(id)) > 0),
  code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) > 0),
  name TEXT NOT NULL CHECK(length(trim(name)) > 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE tenant_company_branches (
  company_id TEXT NOT NULL REFERENCES tenant_companies(id),
  branch_id TEXT NOT NULL UNIQUE REFERENCES branches(id),
  assigned_at TEXT NOT NULL,
  PRIMARY KEY(company_id, branch_id)
) STRICT;

-- Reassigning an existing branch would silently move all its financial history.
-- Such a migration requires a separate controlled design and must not occur via
-- ordinary updates, deletes or INSERT OR REPLACE.
CREATE TRIGGER tenant_company_branches_no_update
BEFORE UPDATE ON tenant_company_branches BEGIN
  SELECT RAISE(ABORT, 'company branch ownership is immutable');
END;
CREATE TRIGGER tenant_company_branches_no_delete
BEFORE DELETE ON tenant_company_branches BEGIN
  SELECT RAISE(ABORT, 'company branch ownership is immutable');
END;
CREATE TRIGGER tenant_company_branches_no_replace
BEFORE INSERT ON tenant_company_branches
WHEN EXISTS (SELECT 1 FROM tenant_company_branches WHERE branch_id = NEW.branch_id)
BEGIN
  SELECT RAISE(ABORT, 'branch already belongs to a company');
END;

CREATE TABLE tenant_company_members (
  company_id TEXT NOT NULL REFERENCES tenant_companies(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  assigned_at TEXT NOT NULL,
  PRIMARY KEY(company_id, user_id)
) STRICT;
CREATE INDEX tenant_company_members_user ON tenant_company_members(user_id, is_active);
