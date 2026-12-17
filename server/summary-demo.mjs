// Aggregate inventory of every table in an existing demo database, read-only.
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

try {
  if (process.env.NODE_ENV === 'production') throw new Error('ملخص العرض غير متاح في بيئة الإنتاج.');
  if (!process.env.PHARMACY_V1_DB?.trim()) throw new Error('حدد مسار قاعدة العرض في PHARMACY_V1_DB.');
  const db = new DatabaseSync(resolve(process.env.PHARMACY_V1_DB), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const marker = db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='demo.comprehensive.completed'").get();
    if (marker.n !== 1) throw new Error('لا توجد علامة وحيدة لبيئة العرض الموسّعة.');
    const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    const tables = Object.create(null);
    for (const { name } of names) {
      const sqlName = '"' + name.replaceAll('"', '""') + '"';
      const stmt = db.prepare(`SELECT count(*) AS n FROM ${sqlName}`);
      stmt.setReadBigInts(true);
      tables[name] = String(stmt.get().n);
    }
    db.exec('COMMIT');
    console.log(JSON.stringify({ scope: 'whole-demo-database', tables }, null, 2));
  } finally { db.close(); }
} catch (error) {
  console.error('تعذر عرض الملخص:', error.message);
  process.exitCode = 1;
}
