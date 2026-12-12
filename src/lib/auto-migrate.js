import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, '../../migrations');

/**
 * Aplica al arrancar las migraciones que falten (001..N). Son aditivas e idempotentes (IF NOT EXISTS),
 * así que es seguro aunque la base se haya creado con un esquema incompleto.
 * Un bloqueo asesor evita que dos instancias migren a la vez. Cada migración va en su propia transacción.
 */
export async function applyPendingMigrations(pool) {
  const client = await pool.connect();
  const applied = [];
  try {
    await client.query('SELECT pg_advisory_lock(7272741)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const filenames = (await fs.readdir(migrationsDir)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
    for (const filename of filenames) {
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [filename]);
      if (done.rowCount) continue;
      const sql = await fs.readFile(path.join(migrationsDir, filename), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [filename]);
        await client.query('COMMIT');
        applied.push(filename);
      } catch (error) {
        await client.query('ROLLBACK');
        error.migration = filename;
        throw error;
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock(7272741)').catch(() => {});
    client.release();
  }
}
