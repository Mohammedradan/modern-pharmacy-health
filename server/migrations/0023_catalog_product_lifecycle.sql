-- M9.31: archiving/reactivating a product affects the shared master catalog across branches.
INSERT INTO permissions(id,code,description,scope) VALUES
 ('catalog-product-archive','catalog.product.archive','Archive and reactivate products across the shared catalog','global')
ON CONFLICT(code) DO UPDATE SET description=excluded.description,scope=excluded.scope;

-- Only the global System Owner may change shared product lifecycle state.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
WHERE r.code='owner' AND p.code='catalog.product.archive';
