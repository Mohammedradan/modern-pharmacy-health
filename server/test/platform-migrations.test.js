import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m1-'));
  const dbPath = join(dir, 'test.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, dbPath };
}

test('applies platform migrations once and is repeatable', t => {
  const { dbPath } = fixture(t);
  const first = migrateDatabase({ dbPath });
  const second = migrateDatabase({ dbPath });
  assert.deepEqual(first.applied, ['0001_platform_foundation.sql', '0002_authorization_catalog.sql', '0003_authentication_controls.sql', '0004_account_lifecycle.sql', '0005_catalog_foundation.sql', '0006_inventory_ledger.sql', '0007_orders_fulfillment.sql', '0008_sales_pos.sql', '0009_financial_settlement.sql', '0010_accounting_fx_wac.sql', '0011_customer_account_links.sql', '0012_storefront_publication.sql', '0013_customer_storefront_orders.sql', '0014_supplier_purchasing.sql', '0015_supplier_payments.sql', '0016_supplier_returns.sql', '0017_m8_accounting_hardening_compat.sql', '0018_cash_variance_account.sql', '0019_wac_event_sequence.sql', '0020_support_workflows.sql', '0021_secure_prescription_workflow.sql', '0022_prescription_product_enforcement.sql', '0023_catalog_product_lifecycle.sql', '0024_customer_self_registration.sql', '0025_storefront_branding.sql', '0026_admin_console.sql', '0027_entity_categories_platform.sql', '0028_entity_profile_auto_approval.sql', '0029_treatment_requests.sql', '0030_company_isolation_foundation.sql', '0031_order_sale_charge_breakdown.sql', '0032_entity_accent_emerald.sql', '0033_partner_pharmacist.sql', '0034_partner_routing.sql', '0035_partner_integration.sql', '0036_order_approval_policy.sql', '0037_order_plan_versions.sql', '0038_manual_journal_drafts.sql', '0039_support_inbox_indexes.sql']);
  assert.deepEqual(second.applied, []);
  assert.equal(second.currentVersion, '0039_support_inbox_indexes.sql');
});

test('customer self-registration defaults to manual approval and preserves immutable review history', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const settings = db.prepare('SELECT registration_mode FROM storefront_registration_settings WHERE singleton_id=1').get();
  assert.equal(settings.registration_mode, 'manual_approval');
  assert.throws(() => db.prepare("DELETE FROM storefront_registration_settings WHERE singleton_id=1").run());
});

