-- Consultas de SOLO LECTURA para diagnosticar el inicio de YuriCoofe.
-- Ejecutar en Supabase SQL Editor. No modifica tablas ni datos.
SELECT current_database() AS database_name,
       current_user AS database_user,
       current_schema() AS current_schema,
       current_setting('search_path') AS search_path,
       version() AS postgres_version;

SELECT to_regclass('public.businesses') AS businesses,
       to_regclass('public.products') AS products,
       to_regclass('public.sales') AS sales,
       to_regclass('public.schema_migrations') AS schema_migrations;

-- Ejecutar esta tercera consulta solo si schema_migrations existe.
SELECT filename, applied_at
FROM public.schema_migrations
ORDER BY filename;
