# Hotfix diagnóstico Render — YuriCoofe Backend 1.4.1

Este hotfix no cambia tablas, datos ni reglas de negocio. Separa la prueba de conexión PostgreSQL de la verificación del esquema y registra el mensaje real del error y los campos de diagnóstico de PostgreSQL. No registra `DATABASE_URL`, contraseñas, tokens ni parámetros de consultas.

## Qué hacer

1. Sustituye el backend por este paquete y despliega la versión 1.4.1.
2. Abre Render → servicio backend → Logs.
3. Copia la línea JSON `level=fatal` completa si vuelve a fallar. Debe incluir `startupStage` y `errorMessage`; si PostgreSQL los proporciona, también `detail`, `hint`, `schema`, `table`, `constraint` y `routine`.
4. No ejecutes migraciones ni cambies `DATABASE_SSL` hasta leer ese diagnóstico.

## Interpretación de `startupStage`

- `DATABASE_CONNECTION`: no se pudo completar `SELECT 1`; revisar `DATABASE_URL`, usuario/contraseña, host, puerto, SSL, disponibilidad y reglas de red del proveedor PostgreSQL.
- `CORE_SCHEMA_CHECK`: la conexión funciona, pero falló la consulta de tablas o su verificación. Si `errorCode` es `APP_SCHEMA_NOT_READY`, `missingObjects` enumera las tablas principales que faltan.
- `HTTP_SERVER_START` o `SCHEDULER_START`: la base y las tablas principales ya pasaron; el problema sucede en el arranque del servidor o del planificador.

`XX000` es la clase SQLSTATE de error interno de PostgreSQL. Por sí sola no revela la causa; usa `errorMessage` y los campos adicionales, y revisa también los logs del proveedor de base de datos en el mismo minuto.

## Verificación de solo lectura en Supabase SQL Editor

```sql
select current_database() as database_name,
       current_user as database_user,
       current_schema() as current_schema,
       current_setting('search_path') as search_path,
       version() as postgres_version;

select to_regclass('public.businesses') as businesses,
       to_regclass('public.products') as products,
       to_regclass('public.sales') as sales,
       to_regclass('public.schema_migrations') as schema_migrations;

select filename, applied_at
from public.schema_migrations
order by filename;
```

La última consulta presupone que `schema_migrations` ya existe; si no existe, ejecuta solamente las dos primeras consultas y comparte el resultado. No publiques cadenas de conexión ni contraseñas.