test('seeds the cash over-short system account and immutable version for each new branch',t=>{
  const {dbPath}=fixture(t);
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);t.after(()=>db.close());
  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES('cash-variance-branch','CASHVAR','Cash variance',1,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`).run();
  const account=db.prepare("SELECT id,account_code,account_type,normal_balance,is_system FROM accounts WHERE branch_id=? AND control_key='cash_over_short'")
    .get('cash-variance-branch');
  assert.ok(account);
  assert.equal(account.account_code,'5150');
  assert.equal(account.account_type,'expense');
  assert.equal(account.normal_balance,'debit');
  assert.equal(account.is_system,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM account_versions WHERE account_id=? AND branch_id=?')
    .get(account.id,'cash-variance-branch').n,1);
});

test('seeds YER as the initial base currency', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const currency = db.prepare('SELECT * FROM currencies WHERE code = ?').get('YER');
  assert.equal(currency.is_base, 1);
  assert.equal(currency.minor_unit_scale, 2);
});

test('enforces one active default branch', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const insert = db.prepare(`INSERT INTO branches
    (id,code,name,is_default,is_active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`);
  insert.run('b1','MAIN','Main',1,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  assert.throws(() => insert.run('b2','SECOND','Second',1,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'));
});

test('audit log rejects ordinary update and delete', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.prepare(`INSERT INTO audit_logs
    (id,action,entity_type,entity_id,request_id,occurred_at)
    VALUES(?,?,?,?,?,?)`).run('a1','test','branch','b1','req1','2026-01-01T00:00:00Z');
  assert.throws(() => db.prepare('UPDATE audit_logs SET action = ? WHERE id = ?').run('changed','a1'));
  assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = ?').run('a1'));
});

test('enforces foreign keys for branch membership', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.throws(() => db.prepare(`INSERT INTO branch_users
    (branch_id,user_id,assigned_at) VALUES(?,?,?)`).run('missing','missing','2026-01-01T00:00:00Z'));
});

test('supports global and branch-scoped role assignments', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.prepare(`INSERT INTO users(id,display_name,created_at,updated_at)
    VALUES(?,?,?,?)`).run('u1','Owner','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run('b1','MAIN','Main',1,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  db.prepare('INSERT INTO roles(id,code,name,is_system) VALUES(?,?,?,?)')
    .run('r1','test_role','Test role',1);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run('b1','u1','2026-01-01T00:00:00Z');
  const grant = db.prepare(`INSERT INTO user_roles
    (id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)`);
  grant.run('ur1','u1','r1',null,'2026-01-01T00:00:00Z');
  grant.run('ur2','u1','r1','b1','2026-01-01T00:00:00Z');
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles').get().n, 2);
});

test('rejects a modified migration after it has been applied', t => {
  const { dir, dbPath } = fixture(t);
  const migrationsDir = join(dir, 'migrations');
  mkdirSync(migrationsDir);
  const migrationPath = join(migrationsDir, '0001_test.sql');
  writeFileSync(migrationPath, 'CREATE TABLE checksum_probe(id INTEGER PRIMARY KEY);');
  migrateDatabase({ dbPath, migrationsDir });
  writeFileSync(migrationPath, 'CREATE TABLE checksum_probe(id INTEGER PRIMARY KEY, value TEXT);');
  assert.throws(() => migrateDatabase({ dbPath, migrationsDir }), /checksum changed/);
});

test('rolls back a failed migration without recording or retaining partial DDL', t => {
  const { dir, dbPath } = fixture(t);
  const migrationsDir = join(dir, 'migrations');
  mkdirSync(migrationsDir);
  writeFileSync(join(migrationsDir, '0001_good.sql'), 'CREATE TABLE good_probe(id INTEGER PRIMARY KEY);');
  writeFileSync(join(migrationsDir, '0002_bad.sql'), 'CREATE TABLE rollback_probe(id INTEGER PRIMARY KEY); THIS IS NOT SQL;');
  assert.throws(() => migrateDatabase({ dbPath, migrationsDir }));
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='rollback_probe'").get().n, 0);
  assert.deepEqual(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(row => row.version), ['0001_good.sql']);
});


test('M3 catalog migration enforces base-unit, interval, barcode ownership and price constraints', t => {
  const { dbPath } = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(() => db.close());
  const stamp = '2026-01-01T00:00:00.000Z';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('catalog-user','Owner',stamp,stamp);
  db.prepare('INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('catalog-branch','MAIN','Main',1,1,stamp,stamp);
  const addProduct = db.prepare(`INSERT INTO products(
    id,sku,normalized_sku,name,search_name,base_unit_id,tracking_policy,is_splittable,
    created_by,updated_by,created_at,updated_at
  ) VALUES(?,?,?,?,?,?,?,1,?,?,?,?)`);
  addProduct.run('p1','P1','p1','Product 1','product 1','unit-tablet','batch_expiry_required','catalog-user','catalog-user',stamp,stamp);
  addProduct.run('p2','P2','p2','Product 2','product 2','unit-capsule','batch_expiry_required','catalog-user','catalog-user',stamp,stamp);
  const addUnit = db.prepare(`INSERT INTO product_units(
    id,product_id,unit_id,version_no,to_base_numerator,to_base_denominator,is_base,
    can_purchase,can_sell,valid_from,created_by,created_at
  ) VALUES(?,?,?,?,?,?,?,1,1,?,?,?)`);
  addUnit.run('p1-base','p1','unit-tablet',1,1,1,1,stamp,'catalog-user',stamp);
  assert.throws(() => addUnit.run('p1-base-duplicate','p1','unit-tablet',2,1,1,1,'2026-02-01T00:00:00.000Z','catalog-user',stamp));
  addUnit.run('p2-base','p2','unit-capsule',1,1,1,1,stamp,'catalog-user',stamp);
  assert.throws(() => addUnit.run('p1-wrong-base','p1','unit-capsule',1,1,1,1,stamp,'catalog-user',stamp));
  addUnit.run('p1-strip-old','p1','unit-strip',1,10,1,0,'2026-01-01T00:00:00.000Z','catalog-user',stamp);
  db.prepare('UPDATE product_units SET valid_to=? WHERE id=?')
    .run('2026-03-01T00:00:00.000Z','p1-strip-old');
  assert.throws(() => addUnit.run('p1-strip-overlap','p1','unit-strip',2,12,1,0,'2026-02-01T00:00:00.000Z','catalog-user',stamp));

  db.prepare(`INSERT INTO barcodes(id,product_id,product_unit_id,code,normalized_code,is_primary,is_active,valid_from,created_by,created_at)
    VALUES(?,?,?,?,?,0,1,?,?,?)`).run('barcode-1','p1','p1-base','111','111',stamp,'catalog-user',stamp);
  assert.throws(() => db.prepare(`INSERT INTO barcodes(
    id,product_id,product_unit_id,code,normalized_code,is_primary,is_active,valid_from,created_by,created_at
  ) VALUES(?,?,?,?,?,0,1,?,?,?)`).run('barcode-wrong-owner','p2','p1-base','222','222',stamp,'catalog-user',stamp));
  db.prepare('UPDATE barcodes SET valid_to=? WHERE id=?').run('2026-03-01T00:00:00.000Z','barcode-1');
  assert.throws(() => db.prepare(`INSERT INTO barcodes(
    id,product_id,product_unit_id,code,normalized_code,is_primary,is_active,valid_from,created_by,created_at
  ) VALUES(?,?,?,?,?,0,1,?,?,?)`).run('barcode-overlap','p2','p2-base','111','111','2026-02-01T00:00:00.000Z','catalog-user',stamp));

  db.prepare(`INSERT INTO product_prices(id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run('price-1','p1','p1-base','YER',100,stamp,'catalog-user',stamp);
  db.prepare('UPDATE product_prices SET valid_to=? WHERE id=?').run('2026-03-01T00:00:00.000Z','price-1');
  assert.throws(() => db.prepare(`INSERT INTO product_prices(
    id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
  ) VALUES(?,?,?,?,?,?,?,?)`).run('price-overlap','p1','p1-base','YER',200,'2026-02-01T00:00:00.000Z','catalog-user',stamp));

  db.prepare(`INSERT INTO branch_prices(id,branch_id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('branch-price-1','catalog-branch','p1','p1-base','YER',110,stamp,'catalog-user',stamp);
  db.prepare('UPDATE branch_prices SET valid_to=? WHERE id=?').run('2026-03-01T00:00:00.000Z','branch-price-1');
  assert.throws(() => db.prepare(`INSERT INTO branch_prices(
    id,branch_id,product_id,product_unit_id,currency_code,amount_minor,valid_from,created_by,created_at
  ) VALUES(?,?,?,?,?,?,?,?,?)`).run('branch-price-overlap','catalog-branch','p1','p1-base','YER',120,'2026-02-01T00:00:00.000Z','catalog-user',stamp));
});


test('M4 inventory schema enforces branch-local locations and immutable one-time reversals',t=>{
  const {dbPath}=fixture(t);
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const stamp='2026-06-01T00:00:00.000Z';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
    .run('m4-user','Owner',stamp,stamp);
  db.prepare('INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('m4-branch','M4','M4 branch',1,1,stamp,stamp);
  db.prepare(`INSERT INTO stock_locations(id,branch_id,code,name,location_type,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run('m4-location','m4-branch','MAIN','Main','saleable','m4-user',stamp,stamp);
  assert.throws(()=>db.prepare(`INSERT INTO stock_locations(id,branch_id,code,name,location_type,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run('m4-location-2','m4-branch','MAIN','Duplicate','saleable','m4-user',stamp,stamp));
  const insert=db.prepare(`INSERT INTO stock_movements(id,branch_id,movement_type,source_type,source_id,status,
    occurred_at,posted_at,posted_by,reversal_of_id,reason) VALUES(?,?,?,?,?,'posted',?,?,?,?,?)`);
  insert.run('m4-movement','m4-branch','adjustment_gain','test','source-1',stamp,stamp,'m4-user',null,'opening');
  assert.throws(()=>db.prepare("UPDATE stock_movements SET reason='edited' WHERE id='m4-movement'").run());
  assert.throws(()=>db.prepare("DELETE FROM stock_movements WHERE id='m4-movement'").run());
  insert.run('m4-reversal','m4-branch','reversal','movement_reversal','m4-movement',stamp,stamp,'m4-user','m4-movement','correction');
  assert.throws(()=>insert.run('m4-reversal-2','m4-branch','reversal','movement_reversal','m4-movement',stamp,stamp,'m4-user','m4-movement','duplicate'));
});

test('M5 schema guards order transitions, branch ownership, courier uniqueness and immutable events',t=>{
  const {dbPath}=fixture(t);
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const stamp='2026-06-01T00:00:00.000Z';
  const user=db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)');
  user.run('m5-owner','Owner',stamp,stamp);
  user.run('m5-courier','Courier',stamp,stamp);
  db.prepare('INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('m5-main','M5','Main',1,1,stamp,stamp);
  db.prepare('INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('m5-other','M5B','Other',0,1,stamp,stamp);
  db.prepare('INSERT INTO customers(id,display_name,phone_display,phone_normalized,created_at,updated_at) VALUES(?,?,?,?,?,?)')
    .run('m5-customer','Customer','+967700000010','+967700000010',stamp,stamp);
  db.prepare('INSERT INTO customer_branch_access(customer_id,branch_id,first_seen_at,first_seen_by) VALUES(?,?,?,?)')
    .run('m5-customer','m5-main',stamp,'m5-owner');
  assert.throws(()=>db.prepare('INSERT INTO orders(id,branch_id,order_number,channel,customer_id,delivery_method,currency_code,contact_name,contact_phone,submitted_at,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('m5-cross-customer','m5-other','M5-X','manual','m5-customer','pickup','YER','Customer','+967700000010',stamp,'m5-owner','m5-owner',stamp,stamp));
  assert.throws(()=>db.prepare('UPDATE customer_branch_access SET first_seen_at=? WHERE customer_id=? AND branch_id=?').run(stamp,'m5-customer','m5-main'));
  const order=db.prepare(`INSERT INTO orders(
    id,branch_id,order_number,channel,customer_id,status,delivery_method,currency_code,
    contact_name,contact_phone,submitted_at,created_by,updated_by,created_at,updated_at
  ) VALUES(?,?,?,?,?,'submitted',?,?,?,?,?,?,?,?,?)`);
  order.run('m5-order','m5-main','M5-0001','manual','m5-customer','pickup','YER',
    'Customer','+967700000010',stamp,'m5-owner','m5-owner',stamp,stamp);
  assert.throws(()=>db.prepare("UPDATE orders SET status='delivered' WHERE id='m5-order'").run(),/invalid order status transition/);
  db.prepare("UPDATE orders SET status='under_review',reviewed_at=? WHERE id='m5-order'").run(stamp);
  db.prepare("UPDATE orders SET status='accepted',accepted_at=? WHERE id='m5-order'").run(stamp);
  assert.throws(()=>db.prepare("UPDATE orders SET contact_name='Changed' WHERE id='m5-order'").run(),/identity and submitted snapshots are immutable/);
  const fulfillment=db.prepare(`INSERT INTO fulfillments(
    id,branch_id,order_id,delivery_method,created_by,created_at,updated_at
  ) VALUES(?,?,?,?,?,?,?)`);
  fulfillment.run('m5-fulfillment','m5-main','m5-order','pickup','m5-owner',stamp,stamp);
  assert.throws(()=>db.prepare(`INSERT INTO fulfillments(id,branch_id,order_id,revision_no,status,delivery_method,created_by,created_at,updated_at) VALUES(?,?,?,2,'pending',?,?,?,?)`)
    .run('m5-duplicate-open','m5-main','m5-order','pickup','m5-owner',stamp,stamp));
  assert.throws(()=>fulfillment.run('m5-cross-branch','m5-other','m5-order','pickup','m5-owner',stamp,stamp));
  assert.throws(()=>db.prepare("UPDATE fulfillments SET status='delivered' WHERE id='m5-fulfillment'").run(),/invalid fulfillment status transition/);
  const assignment=db.prepare(`INSERT INTO courier_assignments(
    id,branch_id,fulfillment_id,courier_user_id,assigned_by,assigned_at
  ) VALUES(?,?,?,?,?,?)`);
  assignment.run('m5-assignment-1','m5-main','m5-fulfillment','m5-courier','m5-owner',stamp);
  assert.throws(()=>assignment.run('m5-assignment-2','m5-main','m5-fulfillment','m5-owner','m5-owner',stamp));
  db.prepare(`INSERT INTO delivery_events(id,branch_id,fulfillment_id,event_type,actor_user_id,occurred_at)
    VALUES(?,?,?,?,?,?)`).run('m5-delivery-event','m5-main','m5-fulfillment','created','m5-owner',stamp);
  assert.throws(()=>db.prepare("UPDATE delivery_events SET note='edited' WHERE id='m5-delivery-event'").run());
  assert.throws(()=>db.prepare("DELETE FROM orders WHERE id='m5-order'").run());
});

test('M6 sales schema enforces branch-scoped source uniqueness and posted immutability',t=>{
  const {dbPath}=fixture(t);
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const stamp='2026-06-01T00:00:00.000Z';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run('m6-owner','Owner',stamp,stamp);
  db.prepare('INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('m6-branch','M6','M6 branch',1,1,stamp,stamp);
  const insert=db.prepare(`INSERT INTO sales(id,branch_id,sale_number,source_type,currency_code,currency_minor_scale,status,created_by,created_at,updated_at)
    VALUES(?,?,?,'pos','YER',2,'draft',?,?,?)`);
  insert.run('m6-sale-1','m6-branch','SAL-000001','m6-owner',stamp,stamp);
  assert.throws(()=>insert.run('m6-sale-2','m6-branch','SAL-000001','m6-owner',stamp,stamp));
  assert.throws(()=>db.prepare(`INSERT INTO sales(id,branch_id,sale_number,source_type,currency_code,currency_minor_scale,status,created_by,created_at,updated_at) VALUES(?,?,?,'pos','YER',3,'draft',?,?,?)`)
    .run('m6-bad-scale','m6-branch','SAL-000002','m6-owner',stamp,stamp),/sale currency scale must match configured currency/);
  assert.throws(()=>db.prepare("UPDATE sales SET status='delivered' WHERE id='m6-sale-1'").run(),/invalid sale status transition/);
  assert.throws(()=>db.prepare("UPDATE sales SET status='posted',posted_by=?,posted_at=?,updated_at=? WHERE id=?")
    .run('m6-owner',stamp,stamp,'m6-sale-1'),/sale posting requires one complete matching stock issue/);
  assert.equal(db.prepare("SELECT status FROM sales WHERE id='m6-sale-1'").get().status,'draft');
  assert.equal(db.prepare("SELECT count(*) AS n FROM permissions WHERE code='sales.sale.read'").get().n,1);
});

test('M7 financial schema creates immutable invoice payment and cash ledgers',t=>{
  const {dbPath}=fixture(t);
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('invoices','invoice_lines','payment_methods','payments','payment_allocations','cashboxes','cash_shifts','cash_movements','customer_accounts','customer_ledger_entries','credit_limit_overrides') ORDER BY name").all();
  assert.equal(tables.length,11);
  assert.equal(db.prepare("SELECT count(*) AS n FROM permissions WHERE code='finance.invoice.issue'").get().n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM permissions WHERE code='cash.shift.open'").get().n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM permissions WHERE code='cash.shift.close.any'").get().n,1);
  assert.equal(db.prepare(`SELECT count(*) AS n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id
    JOIN permissions p ON p.id=rp.permission_id WHERE r.code='branch_manager' AND p.code='cash.shift.close.any'`).get().n,1);
});

test('M8 creates branch chart, open periods and balanced immutable journals',t=>{
  const {dbPath}=fixture(t);
  migrateDatabase({dbPath});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON;');
  t.after(()=>db.close());
  const stamp='2026-06-01T00:00:00.000Z';
  db.prepare('INSERT INTO users(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run('m8-user','M8 User',stamp,stamp);
  db.prepare('INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('m8-branch','M8','M8 branch',1,1,stamp,stamp);
  const periodId=db.prepare('SELECT id FROM accounting_periods WHERE branch_id=?').get('m8-branch').id;
  assert.throws(()=>db.prepare('INSERT INTO accounting_periods(id,branch_id,period_code,starts_on,ends_on,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('m8-overlap','m8-branch','2026-OVERLAP','2026-06-01','2027-01-01',stamp,stamp),/accounting periods cannot overlap/);
  const cashId=db.prepare("SELECT id FROM accounts WHERE branch_id=? AND control_key='cash_on_hand'").get('m8-branch').id;
  const equityId=db.prepare("SELECT id FROM accounts WHERE branch_id=? AND control_key='owner_equity'").get('m8-branch').id;
  db.prepare('INSERT INTO journal_entries(id,branch_id,period_id,journal_number,posting_date,source_type,source_id,posting_kind,status,description,created_by,created_at) VALUES(?,?,?, ?,?,?,?,?,?,?,?,?)')
    .run('m8-journal','m8-branch',periodId,'JRN-000001','2026-06-01','test','source-1','test','draft','Balanced test','m8-user',stamp);
  db.prepare('INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,transaction_amount_minor,debit_base_minor,credit_base_minor,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('m8-debit','m8-branch','m8-journal',1,cashId,'YER',1000,1000,0,stamp);
  db.prepare('INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,transaction_amount_minor,debit_base_minor,credit_base_minor,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('m8-credit','m8-branch','m8-journal',2,equityId,'YER',1000,0,1000,stamp);
  db.prepare("UPDATE journal_entries SET status='posted',posted_by='m8-user',posted_at=? WHERE id='m8-journal'").run(stamp);
  assert.throws(()=>db.prepare("UPDATE journal_entries SET description='changed' WHERE id='m8-journal'").run(),/posted journals are immutable/);
  db.prepare('INSERT INTO journal_entries(id,branch_id,period_id,journal_number,posting_date,source_type,source_id,posting_kind,status,description,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('m8-unbalanced','m8-branch',periodId,'JRN-000002','2026-06-01','test','source-2','test','draft','Unbalanced','m8-user',stamp);
  db.prepare('INSERT INTO journal_lines(id,branch_id,journal_entry_id,line_no,account_id,transaction_currency,transaction_amount_minor,debit_base_minor,credit_base_minor,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('m8-unbalanced-line','m8-branch','m8-unbalanced',1,cashId,'YER',1000,1000,0,stamp);
  assert.throws(()=>db.prepare("UPDATE journal_entries SET status='posted',posted_by='m8-user',posted_at=? WHERE id='m8-unbalanced'").run(stamp),/journal must balance/);
});
