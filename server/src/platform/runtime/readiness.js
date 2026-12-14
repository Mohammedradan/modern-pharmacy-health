export function checkDatabaseReadiness(db) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

  try {
    const foreignKeys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
    add('foreign_keys', foreignKeys === 1, `PRAGMA foreign_keys = ${foreignKeys}`);
  } catch (error) {
    add('foreign_keys', false, error.message);
  }

  try {
    const json = db.prepare("SELECT json_valid('{}') AS valid").get().valid;
    add('json_functions', json === 1, `json_valid('{}') = ${json}`);
  } catch (error) {
    add('json_functions', false, error.message);
  }

  try {
    const strict = db.prepare("SELECT strict FROM pragma_table_list WHERE name = 'branches'").get();
    add('strict_tables', strict?.strict === 1, strict ? `branches.strict = ${strict.strict}` : 'branches table missing');
  } catch (error) {
    add('strict_tables', false, error.message);
  }

  try {
    const migration = db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get();
    add('schema_migrated', Boolean(migration), migration?.version ?? 'No migration recorded');
  } catch (error) {
    add('schema_migrated', false, error.message);
  }

  try {
    const integrity = db.prepare('PRAGMA quick_check').get();
    add('quick_check', integrity?.quick_check === 'ok', integrity?.quick_check ?? 'No result');
  } catch (error) {
    add('quick_check', false, error.message);
  }

  return { ready: checks.every(check => check.ok), checks };
}

export function assertDatabaseReady(db) {
  const result = checkDatabaseReadiness(db);
  if (!result.ready) {
    const failed = result.checks.filter(check => !check.ok).map(check => check.name).join(', ');
    throw new Error(`Database is not ready: ${failed}`);
  }
  return result;
}
