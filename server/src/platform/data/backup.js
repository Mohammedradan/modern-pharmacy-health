import { createHash } from 'node:crypto';
import { createReadStream, copyFileSync, existsSync, mkdirSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { assertDatabaseReady } from '../runtime/readiness.js';

export const RELEASE_MANIFEST_VERSION = 1;

function verifyBackupDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all();
    const migrationCount = db.prepare('SELECT count(*) AS count FROM schema_migrations').get().count;
    const latest = db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get();
    if (integrity !== 'ok' || foreignKeyErrors.length !== 0 || migrationCount < 1) {
      throw new Error('Backup verification failed: integrity, foreign keys, or migration metadata check failed');
    }
    assertDatabaseReady(db);
    return {
      integrity,
      foreignKeyErrors: foreignKeyErrors.length,
      migrationCount,
      latestVersion: latest?.version ?? null
    };
  } finally {
    db.close();
  }
}

function hashFile(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

function listFilesRecursive(root, base = root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(absolute, base));
    } else if (entry.isFile()) {
      files.push({ absPath: absolute, relPath: relative(base, absolute), bytes: statSync(absolute).size });
    }
  }
  return files;
}

function assertSafeManifestPath(entryPath) {
  if (typeof entryPath !== 'string' || entryPath.length === 0
      || entryPath.startsWith('/') || entryPath.startsWith('\\')
      || /^[a-zA-Z]:/.test(entryPath)) {
    throw new Error(`Unsafe path in manifest: ${JSON.stringify(entryPath)}`);
  }
  const parts = entryPath.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`Unsafe path in manifest: ${entryPath}`);
  }
}

// Layer 1: verified SQLite copy (integrity, foreign keys, migration metadata).
export async function createVerifiedBackup({ dbPath, backupPath }) {
  if (!dbPath || !backupPath) throw new TypeError('dbPath and backupPath are required');
  const sourcePath = resolve(dbPath);
  const targetPath = resolve(backupPath);
  if (sourcePath === targetPath) throw new Error('Backup path must differ from database path');
  mkdirSync(dirname(targetPath), { recursive: true });
  rmSync(targetPath, { force: true });

  const source = new DatabaseSync(sourcePath);
  try {
    source.exec('PRAGMA foreign_keys = ON;');
    assertDatabaseReady(source);
    await backup(source, targetPath);
  } finally {
    source.close();
  }

  const verification = verifyBackupDatabase(targetPath);
  return { backupPath: targetPath, ...verification };
}

