import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/migrations.js';
import { bootstrapPlatform } from '../src/platform/bootstrap.js';
import { checkDatabaseReadiness } from '../src/platform/readiness.js';
import { createVerifiedBackup } from '../src/platform/backup.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m1-extra-'));
  const dbPath = join(dir, 'source.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  migrateDatabase({ dbPath });
  return { dir, dbPath };
}

test('readiness reports a migrated database as ready', t => {
  const { dbPath } = fixture(t);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  const result = checkDatabaseReadiness(db);
  assert.equal(result.ready, true, JSON.stringify(result.checks));
});

test('bootstrap creates one default branch and both scoped owner assignments atomically', t => {
  const { dbPath } = fixture(t);
  const result = bootstrapPlatform({ dbPath, ownerName: 'Initial Owner', ownerPhone: '+967700000000' });
  assert.equal(result.defaultBranchCreated, true);
  assert.equal(result.credentialCreated, false);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS n FROM branches WHERE is_default = 1 AND is_active = 1').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM branch_users').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles').get().n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_roles WHERE branch_id IS NULL').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM audit_logs WHERE action = ?').get('platform.bootstrap').n, 1);
});

test('bootstrap refuses a second run without changing the database', t => {
  const { dbPath } = fixture(t);
  bootstrapPlatform({ dbPath, ownerName: 'Initial Owner', ownerEmail: 'owner@example.test' });
  assert.throws(() => bootstrapPlatform({ dbPath, ownerName: 'Second Owner', ownerEmail: 'second@example.test' }), /already contains/);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
});

test('verified backup opens cleanly and preserves migration metadata', async t => {
  const { dir, dbPath } = fixture(t);
  const backupPath = join(dir, 'verified-backup.sqlite');
  const result = await createVerifiedBackup({ dbPath, backupPath });
  assert.equal(result.integrity, 'ok');
  assert.equal(result.foreignKeyErrors, 0);
  assert.equal(result.migrationCount, 13);
});
