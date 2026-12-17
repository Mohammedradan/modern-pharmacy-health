import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';

const seedScript = fileURLToPath(new URL('../seed-demo.mjs', import.meta.url));
const inspectScript = fileURLToPath(new URL('../inspect-demo.mjs', import.meta.url));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'pharmacy-demo-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = join(root, 'demo.sqlite');
  const env = { ...process.env, NODE_ENV: 'test', PHARMACY_V1_DB: db, PHARMACY_PRIVATE_FILES_DIR: join(root, 'private') };
  const run = (script, overrides = {}) => spawnSync(process.execPath, [script], { env: { ...env, ...overrides }, encoding: 'utf8' });
  return { root, db, run };
}

test('read-only demo inspection passes seed and detects a damaged inventory projection', t => {
  const { root, db, run } = setup(t);
  const other = join(root, 'unrelated.sqlite');
  migrateDatabase({ dbPath: other });
  bootstrapPlatform({ dbPath: other, ownerName: 'مالك اختبار آخر', ownerPhone: '+967777100000' });
  const otherBefore = hash(other);
  const seeded = run(seedScript);
  assert.equal(seeded.status, 0, seeded.stderr);
  const before = hash(db);
  const checked = run(inspectScript);
  assert.equal(checked.status, 0, checked.stderr);
  const report = JSON.parse(checked.stdout);
  assert.equal(report.ok, true);
  assert.equal(report.counts.orders, 4);
  assert.equal(report.counts.invoices, 2);
  assert.equal(report.checks.accounting.reconciles, true);
  assert.equal(hash(db), before);
  const second = run(seedScript);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(hash(db), before);
  assert.equal(hash(other), otherBefore);
  const connection = new DatabaseSync(db);
  connection.exec('UPDATE inventory_balances SET on_hand_base=on_hand_base+1 WHERE rowid=(SELECT rowid FROM inventory_balances LIMIT 1)');
  connection.close();
  const damaged = hash(db);
  const failed = run(inspectScript);
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(JSON.parse(failed.stdout).checks.inventory.reconciles, false);
  assert.equal(hash(db), damaged);
  assert.equal(hash(other), otherBefore);
});

test('inspection refuses a non-demo database without changing it; seed requires explicit paths and refuses production', t => {
  const { root, db, run } = setup(t);
  migrateDatabase({ dbPath: db });
  bootstrapPlatform({ dbPath: db, ownerName: 'اختبار', ownerPhone: '+967777100000' });
  const before = hash(db);
  const result = run(inspectScript);
  assert.notEqual(result.status, 0);
  assert.equal(hash(db), before);
  const missing = join(root, 'missing.sqlite');
  assert.notEqual(run(inspectScript, { PHARMACY_V1_DB: missing }).status, 0);
  assert.equal(existsSync(missing), false);
  assert.notEqual(run(seedScript, { PHARMACY_V1_DB: '' }).status, 0);
  assert.notEqual(run(seedScript, { PHARMACY_PRIVATE_FILES_DIR: '' }).status, 0);
  assert.notEqual(run(seedScript, { NODE_ENV: 'production' }).status, 0);
  assert.equal(hash(db), before);
});