// M10 layers 1+2: the verified database copy plus a snapshot of the private
// files directory and a sha256 manifest, so prescription files and their
// database metadata restore as one consistent set (RELEASE-ACCEPTANCE §6).
// Written beside the backup as `<backup>.manifest.json` and `<backup>.files/`.
export async function createReleaseSnapshot({ dbPath, backupPath, privateFilesDir = null }) {
  if (!dbPath || !backupPath) throw new TypeError('dbPath and backupPath are required');
  const backupResult = await createVerifiedBackup({ dbPath, backupPath });
  const targetPath = backupResult.backupPath;
  const manifestPath = `${targetPath}.manifest.json`;
  const filesDir = `${targetPath}.files`;
  rmSync(filesDir, { recursive: true, force: true });

  const privateFiles = {
    sourceDir: privateFilesDir ? resolve(privateFilesDir) : null,
    count: 0,
    bytes: 0,
    missing: false,
    files: []
  };
  if (privateFilesDir) {
    const sourceDir = resolve(privateFilesDir);
    if (existsSync(sourceDir) && statSync(sourceDir).isDirectory()) {
      for (const entry of listFilesRecursive(sourceDir)) {
        const mirrored = join(filesDir, entry.relPath);
        mkdirSync(dirname(mirrored), { recursive: true, mode: 0o700 });
        copyFileSync(entry.absPath, mirrored);
        privateFiles.count += 1;
        privateFiles.bytes += entry.bytes;
        privateFiles.files.push({
          path: entry.relPath.split(sep).join('/'),
          sha256: await hashFile(mirrored),
          bytes: entry.bytes
        });
      }
    } else {
      privateFiles.missing = true;
    }
  }

  const manifest = {
    manifestVersion: RELEASE_MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    database: {
      file: targetPath.split(sep).pop(),
      sha256: await hashFile(targetPath),
      bytes: statSync(targetPath).size,
      integrity: backupResult.integrity,
      foreignKeyErrors: backupResult.foreignKeyErrors,
      migrationCount: backupResult.migrationCount,
      latestVersion: backupResult.latestVersion
    },
    privateFiles
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { ...backupResult, manifestPath, filesDir: privateFiles.count > 0 ? filesDir : null, manifest };
}

// Restore a release snapshot into isolated targets, verifying the manifest
// hashes before anything is copied and re-running database verification.
export async function restoreReleaseSnapshot({
  backupPath, targetDbPath, targetPrivateFilesDir = null, replace = false
}) {
  if (!backupPath || !targetDbPath) throw new TypeError('backupPath and targetDbPath are required');
  const sourceDb = resolve(backupPath);
  const manifestPath = `${sourceDb}.manifest.json`;
  if (!existsSync(manifestPath)) throw new Error(`Manifest not found: ${manifestPath}`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Manifest is not valid JSON: ${manifestPath} (${error.message})`);
  }
  if (manifest.manifestVersion !== RELEASE_MANIFEST_VERSION) {
    throw new Error(`Unsupported manifest version: ${JSON.stringify(manifest.manifestVersion)}`);
  }
  const recordedFiles = Array.isArray(manifest.privateFiles?.files) ? manifest.privateFiles.files : [];
  const recordedCount = Number(manifest.privateFiles?.count ?? 0);
  if (recordedFiles.length !== recordedCount) {
    throw new Error(`Manifest file list (${recordedFiles.length}) does not match its count (${recordedCount})`);
  }
  for (const entry of recordedFiles) assertSafeManifestPath(entry.path);

  const actualHash = await hashFile(sourceDb);
  if (actualHash !== manifest.database?.sha256) {
    throw new Error('Backup database hash does not match the manifest (tampered or incomplete copy)');
  }

  const targetDb = resolve(targetDbPath);
  if (existsSync(targetDb)) {
    if (!replace) throw new Error(`Restore target already exists: ${targetDb} (pass replace to overwrite)`);
    rmSync(targetDb, { force: true });
  }
  mkdirSync(dirname(targetDb), { recursive: true });
  copyFileSync(sourceDb, targetDb);

  const verification = verifyBackupDatabase(targetDb);
  if (verification.latestVersion !== manifest.database.latestVersion
      || verification.migrationCount !== manifest.database.migrationCount) {
    throw new Error('Restored database migration metadata does not match the manifest');
  }

  let filesRestored = 0;
  const targetPrivate = targetPrivateFilesDir ? resolve(targetPrivateFilesDir) : null;
  if (recordedCount > 0) {
    if (!targetPrivate) throw new TypeError('targetPrivateFilesDir is required: the manifest records private files');
    const filesSource = `${sourceDb}.files`;
    if (!existsSync(filesSource)) throw new Error(`Private files directory missing: ${filesSource}`);
    if (existsSync(targetPrivate)) {
      if (!replace) throw new Error(`Restore target already exists: ${targetPrivate} (pass replace to overwrite)`);
      rmSync(targetPrivate, { recursive: true, force: true });
    }
    mkdirSync(targetPrivate, { recursive: true, mode: 0o700 });
    for (const entry of recordedFiles) {
      const from = join(filesSource, ...entry.path.split('/'));
      if (!existsSync(from)) throw new Error(`Manifest lists missing file: ${entry.path}`);
      const bytes = readFileSync(from);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hash !== entry.sha256) throw new Error(`Private file hash mismatch: ${entry.path}`);
      const to = join(targetPrivate, ...entry.path.split('/'));
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeFileSync(to, bytes, { mode: 0o600 });
      filesRestored += 1;
    }
  }

  return {
    dbPath: targetDb,
    privateFilesDir: targetPrivate,
    filesRestored,
    verification,
    manifestVersion: manifest.manifestVersion,
    createdAt: manifest.createdAt
  };
}
