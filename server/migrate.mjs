import { migrateDatabase } from './src/platform/migrations.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
const result = migrateDatabase({ dbPath });
console.log(JSON.stringify({ database: dbPath, ...result }, null, 2));
