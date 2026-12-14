import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReleaseSnapshot } from './src/platform/data/backup.js';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
const backupPath = process.env.PHARMACY_V1_BACKUP || `${dbPath}.backup.sqlite`;
const privateFilesDir = process.env.PHARMACY_PRIVATE_FILES_DIR || join(serverDir, 'data', 'private');

// M10.1: layer 1 (verified database copy) + layer 2 (private-files snapshot)
// + manifest, so PHARMACY_PRIVATE_FILES_DIR and the database back up as one
// consistent set (RELEASE-ACCEPTANCE §6). Rehearse with restore-drill.mjs.
const result = await createReleaseSnapshot({ dbPath, backupPath, privateFilesDir });
console.log(JSON.stringify(result, null, 2));
