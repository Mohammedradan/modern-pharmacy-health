-- M9 / 0013: customer self-service storefront order submission.
INSERT INTO permissions(id,code,description,scope) VALUES
  ('customer-self-order','customer.self.order','Submit non-posting storefront orders for the authenticated linked customer','global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='customer' AND p.code='customer.self.order';
