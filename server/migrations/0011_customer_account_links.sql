-- M9 / 0011: verified customer-account ownership and self-service read permissions.
CREATE TABLE customer_user_links (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  linked_branch_id TEXT NOT NULL REFERENCES branches(id),
  linked_by TEXT NOT NULL REFERENCES users(id),
  verification_method TEXT NOT NULL CHECK (verification_method IN ('in_person')),
  verification_note TEXT NOT NULL CHECK (length(trim(verification_note)) BETWEEN 8 AND 500),
  linked_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT REFERENCES users(id),
  revoke_reason TEXT,
  CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL) OR
    (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND length(trim(coalesce(revoke_reason,''))) BETWEEN 8 AND 500)
  )
) STRICT;
CREATE UNIQUE INDEX customer_user_links_active_customer
  ON customer_user_links(customer_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX customer_user_links_active_user
  ON customer_user_links(user_id) WHERE revoked_at IS NULL;
CREATE INDEX customer_user_links_user_history
  ON customer_user_links(user_id, linked_at);

CREATE TRIGGER customer_user_links_identity_immutable
BEFORE UPDATE OF customer_id,user_id,linked_branch_id,linked_by,verification_method,verification_note,linked_at
ON customer_user_links BEGIN
  SELECT RAISE(ABORT, 'customer account link identity is immutable');
END;
CREATE TRIGGER customer_user_links_no_delete
BEFORE DELETE ON customer_user_links BEGIN
  SELECT RAISE(ABORT, 'customer account link history cannot be deleted');
END;

INSERT INTO permissions(id,code,description,scope) VALUES
  ('customer-self-read','customer.self.read','Read the authenticated customer''s own profile, orders and addresses','global'),
  ('customers-account-link','customers.account.link','Create or revoke a verified customer account link','branch')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

-- Customers receive only the global self-read capability; it never grants staff branch reads.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='customer' AND p.code='customer.self.read';

-- Only the System Owner and Branch Manager may verify customer/account associations.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('owner','branch_manager') AND p.code='customers.account.link';
