import { DatabaseSync } from 'node:sqlite';
import { migrateDatabase } from './src/platform/data/migrations.js';
import { assertDatabaseReady } from './src/platform/runtime/readiness.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
const migration = migrateDatabase({ dbPath });
const db = new DatabaseSync(dbPath);
let readiness;
try {
  db.exec('PRAGMA foreign_keys = ON;');
  readiness = assertDatabaseReady(db);
} finally {
  db.close();
}
console.log(JSON.stringify({ database: dbPath, ...migration, readiness }, null, 2));
