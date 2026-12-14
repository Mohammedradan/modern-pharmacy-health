import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVerifiedBackup } from './src/platform/data/backup.js';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
const backupPath = process.env.PHARMACY_V1_BACKUP || `${dbPath}.backup.sqlite`;
const result = await createVerifiedBackup({ dbPath, backupPath });
console.log(JSON.stringify(result, null, 2));
