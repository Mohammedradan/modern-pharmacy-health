import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { migrateDatabase } from '../src/platform/data/migrations.js';
import { bootstrapPlatform } from '../src/platform/runtime/bootstrap.js';
import { createReleaseSnapshot, restoreReleaseSnapshot } from '../src/platform/data/backup.js';
import { runRestoreDrill } from '../restore-drill.mjs';

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function makeFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'modern-pharmacy-m101-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'source.sqlite');
  migrateDatabase({ dbPath });
  const privateDir = join(dir, 'private');
  mkdirSync(join(privateDir, 'prescriptions'), { recursive: true, mode: 0o700 });
  writeFileSync(join(privateDir, 'prescriptions', 'one.bin'), 'RX-IMAGE-ONE', { mode: 0o600 });
  writeFileSync(join(privateDir, 'prescriptions', 'two.bin'), 'RX-IMAGE-TWO', { mode: 0o600 });
  return { dir, dbPath, privateDir };
}

test('release snapshot covers database, private files, and a manifest with matching hashes', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  const result = await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });

  assert.equal(result.integrity, 'ok');
  assert.match(result.latestVersion, /^00\d+_.+\.sql$/);
  const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8'));
  assert.equal(manifest.manifestVersion, 1);
  assert.ok(!Number.isNaN(Date.parse(manifest.createdAt)));
  assert.equal(manifest.database.sha256, sha256(backupPath));
  assert.equal(manifest.database.bytes, readFileSync(backupPath).length);
  assert.equal(manifest.database.integrity, 'ok');
  assert.equal(manifest.database.foreignKeyErrors, 0);
  assert.equal(manifest.database.migrationCount, result.migrationCount);
  assert.equal(manifest.database.latestVersion, result.latestVersion);
  assert.equal(manifest.privateFiles.count, 2);
  assert.equal(manifest.privateFiles.missing, false);
  for (const entry of manifest.privateFiles.files) {
    const mirrored = join(`${backupPath}.files`, ...entry.path.split('/'));
    assert.equal(sha256(mirrored), entry.sha256, entry.path);
    assert.equal(readFileSync(mirrored).length, entry.bytes, entry.path);
  }
});

test('snapshot with a missing private directory records an empty set instead of failing', async t => {
  const { dir, dbPath } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  const result = await createReleaseSnapshot({
    dbPath, backupPath, privateFilesDir: join(dir, 'no-such-directory')
  });
  assert.equal(result.integrity, 'ok');
  assert.equal(result.manifest.privateFiles.count, 0);
  assert.equal(result.manifest.privateFiles.missing, true);
  assert.equal(existsSync(`${backupPath}.files`), false);
});

test('restore rebuilds the database and private files, and the drill passes', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  const snapshot = await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });
  const restored = await restoreReleaseSnapshot({
    backupPath,
    targetDbPath: join(dir, 'restored.sqlite'),
    targetPrivateFilesDir: join(dir, 'restored-private')
  });
  assert.equal(restored.verification.integrity, 'ok');
  assert.equal(restored.verification.latestVersion, snapshot.manifest.database.latestVersion);
  assert.equal(restored.filesRestored, 2);
  assert.equal(
    readFileSync(join(dir, 'restored-private', 'prescriptions', 'one.bin'), 'utf8'),
    'RX-IMAGE-ONE'
  );
  assert.equal(restored.dbPath, join(dir, 'restored.sqlite'));

  const drill = await runRestoreDrill({ backupPath, drillDir: join(dir, 'drill') });
  assert.equal(drill.ok, true, JSON.stringify(drill));
  assert.equal(drill.verification.integrity, 'ok');
  assert.equal(drill.manifestVersion, 1);
});

test('restore drill reconciles every branch of a bootstrapped database', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  bootstrapPlatform({
    dbPath, ownerName: 'M101 Drill Owner', ownerPhone: '+967700000011'
  });
  const backupPath = join(dir, 'drill-source.sqlite');
  await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });

  const drill = await runRestoreDrill({ backupPath, drillDir: join(dir, 'drill-run') });
  assert.equal(drill.ok, true, JSON.stringify(drill));
  assert.equal(drill.failures.length, 0);
  assert.equal(drill.branches.length, 1);
  assert.equal(drill.branches[0].accounting, true, JSON.stringify(drill.branches));
  assert.equal(drill.branches[0].valuation, true, JSON.stringify(drill.branches));
});

test('restore refuses a tampered backup database before copying it', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });
  appendFileSync(backupPath, 'tampered');

  await assert.rejects(
    () => restoreReleaseSnapshot({
      backupPath,
      targetDbPath: join(dir, 'restored.sqlite'),
      targetPrivateFilesDir: join(dir, 'restored-private')
    }),
    /hash does not match the manifest/
  );
  assert.equal(existsSync(join(dir, 'restored.sqlite')), false);
});

test('restore refuses a tampered private file', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });
  writeFileSync(join(`${backupPath}.files`, 'prescriptions', 'one.bin'), 'EVIL');

  await assert.rejects(
    () => restoreReleaseSnapshot({
      backupPath,
      targetDbPath: join(dir, 'restored.sqlite'),
      targetPrivateFilesDir: join(dir, 'restored-private')
    }),
    /Private file hash mismatch: prescriptions\/one.bin/
  );
});

test('restore refuses an unsafe manifest path and an existing target without replace', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  const snapshot = await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });

  const escapeManifest = JSON.parse(readFileSync(snapshot.manifestPath, 'utf8'));
  escapeManifest.privateFiles.count += 1;
  escapeManifest.privateFiles.files.push({ path: '../escape.bin', sha256: 'x', bytes: 1 });
  writeFileSync(snapshot.manifestPath, JSON.stringify(escapeManifest));
  await assert.rejects(
    () => restoreReleaseSnapshot({
      backupPath,
      targetDbPath: join(dir, 'restored.sqlite'),
      targetPrivateFilesDir: join(dir, 'restored-private')
    }),
    /Unsafe path in manifest/
  );
  // Re-create the snapshot to restore a clean manifest for the checks below.
  await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });

  const existingTarget = join(dir, 'existing.sqlite');
  writeFileSync(existingTarget, 'old');
  await assert.rejects(
    () => restoreReleaseSnapshot({
      backupPath,
      targetDbPath: existingTarget,
      targetPrivateFilesDir: join(dir, 'existing-private')
    }),
    /Restore target already exists/
  );
  const replaced = await restoreReleaseSnapshot({
    backupPath,
    targetDbPath: existingTarget,
    targetPrivateFilesDir: join(dir, 'existing-private'),
    replace: true
  });
  assert.equal(replaced.verification.integrity, 'ok');
  assert.equal(replaced.filesRestored, 2);
});

test('restore drill exits through its CLI guard with a failure report on tampering', async t => {
  const { dir, dbPath, privateDir } = makeFixture(t);
  const backupPath = join(dir, 'snap.sqlite');
  await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir: privateDir });
  appendFileSync(backupPath, 'tampered');

  await assert.rejects(
    () => runRestoreDrill({ backupPath, drillDir: join(dir, 'drill-tampered') }),
    /hash does not match the manifest/
  );
  await assert.rejects(
    () => runRestoreDrill({ backupPath: join(dir, 'nope.sqlite') }),
    /Backup not found.*npm run backup/
  );
});
