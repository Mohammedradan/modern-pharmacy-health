import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m1-'));
  const dbPath = join(dir, 'test.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dbPath;
}

test('applies the platform migration once and is repeatable', t => {
  const dbPath = fixture(t);
  const first = migrateDatabase({ dbPath });
  const second = migrateDatabase({ dbPath });
  assert.deepEqual(first.applied, ['0001_platform_foundation.sql']);
  assert.deepEqual(second.applied, []);
  assert.equal(second.currentVersion, '0001_platform_foundation.sql');
});

test('seeds YER as the initial base currency', t => {
  const dbPath = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const currency = db.prepare('SELECT * FROM currencies WHERE code = ?').get('YER');
  assert.equal(currency.is_base, 1);
  assert.equal(currency.minor_unit_scale, 2);
});

test('enforces one active default branch', t => {
  const dbPath = fixture(t);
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
  const dbPath = fixture(t);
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
  const dbPath = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.throws(() => db.prepare(`INSERT INTO branch_users
    (branch_id,user_id,assigned_at) VALUES(?,?,?)`).run('missing','missing','2026-01-01T00:00:00Z'));
});

test('supports global and branch-scoped role assignments', t => {
  const dbPath = fixture(t);
  migrateDatabase({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.prepare(`INSERT INTO users(id,display_name,created_at,updated_at)
    VALUES(?,?,?,?)`).run('u1','Owner','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  db.prepare(`INSERT INTO branches(id,code,name,is_default,is_active,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).run('b1','MAIN','Main',1,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  db.prepare('INSERT INTO roles(id,code,name,is_system) VALUES(?,?,?,?)')
    .run('r1','owner','Owner',1);
  db.prepare('INSERT INTO branch_users(branch_id,user_id,assigned_at) VALUES(?,?,?)')
    .run('b1','u1','2026-01-01T00:00:00Z');
  const grant = db.prepare(`INSERT INTO user_roles
    (id,user_id,role_id,branch_id,assigned_at) VALUES(?,?,?,?,?)`);
  grant.run('ur1','u1','r1',null,'2026-01-01T00:00:00Z');
  grant.run('ur2','u1','r1','b1','2026-01-01T00:00:00Z');
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles').get().n, 2);
});
