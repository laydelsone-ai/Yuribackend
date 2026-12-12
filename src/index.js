import 'dotenv/config';
import app from './app.js';
import { pool } from './db.js';
import { startScheduler } from './services/scheduler.js';
import { applyPendingMigrations } from './lib/auto-migrate.js';

const port = Math.max(1, Number(process.env.PORT || 3000));
let startupStage = 'DATABASE_CONNECTION';

try {
  // Keep connection and schema checks separate so Render logs show which step failed.
  await pool.query('SELECT 1 AS connection_ok');

  startupStage = 'CORE_SCHEMA_CHECK';
  const schema = await pool.query("SELECT to_regclass('public.businesses') AS businesses, to_regclass('public.products') AS products, to_regclass('public.sales') AS sales");
  const missingObjects = ['businesses', 'products', 'sales'].filter((name) => !schema.rows[0][name]);
  if (missingObjects.length) {
    const error = new Error(`Faltan tablas principales: ${missingObjects.join(', ')}. Aplica la migración inicial antes de iniciar el backend.`);
    error.code = 'APP_SCHEMA_NOT_READY';
    error.missingObjects = missingObjects;
    throw error;
  }

  startupStage = 'AUTO_MIGRATIONS';
  try {
    const applied = await applyPendingMigrations(pool);
    console.log(JSON.stringify({ level: 'info', message: applied.length ? 'Migraciones aplicadas al arrancar.' : 'Esquema al día.', applied }));
  } catch (migrationError) {
    // No se detiene el servicio: el inicio de sesión sigue funcionando y el motivo queda a la vista en los logs.
    console.error(JSON.stringify({
      level: 'error', message: 'No se pudo aplicar una migración al arrancar.',
      migration: migrationError?.migration || null,
      errorMessage: String(migrationError?.message || migrationError).slice(0, 600),
    }));
  }

  startupStage = 'HTTP_SERVER_START';
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(JSON.stringify({ level: 'info', message: 'Backend de cafetería iniciado.', port, environment: process.env.NODE_ENV || 'development' }));
  });
  startupStage = 'SCHEDULER_START';
  const stopScheduler = startScheduler();
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: 'info', message: 'Cerrando servicio.', signal }));
    stopScheduler();
    server.close(async () => {
      await pool.end().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
} catch (error) {
  // PostgreSQL diagnostics are essential here: never log DATABASE_URL, credentials,
  // request bodies, or query parameters. These fields identify DB-side failures safely.
  const diagnostic = {
    level: 'fatal',
    message: 'No se pudo iniciar el backend.',
    startupStage,
    errorCode: error?.code || null,
    errorName: error?.name || null,
    errorMessage: String(error?.message || error || 'Error desconocido').slice(0, 600),
  };
  for (const field of ['severity', 'detail', 'hint', 'where', 'schema', 'table', 'column', 'constraint', 'routine', 'position']) {
    const value = error?.[field];
    if (value !== undefined && value !== null && value !== '') {
      diagnostic[field] = String(value).slice(0, 600);
    }
  }
  if (Array.isArray(error?.missingObjects)) diagnostic.missingObjects = error.missingObjects;
  console.error(JSON.stringify(diagnostic));
  await pool.end().catch(() => {});
  process.exit(1);
}
