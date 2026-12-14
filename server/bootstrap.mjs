import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapPlatform } from './src/platform/runtime/bootstrap.js';

const serverDir = fileURLToPath(new URL('.', import.meta.url));
const dbPath = process.env.PHARMACY_V1_DB || join(serverDir, 'data', 'modern-pharmacy-v1.sqlite');
const ownerName = process.env.PHARMACY_OWNER_NAME;
const ownerPhone = process.env.PHARMACY_OWNER_PHONE || null;
const ownerEmail = process.env.PHARMACY_OWNER_EMAIL || null;

if (!ownerName || (!ownerPhone && !ownerEmail)) {
  console.error('Set PHARMACY_OWNER_NAME and at least one of PHARMACY_OWNER_PHONE or PHARMACY_OWNER_EMAIL.');
  process.exitCode = 1;
} else {
  const result = bootstrapPlatform({ dbPath, ownerName, ownerPhone, ownerEmail });
  console.log(JSON.stringify({ database: dbPath, ...result }, null, 2));
  console.log('No password credential was created. Authentication enrollment must be completed by the dedicated identity setup flow.');
}
