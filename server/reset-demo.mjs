// Non-destructive reset: provision a new isolated directory; never delete old data.
import { existsSync, mkdtempSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

try {
  if (process.env.NODE_ENV === 'production') throw new Error('إعادة تهيئة العرض ممنوعة في بيئة الإنتاج.');
  if (!process.env.PHARMACY_DEMO_ROOT?.trim()) throw new Error('حدّد PHARMACY_DEMO_ROOT لمجلد عرض خاص موجود.');
  if (!process.env.PHARMACY_DEMO_PASSWORD || process.env.PHARMACY_DEMO_PASSWORD.length < 12 || process.env.PHARMACY_DEMO_PASSWORD.length > 1024)
    throw new Error('حدّد PHARMACY_DEMO_PASSWORD الخاص بالتجربة (12 حرفاً على الأقل).');
  const root = realpathSync(resolve(process.env.PHARMACY_DEMO_ROOT));
  if (!statSync(root).isDirectory()) throw new Error('مجلد العرض غير صالح.');
  const publicRoot = realpathSync(fileURLToPath(new URL('./public', import.meta.url)));
  if (root === publicRoot || root.startsWith(publicRoot + sep)) throw new Error('يجب أن يكون مجلد العرض خارج المجلد العام.');
  const dir = mkdtempSync(join(root, 'demo-'));
  const dbPath = join(dir, 'demo.sqlite'), storageDir = join(dir, 'private');
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./seed-demo.mjs', import.meta.url)), '--comprehensive'], {
    env: { ...process.env, PHARMACY_V1_DB: dbPath, PHARMACY_PRIVATE_FILES_DIR: storageDir }, stdio: 'inherit'
  });
  if (result.error || result.status !== 0) throw new Error('تعذر إنشاء البيئة الجديدة؛ لم تُحذف البيئة السابقة.');
  if (!existsSync(dbPath)) throw new Error('تعذر العثور على قاعدة العرض الجديدة.');
  console.log('بيئة جديدة دون حذف السابقة. اضبط متغيرات السيرفر على المسارات التالية:');
  console.log(`PHARMACY_V1_DB=${dbPath}\nPHARMACY_PRIVATE_FILES_DIR=${storageDir}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
