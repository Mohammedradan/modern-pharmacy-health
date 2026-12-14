// M10.1 restore drill: restore a release snapshot into a throwaway directory
// and prove the restored database reconciles (accounting + inventory) branch
// by branch. Run with `npm run restore-drill`; exit 0 = PASS, exit 1 = FAIL.
// Arguments/exports: runRestoreDrill({ backupPath, drillDir }).
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { restoreReleaseSnapshot } from './src/platform/data/backup.js';
import { reconcileAccounting } from './src/platform/accounting/service.js';
import { reconcileInventoryValuation } from './src/platform/accounting/wac.js';

const serverDir = fileURLToPath(new URL('.', import.meta.url));

function defaultPaths() {
  const dbPath = process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
  const backupPath = process.env.PHARMACY_V1_BACKUP || `${dbPath}.backup.sqlite`;
  return { dbPath: resolve(dbPath), backupPath: resolve(backupPath) };
}

export async function runRestoreDrill({ backupPath = null, drillDir = null } = {}) {
  const defaults = defaultPaths();
  const sourceBackup = resolve(backupPath || defaults.backupPath);
  if (!existsSync(sourceBackup)) {
    throw new Error(`Backup not found: ${sourceBackup} — run \`npm run backup\` first`);
  }
  const dir = drillDir ? resolve(drillDir) : mkdtempSync(join(tmpdir(), 'pharmacy-restore-drill-'));
  const restored = await restoreReleaseSnapshot({
    backupPath: sourceBackup,
    targetDbPath: join(dir, 'restored.sqlite'),
    targetPrivateFilesDir: join(dir, 'private')
  });

  const branches = [];
  const failures = [];
  if (restored.verification.integrity !== 'ok') failures.push('integrity');
  const db = new DatabaseSync(restored.dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    for (const branch of db.prepare('SELECT id, name FROM branches ORDER BY id').all()) {
      const accounting = reconcileAccounting(db, { branchId: branch.id });
      const valuation = reconcileInventoryValuation(db, { branchId: branch.id });
      const valuationOk = valuation.every(row => row.reconciles);
      branches.push({ id: branch.id, name: branch.name, accounting: accounting.reconciles, valuation: valuationOk });
      if (!accounting.reconciles) failures.push(`accounting:${branch.id}`);
      if (!valuationOk) failures.push(`valuation:${branch.id}`);
    }
  } finally {
    db.close();
  }

  return {
    ok: failures.length === 0,
    backupPath: sourceBackup,
    drillDir: dir,
    manifestVersion: restored.manifestVersion,
    filesRestored: restored.filesRestored,
    verification: restored.verification,
    branches,
    failures
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const arg = process.argv.slice(2).find(value => !value.startsWith('--'));
  runRestoreDrill({
    backupPath: arg ?? null,
    drillDir: process.env.PHARMACY_RESTORE_DRILL_DIR ?? null
  })
    .then(result => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.ok ? 0 : 1);
    })
    .catch(error => {
      console.error(`Restore drill FAILED: ${error.message}`);
      process.exit(1);
    });
}
