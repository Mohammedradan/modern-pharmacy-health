import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { assertDatabaseReady } from './readiness.js';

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

  const restored = new DatabaseSync(targetPath);
  try {
    restored.exec('PRAGMA foreign_keys = ON;');
    const integrity = restored.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeyErrors = restored.prepare('PRAGMA foreign_key_check').all();
    const migrationCount = restored.prepare('SELECT count(*) AS count FROM schema_migrations').get().count;
    if (integrity !== 'ok' || foreignKeyErrors.length !== 0 || migrationCount < 1) {
      throw new Error('Backup verification failed: integrity, foreign keys, or migration metadata check failed');
    }
    assertDatabaseReady(restored);
    return { backupPath: targetPath, integrity, foreignKeyErrors: foreignKeyErrors.length, migrationCount };
  } catch (error) {
    restored.close();
    throw error;
  } finally {
    try { restored.close(); } catch {}
  }
}
