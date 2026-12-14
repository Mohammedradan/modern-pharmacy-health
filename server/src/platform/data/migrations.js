import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const defaultMigrationsDir = join(here, '..', '..', '..', 'migrations');

export function migrateDatabase({ dbPath, migrationsDir = defaultMigrationsDir }) {
  if (!dbPath) throw new TypeError('dbPath is required');
  mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(resolve(dbPath));
  const applied = [];
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    ) STRICT`);

    const files = readdirSync(migrationsDir)
      .filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/.test(name))
      .sort();

    for (const name of files) {
      const sql = readFileSync(join(migrationsDir, name), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = db.prepare('SELECT checksum FROM schema_migrations WHERE version = ?').get(name);
      if (existing) {
        if (existing.checksum !== checksum) {
          throw new Error(`Applied migration checksum changed: ${name}`);
        }
        continue;
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations(version, checksum, applied_at) VALUES(?,?,?)')
          .run(name, checksum, new Date().toISOString());
        db.exec('COMMIT');
        applied.push(name);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return { applied, currentVersion: files.at(-1) ?? null };
  } finally {
    db.close();
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedPath && pathToFileURL(invokedPath).href === import.meta.url) {
  const dbPath = process.env.PHARMACY_V1_DB || join(here, 'data', 'modern-pharmacy-v1.sqlite');
  const result = migrateDatabase({ dbPath });
  console.log(JSON.stringify({ database: dbPath, ...result }, null, 2));
}
